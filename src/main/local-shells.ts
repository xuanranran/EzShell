import { access } from 'node:fs/promises'
import path from 'node:path'
import type { LocalShell } from '../shared/api'
import { shellLabels } from '../shared/api'

type Program = { executable: string; args: string[] }
const windows = process.platform === 'win32'
const system32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32')
const windowsPowerShell = path.join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const gitBash = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')]
  .flatMap(root => root ? [path.join(root, 'Git', 'bin', 'bash.exe')] : [])
const programs: Partial<Record<LocalShell, { candidates: string[]; args: string[] }>> = windows ? {
  powershell: { candidates: [windowsPowerShell], args: ['-NoLogo'] },
  pwsh: { candidates: ['pwsh.exe'], args: ['-NoLogo'] },
  cmd: { candidates: [path.join(system32, 'cmd.exe')], args: [] },
  wsl: { candidates: [path.join(system32, 'wsl.exe')], args: [] },
  'git-bash': { candidates: gitBash, args: ['--login', '-i'] },
} : {
  pwsh: { candidates: ['pwsh'], args: ['-NoLogo'] },
  bash: { candidates: ['bash'], args: ['-l'] },
  zsh: { candidates: ['zsh'], args: ['-l'] },
  fish: { candidates: ['fish'], args: ['-l'] },
  sh: { candidates: ['/bin/sh'], args: ['-l'] },
}

export async function localProgram(shell: LocalShell = 'default'): Promise<Program> {
  if (shell === 'default') {
    if (windows) return { executable: windowsPowerShell, args: ['-NoLogo'] }
    if (process.platform === 'darwin') return { executable: process.env.SHELL || '/bin/zsh', args: ['-l'] }
    return { executable: process.env.SHELL || '/bin/sh', args: [] }
  }
  const program = programs[shell]
  const candidates = program?.candidates.flatMap(name => path.isAbsolute(name) ? [name] :
    (process.env.PATH ?? '').split(path.delimiter).filter(entry => path.isAbsolute(entry)).map(entry => path.join(entry, name))) ?? []
  for (const executable of candidates) {
    if (await access(executable).then(() => true, () => false)) return { executable, args: program!.args }
  }
  throw new Error(`此电脑上未找到 ${shellLabels[shell]}。`)
}

export async function availableShells() {
  const options = await Promise.all((Object.keys(programs) as LocalShell[]).map(shell =>
    localProgram(shell).then(() => shell, () => undefined)))
  return ['default' as const, ...options.filter(shell => shell !== undefined)]
}

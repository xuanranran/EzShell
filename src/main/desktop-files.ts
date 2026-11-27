import { constants } from 'node:fs'
import { copyFile, link, opendir, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import type { LocalDirectory } from '../shared/api'

export async function localDirectory(target: string): Promise<LocalDirectory> {
  if (!path.isAbsolute(target)) throw new Error('请输入完整的本机目录。')
  const folder = await realpath(target)
  const directory = await opendir(folder)
  const entries: LocalDirectory['entries'] = []
  for await (const entry of directory) {
    const fullPath = path.join(folder, entry.name)
    const details = await stat(fullPath).catch(() => undefined)
    entries.push({ name: entry.name, path: fullPath, kind: details?.isDirectory() ? 'directory' : entry.isSymbolicLink() ? 'link' : 'file',
      size: details?.size ?? 0, modified: details?.mtimeMs ?? 0 })
    if (entries.length >= 10000) throw new Error('目录项目过多，请打开更具体的文件夹。')
  }
  entries.sort((left, right) => Number(right.kind === 'directory') - Number(left.kind === 'directory') ||
    left.name.localeCompare(right.name, 'zh-CN', { numeric: true }))
  const parent = path.dirname(folder)
  return { path: folder, parent: parent !== folder ? parent : undefined, entries }
}

export function downloadName(remote: string) {
  const name = path.posix.basename(remote).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '').slice(0, 120) || 'remote-files'
  return /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(name) ? '_' + name : name
}

export async function publishDownload(temporary: string, desired: string) {
  const { dir, name, ext } = path.parse(desired)
  let useLinks = true
  for (let index = 0; index < 10000; index++) {
    const target = index ? path.join(dir, `${name} (${index})${ext}`) : desired
    try {
      if (useLinks) {
        try { await link(temporary, target); return target }
        catch (error) {
          if (!['ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
          useLinks = false
        }
      }
      await copyFile(temporary, target, constants.COPYFILE_EXCL)
      return target
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
  throw new Error('同名下载过多，请更改下载位置。')
}

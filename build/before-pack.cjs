const { execFileSync } = require('node:child_process')
const { join } = require('node:path')
const { Arch } = require('builder-util')

module.exports = async function (context) {
  if (context.electronPlatformName !== 'win32') return
  const arch = context.arch === Arch.arm64 ? 'arm64' : 'x64'
  execFileSync('dotnet', ['publish', join(__dirname, 'file-drag-windows', 'EzShell.FileDrag.csproj'),
    '-c', 'Release', '-r', 'win-' + arch,
    '-o', join(context.packager.projectDir, 'release', 'native-drag')], { stdio: 'inherit' })
}

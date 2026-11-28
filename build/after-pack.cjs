const { execFileSync } = require('node:child_process')
const { join } = require('node:path')
const { afterPack } = require('electron-sparkle/electron-builder')
const { Arch } = require('builder-util')

module.exports = async function (context) {
  await afterPack(context)
  if (context.electronPlatformName !== 'darwin') return
  const arch = context.arch === Arch.arm64 ? 'arm64' : 'x86_64'
  const bundle = join(context.appOutDir, context.packager.appInfo.productFilename + '.app', 'Contents')
  execFileSync('xcrun', ['clang++', '-std=c++17', '-fobjc-arc', '-bundle', '-undefined', 'dynamic_lookup',
    '-arch', arch, '-mmacosx-version-min=13.0',
    '-I', join(process.execPath, '..', '..', 'include', 'node'),
    '-F', join(bundle, 'Frameworks'), '-framework', 'Foundation', '-framework', 'Sparkle',
    '-Wl,-rpath,@loader_path/../Frameworks', join(__dirname, 'macos-update.mm'),
    '-o', join(bundle, 'Resources', 'ezshell-sparkle.node')], { stdio: 'inherit' })
  execFileSync('xcrun', ['clang++', '-std=c++17', '-fobjc-arc', '-bundle', '-undefined', 'dynamic_lookup',
    '-arch', arch, '-mmacosx-version-min=13.0',
    '-I', join(process.execPath, '..', '..', 'include', 'node'),
    '-framework', 'AppKit', join(__dirname, 'macos-file-drag.mm'),
    '-o', join(bundle, 'Resources', 'ezshell-file-drag.node')], { stdio: 'inherit' })
}

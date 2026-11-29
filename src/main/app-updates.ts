import { net } from 'electron'
import type { AppUpdate } from '../shared/api'
import { createReleaseNotesReader, releasesPage } from './release-notes'

export { releasesPage } from './release-notes'
const versionPattern = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/

export function appUpdateTarget(packaged: boolean, platform: NodeJS.Platform, arch: string, portable: boolean) {
  if (!packaged || portable || (arch !== 'x64' && arch !== 'arm64')) return undefined
  if (platform === 'win32') return `windows-${arch}-setup.exe`
  if (platform === 'darwin') return `macos-${arch}.dmg`
}

function isNewer(version: string, current: string) {
  const next = version.split('.').map(Number)
  const installed = current.split('.').map(Number)
  const changed = next.findIndex((component, index) => component !== installed[index])
  return changed !== -1 && next[changed] > installed[changed]
}

export function readRedirect(url: string, signal: AbortSignal): Promise<string | undefined> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const request = net.request({ url, method: 'HEAD', credentials: 'omit', redirect: 'manual', cache: 'no-cache' })
    const clear = () => signal.removeEventListener('abort', abort)
    const complete = (location?: string) => { clear(); resolve(location) }
    const fail = (error: Error) => { clear(); reject(error) }
    const abort = () => { fail(new Error('检查更新超时或已取消。')); request.abort() }
    signal.addEventListener('abort', abort, { once: true })
    request.once('redirect', (_status, _method, location) => complete(location))
    request.once('response', response => {
      if (response.statusCode === 404 || response.statusCode === 200) complete()
      else fail(new Error(`GitHub 暂时无法返回版本信息（HTTP ${response.statusCode}）。`))
    })
    request.once('error', () => fail(new Error('暂时无法连接 GitHub Releases。')))
    request.end()
  })
}

export async function checkAppUpdate(
  current: string, target: string, signal: AbortSignal, redirect = readRedirect,
): Promise<AppUpdate | null> {
  if (!versionPattern.test(current)) return null
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(8000)])
  const latest = await redirect(`${releasesPage}/latest`, deadline)
  const tagPrefix = `${releasesPage}/tag/v`
  if (!latest?.startsWith(tagPrefix)) throw new Error('GitHub 暂未返回可用的正式版本。')
  const version = latest.slice(tagPrefix.length)
  if (!versionPattern.test(version)) throw new Error('GitHub 返回的版本信息无法识别。')
  if (!isNewer(version, current)) return null
  const installer = `EzShell-${version}-${target}`
  const asset = await redirect(`${releasesPage}/download/v${version}/${installer}`, deadline)
  if (!asset || !/^https:\/\/(?:release-assets|objects|github-releases)\.githubusercontent\.com\//.test(asset)) {
    throw new Error('最新版本暂未提供适用于这台电脑的安装包。')
  }
  return { version, installer }
}

export function createAppUpdateNotesReader() {
  return createReleaseNotesReader((url, options) => net.fetch(String(url), options))
}

import { spawn } from 'node:child_process'
import { createHash, createPublicKey, verify } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream } from 'node:stream/web'
import { net } from 'electron'
import { z } from 'zod'
import type { AppUpdate } from '../shared/api'
import { readRedirect, releasesPage } from './app-updates'

const updateKey = createPublicKey({
  key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from('f35Lrn+XZddKOGIgtyWMJm4J4NTM3Mpd5SPR2OPZ+QY=', 'base64').toString('base64url') },
  format: 'jwk',
})
const manifestSchema = z.object({
  size: z.number().int().positive().max(1024 ** 3),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  signature: z.string().regex(/^[A-Za-z0-9+/]{86}==$/),
})
const assetHosts = new Set(['release-assets.githubusercontent.com', 'objects.githubusercontent.com', 'github-releases.githubusercontent.com'])
type WindowsInstaller = { file: string; size: number; sha256: string }

const cachedInstaller = (profile: string) => path.join(profile, 'app-update-cache', 'EzShell-update.exe')
export const clearWindowsUpdate = (profile: string) => rm(cachedInstaller(profile), { force: true }).catch(() => {})

async function fetchAsset(url: string, signal: AbortSignal, description: string) {
  const location = await readRedirect(url, signal)
  const target = new URL(location || url)
  if (target.protocol !== 'https:' || !assetHosts.has(target.hostname)) {
    throw new Error('GitHub Releases 未返回有效的' + description + '下载地址。')
  }
  // Electron net.fetch can return an empty Response.url even after a successful download.
  const response = await net.fetch(target.href, { signal, credentials: 'omit', cache: 'no-cache', redirect: 'error' })
  const finalUrl = new URL(response.url || target.href)
  if (!response.ok || finalUrl.protocol !== 'https:' || !assetHosts.has(finalUrl.hostname)) {
    await response.body?.cancel()
    throw new Error('无法从 GitHub Releases 取得' + description + '。')
  }
  return response
}

export async function downloadWindowsUpdate(
  update: AppUpdate, profile: string, signal: AbortSignal, progress: (percent: number) => void,
): Promise<WindowsInstaller> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(30 * 60 * 1000)])
  const url = releasesPage + '/download/v' + update.version + '/' + update.installer
  const metadata = await fetchAsset(url + '.update.json', deadline, '更新校验文件')
  const manifest = manifestSchema.safeParse(await metadata.json())
  if (!manifest.success) throw new Error('更新校验文件格式无效。')
  const { size, sha256, signature } = manifest.data
  const payload = Buffer.from(JSON.stringify([update.installer, size, sha256]))
  if (!verify(null, payload, updateKey, Buffer.from(signature, 'base64'))) throw new Error('更新签名校验失败。')

  const file = cachedInstaller(profile)
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  await rm(file, { force: true })
  const response = await fetchAsset(url, deadline, 'Windows 安装包')
  if (!response.body) throw new Error('GitHub 返回了空的安装包。')
  const hash = createHash('sha256')
  let received = 0
  let previous = 0
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.length
      if (received > size) return callback(new Error('安装包大小超出校验文件记录。'))
      hash.update(chunk)
      const percent = Math.min(99, Math.floor(100 * received / size))
      if (percent !== previous) { progress(percent); previous = percent }
      callback(null, chunk)
    },
  })
  try {
    const source = Readable.fromWeb(response.body as ReadableStream<Uint8Array>)
    await pipeline(source, meter, createWriteStream(file, { flags: 'wx', mode: 0o600 }), { signal: deadline })
    if (received !== size || hash.digest('hex') !== sha256) throw new Error('安装包校验失败，请重新下载。')
    return { file, size, sha256 }
  } catch (error) {
    await rm(file, { force: true }).catch(() => {})
    throw error
  }
}

export async function launchWindowsUpdate(installer: WindowsInstaller, checkReady: () => void) {
  const hash = createHash('sha256')
  if ((await stat(installer.file)).size !== installer.size) throw new Error('安装包已更改，请重新下载。')
  for await (const chunk of createReadStream(installer.file)) hash.update(chunk)
  if (hash.digest('hex') !== installer.sha256) throw new Error('安装包已更改，请重新下载。')
  checkReady()
  const child = spawn(installer.file, ['/S', '--updated', '--force-run'], { detached: true, stdio: 'ignore' })
  await new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject) })
  child.unref()
}

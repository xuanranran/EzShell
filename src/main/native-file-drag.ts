import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createServer, type ServerResponse } from 'node:http'
import path from 'node:path'
import { app, type BrowserWindow } from 'electron'
import type { Sessions } from './sessions'

export type DragFile = { remote: string; name: string; size: number; modified: number }

const windowsHelpers = new WeakMap<BrowserWindow, () => ChildProcessWithoutNullStreams>()
const resourcesFolder = () => app.isPackaged ? process.resourcesPath : path.resolve(__dirname, '../..', 'release')

/** Warm only the OS process, without opening SFTP or reading any remote file. */
export function prepareNativeFileDrag(window: BrowserWindow, signal: AbortSignal) {
  if (process.platform !== 'win32' || windowsHelpers.has(window)) return
  const children = new Set<ChildProcessWithoutNullStreams>()
  let spare: ChildProcessWithoutNullStreams | undefined
  const warm = () => {
    const child = spawn(path.join(resourcesFolder(), 'native-drag', 'EzShell.FileDrag.exe'), [], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    })
    children.add(child)
    child.stdin.on('error', () => {})
    child.stdout.resume()
    child.stderr.resume()
    child.on('error', () => { children.delete(child); if (spare === child) spare = undefined })
    child.once('exit', () => { children.delete(child); if (spare === child) spare = undefined })
    return child
  }
  windowsHelpers.set(window, () => {
    signal.throwIfAborted()
    const child = spare ?? warm()
    spare = warm() // Keep the next gesture ready while this copy continues.
    return child
  })
  const stop = () => {
    windowsHelpers.delete(window)
    for (const child of children) child.kill()
    children.clear()
  }
  signal.addEventListener('abort', stop, { once: true })
  if (signal.aborted) stop()
  else spare = warm()
}

/**
 * The native drop target asks for these streams only after accepting a drop.
 * Tickets expose only this gesture's files, never an SSH account or arbitrary path.
 */
export async function startNativeFileDrag(window: BrowserWindow, sessions: Sessions, id: string, paths: string[], signal: AbortSignal) {
  signal = AbortSignal.any([signal, sessions.sshSignal(id)])
  const files = await sessions.describeDragFiles(id, paths)
  signal.throwIfAborted()
  const ticket = randomBytes(32).toString('hex')
  const active = new Set<ServerResponse>()
  let closed = false
  let timer: NodeJS.Timeout | undefined
  const server = createServer((request, response) => {
    const match = new RegExp('^/' + ticket + '/(\\d+)$').exec(request.url ?? '')
    const file = match && files[Number(match[1])]
    if (!file || request.method !== 'GET' || request.headers.origin || closed) { response.writeHead(404).end(); return }
    const range = request.headers.range
    let start = 0
    if (range) {
      const parsed = /^bytes=(\d+)-$/.exec(range)
      start = parsed ? Number(parsed[1]) : NaN
      if (!Number.isSafeInteger(start) || start < 0 || start >= file.size) {
        response.writeHead(416, { 'Content-Range': 'bytes */' + file.size }).end(); return
      }
    }
    if (active.size >= 50) { response.writeHead(429).end(); return }
    response.setHeader('Content-Type', 'application/octet-stream')
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('Content-Length', file.size - start)
    response.setHeader('Accept-Ranges', 'bytes')
    if (range) {
      response.statusCode = 206
      response.setHeader('Content-Range', 'bytes ' + start + '-' + (file.size - 1) + '/' + file.size)
    }
    active.add(response)
    void sessions.streamDragFile(id, file, start, response, signal).catch(() => response.destroy())
      .finally(() => { active.delete(response); expire() })
  })
  const close = () => {
    if (closed) return
    closed = true
    clearTimeout(timer)
    signal.removeEventListener('abort', close)
    for (const response of active) response.destroy()
    server.close()
  }
  // An accepted drop can request several files sequentially and can run for hours.
  const expire = () => {
    clearTimeout(timer)
    timer = setTimeout(() => active.size ? expire() : close(), 30 * 60_000)
    timer.unref()
  }
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve() })
    })
    signal.addEventListener('abort', close, { once: true })
    signal.throwIfAborted()
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('无法建立文件拖放通道。')
    const offered = files.map((file, index) => ({
      name: file.name, size: file.size, modified: file.modified,
      url: 'http://127.0.0.1:' + address.port + '/' + ticket + '/' + index,
    }))
    const resources = resourcesFolder()
    if (process.platform === 'win32') {
      const take = windowsHelpers.get(window)
      if (!take) throw new Error('原生文件拖放组件尚未准备好。')
      const child = take()
      const stop = () => child.kill()
      signal.addEventListener('abort', stop, { once: true })
      try {
        await new Promise<void>((resolve, reject) => {
          child.once('error', reject)
          child.once('exit', code => code === 0 ? resolve() : reject(new Error('系统文件拖放未完成。')))
          child.stdin.end(JSON.stringify(offered))
        })
      } finally {
        child.kill()
        signal.removeEventListener('abort', stop)
        close()
      }
    } else if (process.platform === 'darwin') {
      const native = require(path.join(resources, 'ezshell-file-drag.node')) as {
        start(handle: Buffer, files: string, done: (cancelled: boolean) => void): void
      }
      native.start(window.getNativeWindowHandle(), JSON.stringify(offered), cancelled => cancelled ? close() : expire())
    } else throw new Error('当前系统尚不支持原生远程文件拖放。')
  } catch (error) {
    close()
    throw error
  }
}

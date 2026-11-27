import { request } from 'node:http'
import { isIP, type Socket } from 'node:net'
import { domainToASCII } from 'node:url'
import { SocksClient } from 'socks'
import type { ProxyProfile } from '../shared/api'

export async function proxySocket(proxy: ProxyProfile, password: string | undefined, host: string, port: number) {
  const destination = isIP(host) ? host : domainToASCII(host)
  if (!destination) throw new Error('代理目标主机名无效。')
  if (proxy.kind === 'socks5') {
    try {
      const { socket } = await SocksClient.createConnection({
        proxy: { type: 5, host: proxy.host, port: proxy.port, userId: proxy.username, password: proxy.username ? password : undefined },
        destination: { host: destination, port }, command: 'connect', timeout: 15000,
      })
      return socket
    } catch {
      throw new Error('SOCKS5 代理连接失败。请检查代理地址、认证和目标。')
    }
  }
  const target = `${isIP(destination) === 6 ? `[${destination}]` : destination}:${port}`
  const headers: Record<string, string> = { Host: target }
  if (proxy.username) headers['Proxy-Authorization'] = `Basic ${Buffer.from(`${proxy.username}:${password ?? ''}`).toString('base64')}`
  return new Promise<Socket>((resolve, reject) => {
    const call = request({ hostname: proxy.host, port: proxy.port, method: 'CONNECT', path: target, headers,
      agent: false, signal: AbortSignal.timeout(15000), maxHeaderSize: 8192 })
    call.once('connect', (response, socket, head) => {
      if (response.statusCode !== 200) {
        socket.destroy()
        reject(new Error(response.statusCode === 407 ? 'HTTP 代理认证失败。' : `HTTP 代理拒绝连接（${response.statusCode ?? '未知状态'}）。`))
        return
      }
      if (head.length) socket.unshift(head)
      resolve(socket)
    })
    call.once('error', () => reject(new Error('HTTP 代理连接失败。请检查代理地址和端口。')))
    call.end()
  })
}

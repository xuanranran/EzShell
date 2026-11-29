import { createConnection } from 'node:net'
import type { ConnectionHop, ConnectionLatency, SessionConnection } from '../shared/api'

/** A TCP connect probe measures only the local-to-proxy leg, without credentials or SSH data. */
export function proxyTcpLatency(endpoint: Pick<ConnectionHop, 'host' | 'port'>, signal: AbortSignal): Promise<ConnectionLatency> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const started = performance.now()
    const socket = createConnection({ host: endpoint.host, port: endpoint.port })
    let done = false
    const finish = (connected: boolean, aborted = false) => {
      if (done) return
      done = true
      clearTimeout(timeout)
      signal.removeEventListener('abort', abort)
      socket.destroy()
      if (aborted) reject(signal.reason)
      else resolve({ status: connected ? 'ok' : 'unavailable', checkedAt: Date.now(),
        ...(connected ? { milliseconds: Math.round((performance.now() - started) * 10) / 10 } : {}) })
    }
    const abort = () => finish(false, true)
    const timeout = setTimeout(() => finish(false), 3000)
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
  })
}

/** Records the endpoints actually used by a session, independent of later profile edits. */
export class ConnectionRoute {
  private readonly hops: ConnectionHop[] = []
  private latency?: ConnectionLatency
  private pending?: Promise<ConnectionLatency>

  add(hop: ConnectionHop) { this.hops.push({ ...hop }) }

  async read(signal: AbortSignal, responseMs?: number, responseAt?: number): Promise<SessionConnection> {
    signal.throwIfAborted()
    const proxy = this.hops.find(hop => hop.kind === 'proxy')
    if (proxy && (!this.latency || Date.now() - this.latency.checkedAt >= 30000)) {
      this.pending ??= proxyTcpLatency(proxy, signal).then(sample => { this.latency = sample; return sample })
        .finally(() => { this.pending = undefined })
      await this.pending
    }
    signal.throwIfAborted()
    return { hops: this.hops.map(hop => ({ ...hop })), proxyLatency: this.latency, responseMs, responseAt }
  }
}

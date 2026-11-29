import { isIP } from 'node:net'
import type { DiagnosticSection, NetworkPeer } from '../shared/api'

type Endpoint = { host: string; port: string; family: number }
type Owner = { pid: string; name: string }
type Socket = {
  listening: boolean; local: Endpoint; peer: Endpoint; inode?: string;
  owners: Owner[]; sent?: number; received?: number
}
type Activity = {
  key: string; owner: Owner; local?: Endpoint; peers: Set<string>; count: number; sent?: number; received?: number; connections: NetworkPeer[]
}

export type NetworkSamplingState = { time?: number; sockets?: Map<string, { sent?: number; received?: number }> }

export const networkSample = `ss -H -n -a -t -p -i -e || ss -H -n -a -t -p -i || ss -H -n -a -t -p || netstat -atpn || printf '远程主机无法读取网络连接。\\n'
printf '\\n__EZ_CONNTRACK__\\n'
if [ -r /proc/net/nf_conntrack ]; then cat /proc/net/nf_conntrack
elif [ -r /proc/net/ip_conntrack ]; then cat /proc/net/ip_conntrack
elif command -v conntrack >/dev/null 2>&1; then conntrack -L -p tcp -o extended; fi`

function endpoint(address?: string): Endpoint | undefined {
  if (!address) return
  const separator = address.lastIndexOf(':')
  if (separator < 0) return
  const raw = address.slice(0, separator).replace(/^\[(.+)\](%.*)?$/, '$1$2')
  const host = raw.replace(/^::ffff:(?=\d+\.)/, '')
  const port = address.slice(separator + 1)
  if (host && /^(?:\d{1,5}|\*)$/.test(port)) return { host, port, family: isIP(raw.split('%')[0]) }
}

function owners(value: string, netstat: boolean): Owner[] {
  if (netstat) {
    const match = /(?:^|\s)(\d+)\/(.+)$/.exec(value)
    return match && match[1] !== '0' ? [{ pid: match[1], name: match[2] }] : []
  }
  return [...value.matchAll(/"((?:[^"\\]|\\.)*)",pid=(\d+)/g)]
    .filter(match => match[2] !== '0').map(match => ({ pid: match[2], name: match[1].replace(/\\(["\\])/g, '$1') }))
}

function byteCounter(text: string, field: string) {
  const value = new RegExp(`(?:^|\\s)${field}:(\\d+)\\b`).exec(text)?.[1]
  return value === undefined ? undefined : Number(value)
}

function sockets(text: string): Socket[] {
  const found: Socket[] = []
  const established = /^(ESTAB|ESTABLISHED)$/
  let preceding: Socket | undefined
  for (const line of text.split('\n')) {
    const parts = line.trim().split(/\s+/)
    const hasProtocol = /^tcp[46]?$/.test(parts[0])
    // ss may omit the protocol column when sampling TCP alone.
    if (!hasProtocol && parts[0] !== 'LISTEN' && !established.test(parts[0])) {
      if (preceding && /^\s+\S/.test(line)) {
        preceding.sent ??= byteCounter(line, 'bytes_acked') ?? byteCounter(line, 'bytes_sent')
        preceding.received ??= byteCounter(line, 'bytes_received')
      }
      preceding = undefined
      continue
    }
    preceding = undefined
    const netstat = hasProtocol && /^\d+$/.test(parts[1])
    const localIndex = netstat || !hasProtocol ? 3 : 4
    const local = endpoint(parts[localIndex])
    const peer = endpoint(parts[localIndex + 1])
    if (!local || !peer) continue
    const state = parts[netstat ? 5 : Number(hasProtocol)]
    const listening = state === 'LISTEN'
    if (!listening && (!established.test(state) || !Number(peer.port))) continue
    const details = parts.slice(netstat ? 6 : localIndex + 2).join(' ')
    const processes = owners(details, netstat)
    if (!processes.length) continue
    preceding = { listening, local, peer, owners: processes, inode: /\bino:(\d+)/.exec(details)?.[1],
      sent: byteCounter(details, 'bytes_acked') ?? byteCounter(details, 'bytes_sent'), received: byteCounter(details, 'bytes_received') }
    found.push(preceding)
  }
  return found
}

function listenerFor(socket: Socket, candidates: Socket[]) {
  const host = socket.local.host
  const { family } = socket.local
  const eligible = candidates.filter(candidate => candidate.local.host === host || candidate.local.host === '*' ||
    (candidate.local.host === '0.0.0.0' && family === 4) || (candidate.local.host === '::' && family === 6))
  const exact = eligible.filter(candidate => candidate.local.host === host)
  const matches = exact.length ? exact : eligible
  return matches.find(candidate => candidate.owners.some(owner => socket.owners.some(peer => peer.pid === owner.pid))) ??
    (matches.length === 1 ? matches[0] : undefined)
}

export function networkTable(text: string, sampling: NetworkSamplingState = {}, now = performance.now()): DiagnosticSection {
  const rows = sockets(text)
  const tracked = new Map<string, { sent: number; received: number }>()
  const tupleKey = (local: Endpoint, peer: Endpoint) => JSON.stringify([local.host.split('%')[0], local.port, peer.host.split('%')[0], peer.port])
  for (const line of text.split('__EZ_CONNTRACK__')[1]?.split('\n') ?? []) {
    if (!/\btcp\b/.test(line)) continue
    const fields = [...line.matchAll(/\b(src|dst|sport|dport|bytes)=(\S+)/g)]
    const directions: Record<string, string>[] = []
    for (const [, name, value] of fields) {
      if (name === 'src') directions.push({})
      if (directions.length) directions[directions.length - 1][name] = value
    }
    if (directions.length !== 2) continue
    const [outgoing, incoming] = directions
    if (![outgoing.bytes, incoming.bytes].every(value => /^\d+$/.test(value ?? ''))) continue
    const local = endpoint(outgoing.src + ':' + outgoing.sport)
    const peer = endpoint(outgoing.dst + ':' + outgoing.dport)
    if (!local || !peer) continue
    tracked.set(tupleKey(local, peer), { sent: Number(outgoing.bytes), received: Number(incoming.bytes) })
    const replyLocal = endpoint(incoming.src + ':' + incoming.sport)
    const replyPeer = endpoint(incoming.dst + ':' + incoming.dport)
    if (replyLocal && replyPeer) tracked.set(tupleKey(replyLocal, replyPeer), { sent: Number(incoming.bytes), received: Number(outgoing.bytes) })
  }
  const elapsed = sampling.time === undefined ? 0 : (now - sampling.time) / 1000
  const previous = sampling.sockets
  const current: NonNullable<NetworkSamplingState['sockets']> = new Map()
  for (const socket of rows) {
    if (socket.listening) continue
    const fallback = tracked.get(tupleKey(socket.local, socket.peer))
    const source = [socket.sent !== undefined, socket.received !== undefined]
    socket.sent ??= fallback?.sent
    socket.received ??= fallback?.received
    const key = JSON.stringify([socket.owners.map(owner => owner.pid), tupleKey(socket.local, socket.peer), socket.inode,
      source])
    const old = previous?.get(key)
    current.set(key, { sent: socket.sent, received: socket.received })
    const rate = (value?: number, before?: number) => value !== undefined && before !== undefined && elapsed > 0 && elapsed < 10 && value >= before
      ? (value - before) / elapsed : undefined
    socket.sent = rate(socket.sent, old?.sent)
    socket.received = rate(socket.received, old?.received)
  }
  sampling.time = now
  sampling.sockets = current
  const listeners = new Map<string, Socket[]>()
  const activity = new Map<string, Activity>()
  const rowFor = (owner: Owner, local?: Endpoint) => {
    const key = JSON.stringify([owner.pid, local?.host, local?.port])
    let row = activity.get(key)
    if (!row) {
      row = { key, owner, local, peers: new Set(), count: 0, sent: 0, received: 0, connections: [] }
      activity.set(key, row)
    }
    return row
  }
  for (const socket of rows) {
    if (!socket.listening) continue
    const key = socket.local.port
    const atPort = listeners.get(key) ?? []
    atPort.push(socket)
    listeners.set(key, atPort)
    rowFor(socket.owners[0], socket.local)
  }
  for (const socket of rows) {
    if (socket.listening) continue
    const listener = listenerFor(socket, listeners.get(socket.local.port) ?? [])
    const row = listener ? rowFor(listener.owners[0], listener.local) : rowFor(socket.owners[0])
    row.peers.add(socket.peer.host)
    row.count++
    row.connections.push({ key: JSON.stringify([row.key, socket.local.host, socket.local.port, socket.peer.host, socket.peer.port, socket.inode ?? null]),
      host: socket.peer.host, port: socket.peer.port, localHost: socket.local.host, localPort: socket.local.port,
      upload: socket.sent, download: socket.received })
    row.sent = row.sent === undefined || socket.sent === undefined ? undefined : row.sent + socket.sent
    row.received = row.received === undefined || socket.received === undefined ? undefined : row.received + socket.received
  }
  return { kind: 'endpoints', title: '监听端口', columns: ['PID', '名称', '监听IP', '端口', 'IP数', '连接数', '上传速度', '下载速度'],
    text: text.includes('远程主机无法读取网络连接。') ? '远程主机无法读取网络连接。' :
      rows.some(socket => !socket.listening && (socket.sent === undefined || socket.received === undefined))
        ? previous ? '部分连接缺少可比较的流量计数。OpenWrt 需提供 TCP 统计或已启用字节统计的 conntrack，新连接将在下一次采样后显示速度。'
          : '正在采样，下一次刷新显示传输速度。' : undefined,
    endpoints: [...activity.values()].map(row => ({ key: row.key, pid: row.owner.pid, name: row.owner.name,
      host: row.local?.host, port: row.local?.port, connections: row.connections })),
    rows: [...activity.values()].map(row => [row.owner.pid, row.owner.name, row.local?.host ?? '—', row.local?.port ?? '—',
      String(row.peers.size), String(row.count), String(row.sent ?? '—'), String(row.received ?? '—')]) }
}

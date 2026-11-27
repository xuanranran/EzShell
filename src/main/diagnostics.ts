import { execFile } from 'node:child_process'
import { isIP } from 'node:net'
import path from 'node:path'
import { promisify } from 'node:util'
import type { Client, ClientChannel } from 'ssh2'
import type { Diagnostic, DiagnosticSection, HostStats } from '../shared/api'

const runLocal = promisify(execFile)
const outputLimit = 512 * 1024

function readRemote(client: Client, command: string, signal: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    let channel: ClientChannel | undefined
    let done = false
    let text = ''
    const finish = (error?: Error) => {
      if (done) return
      done = true
      clearTimeout(timeout)
      signal.removeEventListener('abort', abort)
      if (error) { channel?.close(); reject(error) }
      else resolve(text)
    }
    const abort = () => finish(new Error('SSH 会话已关闭。'))
    const timeout = setTimeout(() => finish(new Error('远程诊断请求超时。')), 12000)
    if (signal.aborted) { abort(); return }
    signal.addEventListener('abort', abort, { once: true })
    client.exec(`LC_ALL=C; export LC_ALL; ${command}`, (error, stream) => {
      if (error) { finish(error); return }
      if (done) { stream.close(); return }
      channel = stream
      stream.setEncoding('utf8')
      stream.on('data', (chunk: string) => {
        text += chunk
        if (text.length > outputLimit) finish(new Error('远程诊断结果过大。'))
      })
      stream.stderr.resume()
      stream.once('error', finish)
      stream.once('close', () => finish())
    })
  })
}

function sections(output: string) {
  return new Map(output.split(/^---([a-z0-9]+)---\r?$/m).slice(1).flatMap((value, index, parts) =>
    index % 2 === 0 ? [[value, parts[index + 1].trim()] as const] : []))
}

function percent(total: number, used: number) {
  return total > 0 ? Math.max(0, Math.min(100, Math.round(used / total * 100))) : undefined
}

export async function measureHost(client: Client, signal: AbortSignal): Promise<HostStats> {
  const output = sections(await readRemote(client, [
    'echo ---uptime---; uptime', 'echo ---mem---; cat /proc/meminfo',
    'echo ---disk---; df -Pk / | tail -n 1', 'echo ---load---; cat /proc/loadavg',
    "echo ---cpu---; if [ -r /proc/stat ]; then grep '^cpu ' /proc/stat; sleep 1; grep '^cpu ' /proc/stat; fi",
  ].join('; '), signal))
  const mem = new Map([...String(output.get('mem') ?? '').matchAll(/^([A-Za-z()]+):\s+(\d+)/gm)].map(match => [match[1], Number(match[2])]))
  const total = mem.get('MemTotal') ?? 0
  const available = mem.get('MemAvailable') ?? ((mem.get('MemFree') ?? 0) + (mem.get('Buffers') ?? 0) + (mem.get('Cached') ?? 0))
  const used = Math.max(0, total - available)
  const swap = mem.get('SwapTotal') ?? 0
  const swapUsed = Math.max(0, swap - (mem.get('SwapFree') ?? 0))
  const [first, second] = (output.get('cpu') ?? '').split('\n').map(line => line.trim().split(/\s+/).slice(1, 9).map(Number))
  const elapsed = first && second && second.reduce((sum, value, i) => sum + value - first[i], 0)
  const idle = first && second && (second[3] + (second[4] ?? 0)) - (first[3] + (first[4] ?? 0))
  const mib = (value: number) => Math.round(value / 1024)
  return { uptime: output.get('uptime'), load: output.get('load')?.split(/\s+/).slice(0, 3).join(' '),
    disk: output.get('disk')?.match(/\b\d+%/)?.[0], memory: total ? `${mib(used)} / ${mib(total)} MiB` : undefined,
    memoryPercent: percent(total, used), swap: mem.has('SwapTotal') ? `${mib(swapUsed)} / ${mib(swap)} MiB` : undefined,
    swapPercent: mem.has('SwapTotal') ? percent(swap, swapUsed) ?? 0 : undefined, cpu: elapsed && idle !== undefined ? percent(elapsed, elapsed - idle) : undefined }
}

const reports = {
  system: [
    ['platform', '系统', 'uname -srm; hostname; if [ -r /etc/os-release ]; then grep -E "^(PRETTY_NAME|VERSION)=" /etc/os-release; fi'],
    ['cpu', '处理器', 'if command -v lscpu >/dev/null; then lscpu; else head -n 28 /proc/cpuinfo; fi'],
    ['uptime', '运行时间与负载', 'uptime'], ['memory', '内存与交换空间', 'free -h || free'], ['disk', '文件系统', 'df -hP || df -k'],
  ],
  network: [
    ['interfaces', '网卡与地址', 'ip -br address || ip address || ifconfig -a'],
    ['traffic', '接口累计流量', 'cat /proc/net/dev'],
    ['listen', '监听端口', 'ss -H -lntup || netstat -lntup || netstat -lntu'],
  ],
  routes: [
    ['ipv4', 'IPv4 路由表', 'ip -4 route show table all || route -n'],
    ['ipv6', 'IPv6 路由表', 'ip -6 route show table all || netstat -rn -A inet6'],
  ],
} as const

function netTable(text: string): DiagnosticSection {
  const lines = text.split('\n').map(line => line.trim().split(/\s+/)).filter(parts => /^(tcp|udp)(6|[46])?$/.test(parts[0]))
  const rows = lines.flatMap(([protocol, ...parts]) => {
    const isNetstat = /^\d+$/.test(parts[0])
    const local = parts[isNetstat ? 2 : 3]
    if (!local) return []
    const split = local.lastIndexOf(':')
    const process = parts.slice(isNetstat ? (protocol.startsWith('tcp') ? 5 : 4) : 5).join(' ')
    return [[protocol, local.slice(0, split), local.slice(split + 1), process || '—']]
  })
  return rows.length ? { title: '监听端口', columns: ['协议', '监听地址', '端口', '进程 / PID'], rows } : { title: '监听端口', text }
}

export async function diagnosticReport(client: Client, kind: Exclude<Diagnostic, 'trace'>, signal: AbortSignal) {
  const queries = reports[kind]
  const result = sections(await readRemote(client, queries.map(([id, , command]) => `echo ---${id}---; ( ${command} ) 2>/dev/null`).join('; '), signal))
  return queries.map(([id, title]) => {
    const text = result.get(id) || '远程主机未返回数据。'
    return id === 'listen' ? netTable(text) : { title, text }
  })
}

export async function traceRoute(host: string, signal: AbortSignal): Promise<DiagnosticSection[]> {
  const windows = process.platform === 'win32'
  const program = windows ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tracert.exe') : 'traceroute'
  const args = windows ? ['-d', '-h', '20', '-w', '750', host] : ['-n', '-m', '20', '-w', '1', ...(host.includes(':') ? ['-6'] : []), host]
  if (host.startsWith('-')) throw new Error('主机地址无效。')
  const render = (output: string): DiagnosticSection[] => {
    const rows = [...output.matchAll(/^\s*(\d+)\s+([^\r\n]+)$/gm)].map(([, hop, details]) => {
      const tokens = details.split(/\s+/)
      const addresses = [...new Set(tokens.map(value => value.replace(/^\(|\)$/g, '')).filter(value => isIP(value)))]
      // Windows localizes the time unit. The numeric samples stay separate from addresses.
      const timings = windows ? tokens.flatMap(token => {
        const sample = /^(<?\d+(?:[.,]\d+)?)(?:ms)?$/i.exec(token)?.[1]
        return sample ? [`${sample} ms`] : []
      }) : [...details.matchAll(/(<?\s*\d+(?:\.\d+)?)\s*ms\b/g)].map(value => `${value[1].trim()} ms`)
      const missed = details.split('*').length - 1
      return [hop, addresses.join(', ') || '—', timings.join('  ') || '—', String(missed)]
    })
    const title = `本机到 ${host} 的追踪`
    return [rows.length ? { title, columns: ['跳数', '地址', '往返耗时', '未响应次数'], rows }
      : { title, text: '路由追踪未返回跳点。' }]
  }
  try {
    const { stdout } = await runLocal(program, args, { timeout: 55000, maxBuffer: 128 * 1024, windowsHide: true, signal })
    return render(stdout)
  } catch (error) {
    const info = error as { code?: string; stdout?: string }
    if (info.stdout?.trim()) return render(info.stdout)
    throw new Error(info.code === 'ENOENT' ? '本机未安装路由追踪工具。' : '路由追踪未完成。')
  }
}

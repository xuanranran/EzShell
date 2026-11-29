import { execFile } from 'node:child_process'
import { isIP } from 'node:net'
import path from 'node:path'
import { promisify } from 'node:util'
import type { Client, ClientChannel } from 'ssh2'
import type { Diagnostic, DiagnosticSection, HostProcess, HostStats, InterfaceRate, MountUsage, ProcessDetails } from '../shared/api'
import { lookupIpLocation } from './ip-location'
import { networkSample, networkTable, type NetworkSamplingState } from './network-endpoints'

const runLocal = promisify(execFile)
const outputLimit = 512 * 1024

function readRemote(client: Client, command: string, signal: AbortSignal, onFirstOutput?: (latency: number) => void) {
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
    const sent = performance.now()
    client.exec(`LC_ALL=C; export LC_ALL; ${command}`, (error, stream) => {
      if (error) { finish(error); return }
      if (done) { stream.close(); return }
      channel = stream
      stream.setEncoding('utf8')
      if (onFirstOutput) stream.once('data', () => onFirstOutput(Math.round(performance.now() - sent)))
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

// /proc also works with the reduced ps supplied by BusyBox and OpenWrt.
const processSample = String.raw`'
  BEGIN {
    for (indexOfFile = 1; indexOfFile < ARGC; indexOfFile++) {
      file = ARGV[indexOfFile];
      if (file ~ /passwd$/) {
        while ((getline line < file) > 0) { split(line, entry, ":"); users[entry[3]] = entry[1] }
      } else if ((getline line < file) > 0 && line ~ /^[0-9]+ \(/) {
        sample(file, line);
      }
      close(file);
    }
    exit;
  }
  function sample(file, line,    filename, pid, tail, name, stat, status, uid, rss, field, data) {
    split(file, filename, "/"); pid = filename[3]; tail = line; sub(/^.*\) /, "", tail);
    name = line; sub(/^[0-9]+ \(/, "", name); sub(/\) [^)]*$/, "", name); gsub(/[[:cntrl:]]/, " ", name);
    split(tail, stat, " "); if (stat[20] == "") return;
    if (!details) { printf "%s\t%s\t%.0f\n", pid, stat[20], stat[12] + stat[13]; return }
    status = "/proc/" pid "/status"; uid = ""; rss = "";
    while ((getline field < status) > 0) {
      split(field, data, " "); if (data[1] == "Uid:") uid = data[2];
      if (data[1] == "VmRSS:") { rss = data[2]; break }
    }
    close(status);
    printf "%s\t%s\t%.0f\t%s\t%s\t%s\n", pid, stat[20], stat[12] + stat[13], (uid in users ? users[uid] : uid), rss, name;
  }'`

const cpuSample = 'echo ---cpu---; grep "^cpu " /proc/stat; echo ---cores---; grep -c "^cpu[0-9]" /proc/stat'
const processRows = `echo ---process---; awk -v details=1 ${processSample} /etc/passwd /proc/[0-9]*/stat 2>/dev/null`

export type ProcessSamplingState = { previous?: { cpu: string; processes: string; at: number } }

function cpuTotals(output: Map<string, string>) {
  const cpu = (line: string | undefined) => line?.trim().split(/\s+/).slice(1, 9).map(Number) ?? []
  const [legacyFirst, legacySecond] = (output.get('cpu') ?? '').split('\n')
  const first = cpu(legacyFirst)
  const second = cpu(output.get('cpuend') ?? legacySecond)
  if (first.length < 4 || first.length !== second.length) return undefined
  const delta = second.map((value, i) => Math.max(0, value - first[i]))
  const elapsed = delta.reduce((sum, value) => sum + value, 0)
  const idle = delta[3] + (delta[4] ?? 0)
  return elapsed > 0 ? { elapsed, idle, breakdown: delta.map(value => Math.round(value / elapsed * 1000) / 10) } : undefined
}

function parseProcessRows(output: Map<string, string>): HostProcess[] {
  const previous = new Map((output.get('ticks') ?? '').split('\n').map(line => {
    const [pid, started, ticks] = line.split('\t')
    return [`${pid}:${started}`, Number(ticks)]
  }))
  const commands = new Map((output.get('args') ?? '').split('\n').flatMap(line => {
    const record = /^\s*(\d+)\s+(.*)$/.exec(line)
    return record ? [[Number(record[1]), record[2]] as const] : []
  }))
  const paths = new Map((output.get('exes') ?? '').split('\n').flatMap(line => {
    const record = /^(\d+)\t(.+)$/.exec(line) ?? /^l\S*\s+.*? \/proc\/(\d+)\/exe -> (.+)$/.exec(line)
    return record ? [[Number(record[1]), record[2]] as const] : []
  }))
  const elapsed = cpuTotals(output)?.elapsed
  const cores = Number(output.get('cores')) || 1
  const memoryTotal = Number(/^MemTotal:\s+(\d+)/m.exec(output.get('mem') ?? '')?.[1])
  return (output.get('process') ?? '').split('\n').flatMap(line => {
    const [id, started, ticks, user, memory, name] = line.split('\t')
    if (!/^\d+$/.test(id) || !started || !name) return []
    const pid = Number(id)
    const prior = previous.get(`${id}:${started}`)
    const delta = prior === undefined ? NaN : Number(ticks) - prior
    const cpu = elapsed && delta >= 0 ? Math.round(delta / elapsed * cores * 1000) / 10 : undefined
    const memoryKiB = /^\d+$/.test(memory) ? Number(memory) : undefined
    const memoryPercent = memoryKiB !== undefined && memoryTotal > 0 ? memoryKiB * 100 / memoryTotal : undefined
    return [{ pid, started, name, user: user || '—', memoryKiB, memoryPercent,
      cpu, command: commands.get(pid), executable: paths.get(pid) }]
  })
}

function mounts(text: string): MountUsage[] {
  return text.split('\n').flatMap(line => {
    const row = /^(.+?)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)%\s+(.+)$/.exec(line)
    return row ? [{ device: row[1], totalKiB: Number(row[2]), usedKiB: Number(row[3]), availableKiB: Number(row[4]), percent: Number(row[5]), path: row[6] }] : []
  })
}

function interfaceRates(output: Map<string, string>): InterfaceRate[] {
  const parse = (text: string | undefined) => new Map((text ?? '').split('\n').flatMap(line => {
    const match = /^\s*(.+):\s*(\d+(?:\s+\d+){15})\s*$/.exec(line)
    if (!match) return []
    const counters = match[2].split(/\s+/).map(Number)
    return [[match[1].trim(), { receive: counters[0], transmit: counters[8] }] as const]
  }))
  const interval = Number(output.get('end')) - Number(output.get('start'))
  if (!(interval > 0)) return []
  const initial = parse(output.get('netstart'))
  return [...parse(output.get('netend'))].flatMap(([name, now]) => {
    const previous = initial.get(name)
    return previous ? [{ name, receivedBytes: now.receive, sentBytes: now.transmit, receive: Math.max(0, (now.receive - previous.receive) / interval),
      transmit: Math.max(0, (now.transmit - previous.transmit) / interval) }] : []
  })
}

export type HostSamplingState = {
  previous?: Map<string, string>
  mounted?: MountUsage[]
  mountRequest?: Promise<void>
}

function uptimeLabel(clock?: string, fallback?: string) {
  const seconds = clock ? Number(clock) : NaN
  if (Number.isFinite(seconds) && seconds >= 0) {
    const minutes = Math.floor(seconds / 60)
    if (minutes >= 1440) return `${Math.floor(minutes / 1440)} 天`
    if (minutes >= 60) return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`
    return `${minutes} 分钟`
  }
  const time = fallback?.match(/\bup\s+(.+?)(?=,\s*(?:\d+ users?\b|load average:)|$)/i)?.[1]
  if (!time) return undefined
  const days = time.match(/^(\d+) days?\b/)
  return days ? `${days[1]} 天` : time
}

export async function measureHost(client: Client, signal: AbortSignal, sampling: HostSamplingState): Promise<HostStats> {
  let responseMs: number | undefined
  const snapshot = readRemote(client, [
    'echo ---uptime---; uptime -p 2>/dev/null || uptime', 'echo ---mem---; cat /proc/meminfo 2>/dev/null',
    'echo ---load---; cat /proc/loadavg 2>/dev/null',
    'echo ---platform---; uname -s; uname -r; uname -m; uname -n; uname -v',
    "echo ---distribution---; sed -n 's/^PRETTY_NAME=//p' /etc/os-release 2>/dev/null",
    'echo ---cpuinfo---; head -n 80 /proc/cpuinfo 2>/dev/null', cpuSample, processRows,
    'echo ---netend---; cat /proc/net/dev 2>/dev/null; echo ---clock---; cut -d " " -f 1 /proc/uptime 2>/dev/null',
  ].join('; '), signal, latency => { responseMs = latency })
  // df can block on an unavailable network mount while the other counters remain readable.
  sampling.mountRequest ??= readRemote(client, 'df -Pk 2>/dev/null', signal).then(text => {
    const rows = mounts(text)
    if (rows.length) sampling.mounted = rows
  }, () => {}).finally(() => { sampling.mountRequest = undefined })
  const output = sections(await snapshot)
  const previous = sampling.previous
  sampling.previous = new Map(output)
  if (previous) {
    output.set('cpuend', output.get('cpu') ?? '')
    output.set('cpu', previous.get('cpu') ?? '')
    output.set('ticks', previous.get('process') ?? '')
    output.set('netstart', previous.get('netend') ?? '')
    output.set('start', previous.get('clock') ?? '')
    output.set('end', output.get('clock') ?? '')
  }
  const mem = new Map([...String(output.get('mem') ?? '').matchAll(/^([A-Za-z()]+):\s+(\d+)/gm)].map(match => [match[1], Number(match[2])]))
  const total = mem.get('MemTotal') ?? 0
  const available = mem.get('MemAvailable') ?? ((mem.get('MemFree') ?? 0) + (mem.get('Buffers') ?? 0) + (mem.get('Cached') ?? 0))
  const used = Math.max(0, total - available)
  const swap = mem.get('SwapTotal') ?? 0
  const swapUsed = Math.max(0, swap - (mem.get('SwapFree') ?? 0))
  const cpu = cpuTotals(output)
  const mounted = sampling.mounted ?? []
  const root = mounted.find(item => item.path === '/')
  const mib = (value: number) => Math.round(value / 1024)
  const [kernel, release, architecture, hostname, build] = (output.get('platform') ?? '').split('\n')
  const hardware = output.get('cpuinfo') ?? ''
  const field = (name: string) => new RegExp(`^(?:${name})\\s*:\\s*(.+)$`, 'im').exec(hardware)?.[1].trim()
  const frequency = field('cpu MHz')
  const memoryUse = (totalKiB: number, usedKiB: number, availableKiB: number) => ({ totalKiB, usedKiB, availableKiB, percent: percent(totalKiB, usedKiB) ?? 0 })
  const processes = parseProcessRows(output)
  const cpuOrder = (a: HostProcess, b: HostProcess) => (b.cpu ?? -1) - (a.cpu ?? -1)
  const memoryOrder = (a: HostProcess, b: HostProcess) => (b.memoryKiB ?? -1) - (a.memoryKiB ?? -1)
  return { uptime: uptimeLabel(output.get('clock'), output.get('uptime')), load: output.get('load')?.split(/\s+/).slice(0, 3).join(', '),
    disk: root ? `${root.percent}%` : undefined, memory: total ? `${mib(used)} / ${mib(total)} MiB` : undefined,
    memoryPercent: percent(total, used), swap: mem.has('SwapTotal') ? `${mib(swapUsed)} / ${mib(swap)} MiB` : undefined,
    swapPercent: mem.has('SwapTotal') ? percent(swap, swapUsed) ?? 0 : undefined, cpu: cpu && percent(cpu.elapsed, cpu.elapsed - cpu.idle),
    responseMs, processes: [...processes].sort((a, b) => cpuOrder(a, b) || memoryOrder(a, b)).slice(0, 5),
    memoryProcesses: processes.sort((a, b) => memoryOrder(a, b) || cpuOrder(a, b)).slice(0, 5),
    mounts: mounted, interfaces: interfaceRates(output), cpuBreakdown: cpu?.breakdown,
    ram: total ? memoryUse(total, used, available) : undefined, swapSpace: mem.has('SwapTotal') ? memoryUse(swap, swapUsed, swap - swapUsed) : undefined,
    system: { distribution: output.get('distribution')?.replace(/^"|"$/g, '') || build, kernel, release, architecture, hostname,
      cpuModel: field('model name|Hardware|uarch') || /^Processor\s*:\s*([^0-9\s].+)$/m.exec(hardware)?.[1], cores: Number(output.get('cores')) || undefined,
      frequency: frequency ? `${frequency} MHz` : undefined, cache: field('cache size'), bogomips: field('bogomips') } }
}

export async function readProcesses(client: Client, signal: AbortSignal, sampling: ProcessSamplingState) {
  const at = performance.now()
  const previous = sampling.previous && at - sampling.previous.at < 3000 ? sampling.previous : undefined
  const command = [cpuSample,
    ...(!previous ? [`echo ---ticks---; awk -v details=0 ${processSample} /proc/[0-9]*/stat 2>/dev/null`,
      'sleep 0.15 2>/dev/null', 'echo ---cpuend---; grep "^cpu " /proc/stat'] : []),
    processRows,
    "echo ---mem---; grep '^MemTotal:' /proc/meminfo 2>/dev/null",
    'echo ---args---; (ps -ww -eo pid=,args= 2>/dev/null || ps w -o pid,args 2>/dev/null) | cut -c 1-1024',
    'echo ---exes---; LC_ALL=C QUOTING_STYLE=literal ls -ld /proc/[0-9]*/exe 2>/dev/null',
  ].join('; ')
  const snapshot = sections(await readRemote(client, command, signal))
  const current = { cpu: snapshot.get('cpuend') ?? snapshot.get('cpu') ?? '', processes: snapshot.get('process') ?? '', at }
  if (previous) {
    snapshot.set('cpuend', current.cpu)
    snapshot.set('cpu', previous.cpu)
    snapshot.set('ticks', previous.processes)
  }
  const output = parseProcessRows(snapshot)
  if (!output.length) throw new Error('无法读取进程列表。此功能需要远端系统提供 Linux /proc。')
  sampling.previous = current.cpu ? current : undefined
  return output
}

export async function readProcessDetails(client: Client, signal: AbortSignal, pid: number, started?: string): Promise<ProcessDetails> {
  if (!Number.isSafeInteger(pid) || pid < 1) throw new Error('进程编号无效。')
  const command = String.raw`dir=/proc/${pid};
start_time() { awk '{ sub(/^.*\) /, ""); print $20 }' "$dir/stat" 2>/dev/null; }
before=$(start_time); [ -n "$before" ] || exit;
exe=$(readlink "$dir/exe" 2>/dev/null); cwd=$(readlink "$dir/cwd" 2>/dev/null);
printf '%s\000%s\000%s\000' "$before" "$exe" "$cwd";
if [ -r "$dir/environ" ]; then
  printf 'readable\000'; head -c 65537 "$dir/environ" 2>/dev/null;
else printf 'unavailable\000'; fi;
printf '\000%s' "$(start_time)"`
  const output = await readRemote(client, command, signal)
  const [before, executable, cwd, readable, ...entries] = output.split('\0')
  if (!before || before !== entries.pop() || (started && before !== started)) throw new Error('该进程已退出或 PID 已被重用。')
  const truncated = Buffer.byteLength(entries.join('\0')) >= 65535 || entries.length > 512
  if (truncated) entries.pop()
  const environment = readable === 'readable' ? entries.slice(0, 512).flatMap(entry => {
    const equals = entry.indexOf('=')
    return equals > 0 ? [{ name: entry.slice(0, equals), value: entry.slice(equals + 1) }] : []
  }) : undefined
  return { executable: executable || undefined, cwd: cwd || undefined, environment, truncated }
}

const reports = {
  system: [
    ['platform', '系统', 'uname -srm; hostname; if [ -r /etc/os-release ]; then grep -E "^(PRETTY_NAME|VERSION)=" /etc/os-release; fi'],
    ['cpu', '处理器', 'if command -v lscpu >/dev/null; then lscpu; else head -n 28 /proc/cpuinfo; fi'],
    ['uptime', '运行时间与负载', 'uptime'], ['memory', '内存与交换空间', 'free -h || free'], ['disk', '文件系统', 'df -hP || df -k'],
  ],
  network: [
    ['listen', '监听端口', networkSample],
  ],
  routes: [
    ['ipv4', 'IPv4 路由表', 'ip -4 route show table all || route -n'],
    ['ipv6', 'IPv6 路由表', 'ip -6 route show table all || netstat -rn -A inet6'],
  ],
} as const

const routeTypes = new Set(['unicast', 'local', 'broadcast', 'multicast', 'throw', 'unreachable', 'prohibit', 'blackhole', 'nat', 'anycast'])
const routeAddress = (value?: string) => value ? isIP(value.split(/[/%]/, 1)[0]) : 0

function routeTable(title: string, text: string, ipv6: boolean): DiagnosticSection {
  // ip prints extra nexthops on indented continuation lines when a route has multiple gateways.
  const lines = text.replace(/\n[ \t]+(nexthop\b)/g, ' $1').split('\n')
  const rows = lines.flatMap(line => {
    const fields = line.trim().split(/\s+/)
    const type = routeTypes.has(fields[0]) ? fields.shift() : undefined
    const destination = fields.shift()
    if (!destination || (destination !== 'default' && !routeAddress(destination))) return []
    const [gateway, third, fourth, fifth] = fields
    if (!ipv6 && routeAddress(gateway) === 4 && routeAddress(third) === 4 && /^\d+$/.test(fifth ?? '') && fields.length >= 7) {
      const bits = third.split('.').map(part => Number(part).toString(2).padStart(8, '0')).join('')
      const target = /^1*0*$/.test(bits) ? `${destination}/${bits.indexOf('0') === -1 ? 32 : bits.indexOf('0')}` : `${destination} / ${third}`
      return [[target, gateway, fields[6], fifth, '—', fourth]]
    }
    if (ipv6 && routeAddress(gateway) === 6 && /^\d+$/.test(fourth ?? '') && fields.length >= 6) {
      return [[destination, gateway, fields[5], fourth, '—', third]]
    }
    const values: Record<string, string> = {}
    const attributes = type ? [type] : []
    for (let i = 0; i < fields.length; i++) {
      const name = fields[i]
      if (name === 'nexthop') { attributes.push(...fields.slice(i)); break }
      if (['via', 'dev', 'metric', 'table'].includes(name) && fields[i + 1] && !values[name]) {
        if (name === 'via' && /^inet6?$/.test(fields[i + 1]) && fields[i + 2]) i++
        values[name] = fields[++i]
      } else attributes.push(name)
    }
    return [[destination, values.via ?? '—', values.dev ?? '—', values.metric ?? '—', values.table ?? '—', attributes.join(' ') || '—']]
  })
  return { title, columns: ['目的网络', '网关', '接口', '度量值', '路由表', '属性'], rows }
}

export async function diagnosticReport(client: Client, kind: Exclude<Diagnostic, 'trace'>, signal: AbortSignal, networkSampling?: NetworkSamplingState) {
  const queries = reports[kind]
  const result = sections(await readRemote(client, queries.map(([id, , command]) => `echo ---${id}---; ( ${command} ) 2>/dev/null`).join('; '), signal))
  return Promise.all(queries.map(async ([id, title]) => {
    const text = result.get(id) ?? ''
    if (id === 'listen') {
      const report = networkTable(text, networkSampling)
      const locations = new Map<string, Promise<string | undefined>>()
      await Promise.all((report.endpoints ?? []).flatMap(endpoint => endpoint.connections.map(async peer => {
        let location = locations.get(peer.host)
        if (!location) { location = lookupIpLocation(peer.host); locations.set(peer.host, location) }
        peer.location = await location
      })))
      signal.throwIfAborted()
      return report
    }
    if (id === 'ipv4' || id === 'ipv6') return routeTable(title, text, id === 'ipv6')
    return { title, text: text || '远程主机未返回数据。' }
  }))
}

export async function traceRoute(host: string, signal: AbortSignal): Promise<DiagnosticSection[]> {
  const windows = process.platform === 'win32'
  const mac = process.platform === 'darwin'
  const ipv6 = host.includes(':')
  const program = windows ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tracert.exe') :
    mac ? (ipv6 ? '/usr/sbin/traceroute6' : '/usr/sbin/traceroute') : 'traceroute'
  const args = windows ? ['-d', '-h', '32', '-w', '750', host] : ['-n', '-m', '32', '-w', '1', ...(!mac && ipv6 ? ['-6'] : []), host]
  if (host.startsWith('-')) throw new Error('主机地址无效。')
  const render = async (output: string): Promise<DiagnosticSection[]> => {
    const locations = new Map<string, Promise<string | undefined>>()
    const locate = (address: string) => {
      const existing = locations.get(address)
      if (existing) return existing
      const location = lookupIpLocation(address)
      locations.set(address, location)
      return location
    }
    const rows = await Promise.all([...output.matchAll(/^\s*(\d+)\s+([^\r\n]+)$/gm)].map(async ([, hop, details]) => {
      const tokens = details.split(/\s+/)
      const addresses = [...new Set(tokens.map(value => value.replace(/^\(|\)$/g, '')).filter(value => isIP(value)))]
      // Windows localizes the time unit. The numeric samples stay separate from addresses.
      const timings = windows ? tokens.flatMap(token => {
        const sample = /^(<?\d+(?:[.,]\d+)?)(?:ms)?$/i.exec(token)?.[1]
        return sample ? [sample] : []
      }) : [...details.matchAll(/(<?\s*\d+(?:\.\d+)?)\s*ms\b/g)].map(value => value[1].replace(/\s/g, ''))
      const missed = details.split('*').length - 1
      const samples = timings.length + missed
      const location = [...new Set((await Promise.all(addresses.map(locate))).filter(Boolean))].join(' / ')
      return [hop, addresses.join(', ') || '*', timings.join(' '), samples ? String(Math.round(missed * 100 / samples)) : '', location]
    }))
    const title = `本机到 ${host} 的直连探测（不经过 SSH 代理或跳板）`
    return [rows.length ? { title, columns: ['', 'IP', '延迟ms', '丢包%', '位置'], rows }
      : { title, text: '路由追踪未返回跳点。' }]
  }
  try {
    const { stdout } = await runLocal(program, args, { timeout: 105000, maxBuffer: 128 * 1024, windowsHide: true, signal })
    return render(stdout)
  } catch (error) {
    const info = error as { code?: string; stdout?: string }
    if (info.stdout?.trim()) return render(info.stdout)
    throw new Error(info.code === 'ENOENT' ? '本机未安装路由追踪工具。' : '路由追踪未完成。')
  }
}

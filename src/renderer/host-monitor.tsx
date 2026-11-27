import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Copy, RefreshCw, Search, X } from 'lucide-react'
import type { DiagnosticSection, HostProcess, HostStats, ProcessDetails } from '../shared/api'
import { cleanError } from './terminal'

export const diagnosticTitles = { system: '系统信息', network: '网络', processes: '进程', routes: '路由' }
export type DiagnosticPane = keyof typeof diagnosticTitles
const api = () => window.workbench
type Sample = [number, number?]
type ProcessOrder = 'cpu' | 'memoryKiB'

export function useHostStats(id?: string) {
  const [state, setState] = useState<{ id: string; info?: HostStats; failed: boolean; updated?: number }>()
  const [busyId, setBusyId] = useState<string>()
  const running = useRef<{ id: string } | undefined>(undefined)
  const refresh = useCallback(async () => {
    if (!id || running.current?.id === id) return
    const request = { id }
    running.current = request
    setBusyId(id)
    try {
      const info = await api().stats(id)
      if (running.current === request) setState({ id, info, failed: false, updated: Date.now() })
    } catch {
      if (running.current === request) setState(previous => ({ ...(previous?.id === id ? previous : { id }), failed: true }))
    } finally {
      if (running.current === request) { running.current = undefined; setBusyId(undefined) }
    }
  }, [id])
  useEffect(() => {
    if (!id) return
    void refresh()
    const interval = setInterval(refresh, 1000)
    return () => {
      clearInterval(interval)
      if (running.current?.id === id) running.current = undefined
    }
  }, [id, refresh])
  return { info: state?.id === id ? state?.info : undefined, failed: state?.id === id && !!state?.failed,
    updated: state?.id === id ? state?.updated : undefined, busy: !!id && busyId === id, refresh }
}

type MonitorState = ReturnType<typeof useHostStats>

export function HostMonitor({ id, address, selected, onOpen, onProblem, monitor }: {
  id: string; address: string; selected?: DiagnosticPane; onOpen(value: DiagnosticPane, order?: ProcessOrder): void; onProblem(error: unknown): void; monitor: MonitorState
}) {
  const { info, failed } = monitor
  const [network, setNetwork] = useState<Record<string, Sample[]>>({})
  const [latency, setLatency] = useState<Sample[]>([])
  const [nic, setNic] = useState('')
  const [processOrder, setProcessOrder] = useState<ProcessOrder>('cpu')
  useEffect(() => {
    if (!info) return
    const response = info.responseMs
    if (response !== undefined) setLatency(values => [...values.slice(-29), [response]])
    setNetwork(previous => Object.fromEntries(info.interfaces.map(iface => [iface.name,
      [...(Object.hasOwn(previous, iface.name) ? previous[iface.name].slice(-29) : []), [iface.transmit, iface.receive]]])))
  }, [info])
  const activeNic = info?.interfaces.find(item => item.name === nic) ?? info?.interfaces.find(item => item.name !== 'lo') ?? info?.interfaces[0]
  const rankedProcesses = processOrder === 'cpu' ? info?.processes : info?.memoryProcesses
  const usedAndTotal = (usage?: HostStats['ram']) => usage ? `${formatKiB(usage.usedKiB)} / ${formatKiB(usage.totalKiB)}` : undefined

  return <section className="host-monitor" aria-label="主机监控">
    <div className="monitor-endpoint">
      <span>IP</span>
      <span className="mono host-address" title={address}>{address}</span>
      <button className="text-button monitor-copy" title="复制 SSH 地址" onClick={() => api().copySshAddress(id).catch(onProblem)}><Copy size={12} /> 复制</button>
    </div>
    <button className="monitor-system" aria-pressed={selected === 'system'} onClick={() => onOpen('system')}>系统信息</button>
    {failed ? <p className="monitor-note" role="status">主机指标暂不可用。</p> : !info && <p className="monitor-note" role="status">正在采集主机指标…</p>}
    {info && <>
      <div className="monitor-overview"><span>运行 <strong>{info.uptime || '—'}</strong></span><span>负载 <strong className="mono">{info.load || '—'}</strong></span></div>
      <dl className="monitor-metrics">
        <Metric label="CPU" value={info.cpu} />
        <Metric label="内存" value={info.memoryPercent} detail={usedAndTotal(info.ram)} />
        <Metric label="交换" value={info.swapPercent} detail={usedAndTotal(info.swapSpace)} />
      </dl>
      <section className="monitor-block process-summary">
        <button className="monitor-hit" aria-label="打开进程" aria-pressed={selected === 'processes'} onClick={() => onOpen('processes', processOrder)} />
        <table className="monitor-table"><thead><tr>
          {([['memoryKiB', '内存'], ['cpu', 'CPU']] as const).map(([field, label]) => <th key={field} scope="col" aria-sort={processOrder === field ? 'descending' : 'none'}>
            <button type="button" aria-pressed={processOrder === field} onClick={() => setProcessOrder(field)}>{label}</button></th>)}
          <th scope="col">命令</th></tr></thead><tbody>
          {rankedProcesses?.slice(0, 4).map(process => <tr key={process.pid}><td>{formatKiB(process.memoryKiB)}</td><td>{formatCpu(process.cpu)}</td><td title={process.name}>{process.name}</td></tr>)}
          {!rankedProcesses?.length && <tr><td colSpan={3}>暂无进程数据</td></tr>}
        </tbody></table>
      </section>
      <section className="monitor-block monitor-graph">
        <button className="monitor-hit" aria-label="打开网络" aria-pressed={selected === 'network'} onClick={() => onOpen('network')} />
        <div className="monitor-graph-head">
          {activeNic ? <div className="rate-values mono" title="每秒字节数"><span><ArrowUp size={12} />{formatRate(activeNic.transmit)}</span><span><ArrowDown size={12} />{formatRate(activeNic.receive)}</span></div> : <span>暂无网卡数据</span>}
          {activeNic && <select aria-label="监控网卡" value={activeNic.name} onChange={event => setNic(event.target.value)}>
            {info.interfaces.map(item => <option key={item.name}>{item.name}</option>)}
          </select>}
        </div>
        <Samples label="网卡发送和接收速率，每秒字节数" data={activeNic ? network[activeNic.name] ?? [] : []} format={formatRate} />
      </section>
      <section className="monitor-block monitor-graph">
        <button className="monitor-hit" aria-label="打开路由" aria-pressed={selected === 'routes'} onClick={() => onOpen('routes')} />
        <div className="monitor-graph-head response-head"><span className="mono">{info.responseMs === undefined ? '—' : `${info.responseMs} ms`}</span><span>本机</span></div>
        <Samples label="SSH 请求响应时间" data={latency} format={value => String(Math.round(value))} />
      </section>
      <section className="monitor-block monitor-mounts" aria-label="挂载路径" tabIndex={0}>
        {info.mounts.length ? <table className="monitor-table mount-table"><thead><tr><th>路径</th><th>可用 / 总量</th></tr></thead><tbody>
          {info.mounts.map((mount, index) => <tr key={`${mount.path}:${index}`}><td title={mount.path}>{mount.path}</td>
            <td title={`已使用 ${mount.percent}%`} style={{ background: `linear-gradient(to left, #2a3a33 ${mount.percent}%, transparent ${mount.percent}%)` }}>{formatKiB(mount.availableKiB)} / {formatKiB(mount.totalKiB)}</td></tr>)}
        </tbody></table> : <p className="monitor-note">暂无磁盘数据</p>}
      </section>
    </>}
  </section>
}

export function SystemView({ monitor }: { monitor: MonitorState }) {
  const { info, failed, refresh, updated, busy } = monitor
  const sys = info?.system
  const cpuNames = ['用户', 'Nice', '系统', '空闲', 'I/O 等待', '硬中断', '软中断', '虚拟化等待']
  const spec = [['操作系统', sys?.distribution], ['内核', sys?.kernel], ['内核版本', sys?.release],
    ['硬件架构', sys?.architecture], ['主机名', sys?.hostname], ['运行时间', info?.uptime], ['负载', info?.load]]
  const memory = ([['内存', info?.ram], ['交换', info?.swapSpace]] as const).map(([name, item]) =>
    [name, formatKiB(item?.totalKiB), formatKiB(item?.usedKiB), formatKiB(item?.availableKiB), formatCpu(item?.percent)])
  return <section className="diagnostic-view system-view" aria-label="系统信息">
    <header><h2>系统信息</h2><small>{updated ? `更新于 ${new Date(updated).toLocaleTimeString('zh-CN')}` : ''}</small>
      <button className="muted-button" disabled={busy} onClick={() => void refresh()}><RefreshCw size={14} />立即刷新</button>
    </header>
    {failed ? <p className="field-error" role="alert">系统信息采集失败，稍后自动重试。</p> : !info && <p className="muted">正在读取系统信息…</p>}
    {info && <>
      <section className="system-section"><h3>系统</h3><dl>{spec.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value || '—'}</dd></div>)}</dl></section>
      <section className="system-section"><h3>CPU</h3><DataTable columns={['型号', '逻辑核数', '频率', '缓存', 'BogoMIPS']}
        rows={[[sys?.cpuModel, sys?.cores, sys?.frequency, sys?.cache, sys?.bogomips].map(value => String(value ?? '—'))]} />
        <DataTable columns={cpuNames} rows={[cpuNames.map((_, index) => formatCpu(info.cpuBreakdown?.[index]))]} />
      </section>
      <section className="system-section"><h3>内存</h3><DataTable columns={['资源', '总量', '已用', '可用', '占用率']} rows={memory} /></section>
      <section className="system-section"><h3>网络接口</h3><DataTable columns={['接口', '已发送', '已接收', '发送速率', '接收速率']}
        rows={info.interfaces.map(item => [item.name, formatKiB(item.sentBytes / 1024), formatKiB(item.receivedBytes / 1024), formatRate(item.transmit), formatRate(item.receive)])} /></section>
      <section className="system-section"><h3>文件系统</h3><DataTable columns={['设备', '大小', '已用', '占用率', '可用', '挂载点']}
        rows={info.mounts.map(item => [item.device, formatKiB(item.totalKiB), formatKiB(item.usedKiB), formatCpu(item.percent), formatKiB(item.availableKiB), item.path])} /></section>
    </>}
  </section>
}

function DataTable({ columns, rows }: { columns: string[]; rows: string[][] }) {
  return <table><thead><tr>{columns.map(column => <th key={column} scope="col">{column}</th>)}</tr></thead>
    <tbody>{rows.length ? rows.map((row, index) => <tr key={index}>{row.map((value, col) => <td key={col}>{value}</td>)}</tr>) :
      <tr><td colSpan={columns.length}>暂无数据</td></tr>}</tbody></table>
}

function formatKiB(value?: number) {
  if (value === undefined) return '—'
  if (value < 1) return `${Math.round(value * 1024)} B`
  const units = ['KiB', 'MiB', 'GiB', 'TiB']
  const unit = Math.min(units.length - 1, Math.floor(Math.log(value) / Math.log(1024)))
  return `${Number((value / 1024 ** unit).toFixed(unit ? 1 : 0))} ${units[unit]}`
}

const formatCpu = (value?: number) => value === undefined ? '—' : `${value}%`

const speedUnits = ['B', 'K', 'M', 'G', 'T', 'P']
function formatRate(bytes: number) {
  let unit = Math.min(speedUnits.length - 1, Math.floor(Math.log2(Math.max(1, bytes)) / 10))
  let value = Math.round(bytes / 1024 ** unit)
  if (value >= 1024 && unit < speedUnits.length - 1) { unit++; value = 1 }
  return `${value}${speedUnits[unit]}`
}

function Metric({ label, value, detail }: { label: string; value?: number; detail?: string }) {
  return <div><dt>{label}</dt><dd className="monitor-meter">
    {value !== undefined && <progress value={value} max={100} aria-label={label} />}
    <span>{formatCpu(value)}<small>{detail}</small></span>
  </dd></div>
}

function Samples({ label, data, format }: { label: string; data: Sample[]; format(value: number): string }) {
  const max = Math.max(0, ...data.flatMap(([a, b]) => [a, b ?? 0]))
  return <div className="monitor-chart" role="img" aria-label={label}>
    <div className="monitor-axis" aria-hidden="true">{[1, .67, .33].map(scale => <span key={scale}>{format(max * scale)}</span>)}</div>
    <div className="monitor-bars">{data.map(([first, second], index) => <span key={index}>
      <i style={{ height: `${first / (max || 1) * 100}%` }} />
      {second !== undefined && <i style={{ height: `${second / (max || 1) * 100}%` }} />}
    </span>)}</div>
  </div>
}

type SortField = 'pid' | 'user' | 'memoryKiB' | 'cpu' | 'name' | 'executable'
const processColumns: [SortField, string][] = [
  ['pid', 'PID'], ['user', '用户'], ['memoryKiB', '内存'], ['cpu', 'CPU'], ['name', '名称 / 命令行'], ['executable', '可执行文件'],
]

const processId = (process: HostProcess) => `${process.pid}:${process.started ?? ''}`

export function DiagnosticView({ id, kind, address, viaRelay, disconnected, processOrder }: {
  id: string; kind: Exclude<DiagnosticPane, 'system'>; address?: string; viaRelay?: boolean; disconnected?: boolean; processOrder?: ProcessOrder
}) {
  const [report, setReport] = useState<DiagnosticSection[]>()
  const [processes, setProcesses] = useState<HostProcess[]>()
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [details, setDetails] = useState<HostProcess[]>([])
  const [selectedDetail, setSelectedDetail] = useState('')
  const [sort, setSort] = useState<{ field: SortField; descending: boolean }>({ field: processOrder ?? 'cpu', descending: true })
  const detail = details.find(item => processId(item) === selectedDetail)
  const route = kind === 'routes'
  const openDetail = (process: HostProcess) => {
    const key = processId(process)
    setDetails(previous => previous.some(item => processId(item) === key) ? previous : [...previous, process])
    setSelectedDetail(key)
  }
  const closeDetail = (key: string) => {
    const index = details.findIndex(item => processId(item) === key)
    setDetails(previous => previous.filter(item => processId(item) !== key))
    const next = details[index + 1] ?? details[index - 1]
    if (selectedDetail === key) setSelectedDetail(next ? processId(next) : '')
  }
  async function processOptions(process: HostProcess) {
    try {
      const action = await api().processMenu(!!process.command, !!process.executable)
      if (action === 'details') openDetail(process)
      else if (action) await api().copyProcessText(String(process[action] ?? ''))
    } catch (error) { setError(cleanError(error)) }
  }
  const reload = async () => {
    setBusy(true)
    setError('')
    try {
      if (kind === 'processes') setProcesses(await api().processes(id))
      else setReport(await api().diagnostic(id, route ? 'trace' : kind))
    } catch (error) { setError(cleanError(error)) }
    finally { setBusy(false) }
  }
  useEffect(() => { if (!disconnected) void reload() }, [id, kind, disconnected])
  useEffect(() => { if (processOrder) setSort({ field: processOrder, descending: true }) }, [processOrder])
  const filtered = processes?.filter(process => [process.pid, process.user, process.name, process.command, process.executable]
    .some(value => String(value ?? '').toLowerCase().includes(query.trim().toLowerCase())))
    .sort((a, b) => {
      const left = a[sort.field]
      const right = b[sort.field]
      if (left === undefined) return right === undefined ? a.pid - b.pid : 1
      if (right === undefined) return -1
      const order = typeof left === 'number' && typeof right === 'number' ? left - right : String(left).localeCompare(String(right))
      return order * (sort.descending ? -1 : 1) || a.pid - b.pid
    })
  return <section className={'diagnostic-view' + (kind === 'processes' ? ' process-view' : '')} aria-label={diagnosticTitles[kind]}>
    <header><h2>{route ? '本机路由追踪' : diagnosticTitles[kind]}</h2>
      {kind === 'processes' && <label className="diagnostic-search"><Search size={14} /><input aria-label="筛选进程" placeholder="PID、名称或命令" value={query} onChange={event => setQuery(event.target.value)} /></label>}
      <button className="muted-button" disabled={busy || disconnected} onClick={() => void reload()}><RefreshCw size={14} />{route ? '重新追踪' : '刷新'}</button>
    </header>
    {route && <p className="diagnostic-target">本机 → <strong className="mono">{address}</strong>{viaRelay && <small>此处显示直达目标的探测结果，代理或跳板内的路径由其网络决定。</small>}</p>}
    {error && <p className="field-error" role="alert">{error}</p>}
    {disconnected && <p className="muted" role="status">此 SSH 会话已断开。</p>}
    {!disconnected && busy && !report && !processes && <p className="muted" role="status">{route ? '正在探测路由跳点…' : '正在读取远程主机…'}</p>}
    {filtered && <div className="diagnostic-section process-grid">
      <table><thead><tr>{processColumns.map(([field, label]) => <th key={field} scope="col"
        aria-sort={sort.field === field ? sort.descending ? 'descending' : 'ascending' : 'none'}>
        <button onClick={() => setSort({ field, descending: field === sort.field ? !sort.descending : field === 'cpu' || field === 'memoryKiB' })}>
          {label}{sort.field === field && <span aria-hidden="true">{sort.descending ? ' ↓' : ' ↑'}</span>}</button></th>)}</tr></thead>
      <tbody>{filtered.map(process => <tr key={processId(process)} tabIndex={0} aria-selected={selectedDetail === processId(process)} onClick={() => openDetail(process)}
        onContextMenu={event => { event.preventDefault(); void processOptions(process) }} onKeyDown={event => {
          if (event.key === 'Enter') openDetail(process)
          if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) { event.preventDefault(); void processOptions(process) }
        }}>
        <td>{process.pid}</td><td>{process.user}</td><td>{formatKiB(process.memoryKiB)}</td><td>{formatCpu(process.cpu)}</td>
        <td title={process.command ?? process.name}><strong>{process.name}</strong>{process.command && process.command !== process.name && <span className="process-args">{process.command}</span>}</td>
        <td title={process.executable}>{process.executable ?? '—'}</td>
      </tr>)}</tbody></table>
      {filtered.length === 0 && <p className="monitor-note">没有匹配的进程。</p>}
    </div>}
    {report?.map(section => <div className={route ? 'diagnostic-section trace-grid' : 'diagnostic-section'} key={section.title}>
      {!route && <h3>{section.title}</h3>}
      {section.columns ? <table><thead><tr>{section.columns.map(column => <th scope="col" key={column}>{column}</th>)}</tr></thead>
        <tbody>{section.rows?.map((row, i) => <tr key={i}>{row.map((cell, j) => <td key={j}>{cell}</td>)}</tr>)}</tbody>
      </table> : <pre className="mono">{section.text}</pre>}
    </div>)}
    {detail && <div className="process-details">
      <div className="process-detail-tabs" role="tablist" aria-label="进程详情">
        {details.map(process => <div className="process-detail-tab" key={processId(process)}>
          <button type="button" role="tab" aria-selected={selectedDetail === processId(process)} onClick={() => setSelectedDetail(processId(process))}>
            {process.pid} · {process.name}</button>
          <button type="button" className="icon-button" title={`关闭进程 ${process.pid} 的详情`} onClick={() => closeDetail(processId(process))}><X size={13} /></button>
        </div>)}
      </div>
      <ProcessDetail key={selectedDetail} id={id} process={detail} disconnected={disconnected} />
    </div>}
  </section>
}

function ProcessDetail({ id, process, disconnected }: { id: string; process: HostProcess; disconnected?: boolean }) {
  const [details, setDetails] = useState<ProcessDetails>()
  const [error, setError] = useState('')
  const [showEnv, setShowEnv] = useState(false)
  useEffect(() => {
    if (disconnected) return
    let active = true
    setError('')
    void api().processDetails(id, process.pid, process.started).then(result => {
      if (active) setDetails(result)
    }, failure => { if (active) setError(cleanError(failure)) })
    return () => { active = false }
  }, [id, process, disconnected])

  return <div className="process-detail-body" role="tabpanel" aria-label={`进程 ${process.pid} 的详情`}>
    <div>
      <dl>{[['PID', process.pid], ['名称', process.name], ['用户', process.user], ['CPU', formatCpu(process.cpu)],
        ['内存', formatKiB(process.memoryKiB)], ['位置', details?.executable || process.executable],
        ['工作目录', details?.cwd], ['命令行', process.command]].map(([label, value]) =>
        <div key={label}><dt>{label}</dt><dd className="mono">{value || '—'}</dd></div>)}</dl>
      {error && <p className="field-error" role="alert">{error}</p>}
      {!details && !error && !disconnected && <p className="muted" role="status">正在读取进程详情…</p>}
    </div>
    <div className="process-environment">
      <header><strong>环境变量</strong>
        {!!details?.environment?.length && <button type="button" className="text-button" aria-pressed={showEnv} onClick={() => setShowEnv(value => !value)}>{showEnv ? '隐藏值' : '显示值'}</button>}</header>
      {details?.environment?.length ? <DataTable columns={['变量', '值']} rows={details.environment.map(({ name, value }) => [name, showEnv ? value : '••••••'])} /> :
        <p className="muted">{details?.environment ? '此进程没有环境变量。' : '暂无可读取的环境变量。'}</p>}
      {details?.truncated && <p className="muted">仅显示部分环境变量。</p>}
    </div>
  </div>
}

import { t as uiText,useLocale as useUiLanguage } from './ui-preferences';
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowDown, ArrowUp, Copy, Search, X } from 'lucide-react'
import type { DiagnosticSection, HostProcess, HostStats, ProcessDetails } from '../shared/api'
import { cleanError } from './terminal'
import { RouteTraceResults } from './route-trace'
import { NetworkTable } from './network-table'
import { DiagnosticDivider } from './diagnostic-divider'
import { ResizableTable } from './column-widths'
import { ConnectionStatus } from './connection-status'

export const diagnosticTitles = { system: '系统信息', network: '网络', processes: '进程', routes: '路由' }
export type DiagnosticPane = keyof typeof diagnosticTitles
const api = () => window.workbench
type Sample = [number, number?]
type ProcessOrder = 'cpu' | 'memoryKiB'

function useHostStats(id: string) {
  const [state, setState] = useState<{ id: string; info?: HostStats; failed: boolean }>()
  const running = useRef<{ id: string } | undefined>(undefined)
  const refresh = useCallback(async () => {
    if (running.current?.id === id) return
    const request = { id }
    running.current = request
    try {
      const info = await api().stats(id)
      if (running.current === request) setState({ id, info, failed: false })
    } catch {
      if (running.current === request) setState(previous => ({ ...(previous?.id === id ? previous : { id }), failed: true }))
    } finally {
      if (running.current === request) running.current = undefined
    }
  }, [id])
  useEffect(() => {
    void refresh()
    const interval = setInterval(refresh, 1000)
    return () => {
      clearInterval(interval)
      if (running.current?.id === id) running.current = undefined
    }
  }, [id, refresh])
  return { info: state?.id === id ? state.info : undefined, failed: state?.id === id && state.failed }
}

type MonitorState = ReturnType<typeof useHostStats>

export function HostMonitor({ id, address, selected, visible, systemTarget, onOpen, onProblem }: {
  id: string; address: string; selected?: DiagnosticPane; visible: boolean; systemTarget?: HTMLElement | null;
  onOpen(value: DiagnosticPane, order?: ProcessOrder): void; onProblem(error: unknown): void
}) {
  useUiLanguage();
  const monitor = useHostStats(id)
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
  const usedAndTotal = (usage?: HostStats['ram']) => usage ? `${formatMonitorSize(usage.usedKiB)}/${formatMonitorSize(usage.totalKiB)}` : undefined

  return <><section className="host-monitor" aria-label={uiText("主机监控")} hidden={!visible}>
    <div className="monitor-endpoint">
      <span>IP</span>
      <span className="mono host-address" title={address}>{address}</span>
      <button className="text-button monitor-copy" title={uiText("复制 SSH 地址")} onClick={() => api().copySshAddress(id).catch(onProblem)}><Copy size={12} />{uiText("复制")}</button>
    </div>
    <button className="monitor-system" aria-pressed={selected === 'system'} onClick={() => onOpen('system')}>{uiText("系统信息")}</button>
    {failed ? <p className="monitor-note" role="status">{uiText("主机指标暂不可用。")}</p> : !info && <p className="monitor-note" role="status">{uiText("正在采集主机指标…")}</p>}
    {info && <>
      <div className="monitor-overview"><span>{uiText("运行")}<strong>{info.uptime || '—'}</strong></span><span>{uiText("负载")}<strong className="mono">{info.load || '—'}</strong></span></div>
      <dl className="monitor-metrics">
        <Metric label="CPU" value={info.cpu} />
        <Metric label={uiText("内存")} value={info.memoryPercent} detail={usedAndTotal(info.ram)} />
        <Metric label={uiText("交换")} value={info.swapPercent} detail={usedAndTotal(info.swapSpace)} />
      </dl>
      <section className="monitor-block process-summary">
        <button className="monitor-hit" aria-label={uiText("打开进程")} aria-pressed={selected === 'processes'} onClick={() => onOpen('processes', processOrder)} />
        <table className="monitor-table"><thead><tr>
          {([['memoryKiB', '内存'], ['cpu', 'CPU']] as const).map(([field, label]) => <th key={field} scope="col" aria-sort={processOrder === field ? 'descending' : 'none'}>
            <button type="button" aria-pressed={processOrder === field} onClick={() => setProcessOrder(field)}>{uiText(label)}</button></th>)}
          <th scope="col">{uiText("命令")}</th></tr></thead><tbody>
          {rankedProcesses?.slice(0, 4).map(process => <tr key={process.pid}>
            <ProcessUsageCells process={process} /><td title={process.name}>{process.name}</td>
          </tr>)}
          {!rankedProcesses?.length && <tr><td colSpan={3}>{uiText("暂无进程数据")}</td></tr>}
        </tbody></table>
      </section>
      <section className="monitor-block monitor-graph">
        <button className="monitor-hit" aria-label={uiText("打开网络")} aria-pressed={selected === 'network'} onClick={() => onOpen('network')} />
        <div className="monitor-graph-head">
          {activeNic ? <div className="rate-values mono" title={uiText("每秒字节数")}><span><ArrowUp size={12} />{formatRate(activeNic.transmit)}</span><span><ArrowDown size={12} />{formatRate(activeNic.receive)}</span></div> : <span>{uiText("暂无网卡数据")}</span>}
          {activeNic && <select aria-label={uiText("监控网卡")} value={activeNic.name} onChange={event => setNic(event.target.value)}>
            {info.interfaces.map(item => <option key={item.name}>{item.name}</option>)}
          </select>}
        </div>
        <Samples label={uiText("网卡发送和接收速率，每秒字节数")} data={activeNic ? network[activeNic.name] ?? [] : []} format={formatRateAxis} />
      </section>
      <section className="monitor-block monitor-graph">
        <button className="monitor-hit" aria-label={uiText("打开路由")} aria-pressed={selected === 'routes'} onClick={() => onOpen('routes')} />
        <div className="monitor-graph-head response-head" title={uiText("当前 SSH 请求响应时间，包含代理或跳板链路及远端处理耗时。")}><span className="mono">{info.responseMs === undefined ? '—' : `${info.responseMs}ms`}</span><span>{uiText("SSH 响应")}</span></div>
        <Samples label={uiText("SSH 请求响应时间")} data={latency} format={value => String(Math.round(value))} />
      </section>
      <section className="monitor-block monitor-mounts" aria-label={uiText("挂载路径")} tabIndex={0}>
        {info.mounts.length ? <table className="monitor-table mount-table"><thead><tr><th>{uiText("路径")}</th><th>{uiText("可用 / 总量")}</th></tr></thead><tbody>
          {info.mounts.map((mount, index) => <tr key={`${mount.path}:${index}`}><td title={mount.path}>{mount.path}</td>
            <td title={uiText("已使用 {0}%",[mount.percent])} style={{ background: `linear-gradient(to left, var(--monitor-disk-fill, #2a3a33) ${mount.percent}%, transparent ${mount.percent}%)` }}>{formatMonitorSize(mount.availableKiB)}/{formatMonitorSize(mount.totalKiB)}</td></tr>)}
        </tbody></table> : <p className="monitor-note">{uiText("暂无磁盘数据")}</p>}
      </section>
    </>}
  </section>{systemTarget && createPortal(<SystemView monitor={monitor} />, systemTarget)}</>
}

function SystemView({ monitor }: { monitor: MonitorState }) {
  useUiLanguage();
  const { info, failed } = monitor
  const sys = info?.system
  const cpuColumns = [['用户', 0], ['系统', 2], ['Nice', 1], ['空闲', 3], ['I/O 等待', 4],
    ['硬中断', 5], ['软中断', 6], ['虚拟化等待', 7]] as const
  const spec = [['操作系统', sys?.distribution], ['内核', sys?.kernel], ['内核版本', sys?.release],
    ['硬件架构', sys?.architecture], ['主机名称', sys?.hostname], ['运行时间', info?.uptime], ['负载', info?.load]]
  const memory = ([['内存', info?.ram], ['交换', info?.swapSpace]] as const).map(([name, item]) =>
    [name, formatKiB(item?.totalKiB), formatKiB(item?.usedKiB), formatCpu(item?.percent), formatKiB(item?.availableKiB)])
  return <section className="diagnostic-view system-view" aria-label={uiText("系统信息")}>
    {failed ? <p className="field-error" role="alert">{uiText("系统信息采集失败，稍后自动重试。")}</p> : !info && <p className="muted">{uiText("正在读取系统信息…")}</p>}
    {info && <>
      <dl className="system-summary">{spec.map(([label, value]) => <div key={uiText(label)}><dt>{uiText(label)}</dt><dd>{value || '—'}</dd></div>)}</dl>
      <section className="system-section"><h3>CPU</h3><DataTable columns={['名称', '核心数', '频率', '缓存', 'BogoMIPS']}
        rows={[[sys?.cpuModel, sys?.cores, sys?.frequency, sys?.cache, sys?.bogomips].map(value => String(value ?? '—'))]} />
        <DataTable columns={cpuColumns.map(([label]) => label)} rows={[cpuColumns.map(([, index]) => formatCpu(info.cpuBreakdown?.[index]))]} />
      </section>
      <section className="system-section"><h3>{uiText("内存与交换")}</h3><DataTable columns={['资源', '总量', '已用', '占用率', '可用']} rows={memory} /></section>
      <section className="system-section"><h3>{uiText("网络接口")}</h3><DataTable columns={['名称', '已发送', '已接收', '发送速率', '接收速率']}
        rows={info.interfaces.map(item => [item.name, formatKiB(item.sentBytes / 1024), formatKiB(item.receivedBytes / 1024), formatRate(item.transmit), formatRate(item.receive)])} /></section>
      <section className="system-section"><h3>{uiText("文件系统")}</h3><DataTable columns={['设备', '大小', '已用', '占用率', '可用', '挂载点']}
        rows={info.mounts.map(item => [item.device, formatKiB(item.totalKiB), formatKiB(item.usedKiB), formatCpu(item.percent), formatKiB(item.availableKiB), item.path])} /></section>
    </>}
  </section>
}

function DataTable({ columns, rows }: { columns: string[]; rows: string[][] }) {
  useUiLanguage();
  return <table><thead><tr>{columns.map(column => <th key={column} scope="col">{column}</th>)}</tr></thead>
    <tbody>{rows.length ? rows.map((row, index) => <tr key={index}>{row.map((value, col) => <td key={col}>{value}</td>)}</tr>) : <tr><td colSpan={columns.length}>{uiText("暂无数据")}</td></tr>}</tbody></table>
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
function formatCompactSize(bytes: number, decimalsBelow = 0) {
  let unit = Math.min(speedUnits.length - 1, Math.floor(Math.log2(Math.max(1, bytes)) / 10))
  const scaled = bytes / 1024 ** unit
  let value = unit > 0 && scaled < decimalsBelow ? Number(scaled.toFixed(1)) : Math.round(scaled)
  if (value >= 1024 && unit < speedUnits.length - 1) { unit++; value = 1 }
  return `${value}${speedUnits[unit]}`
}

const formatRate = (bytes: number) => formatCompactSize(bytes)
const formatRateAxis = (bytes: number) => formatCompactSize(bytes, 100)
const formatMonitorSize = (kib?: number, decimalsBelow = 100) => kib === undefined ? '—' : kib === 0 ? '0' : formatCompactSize(kib * 1024, decimalsBelow)

function ProcessMeter({ kind, percent, label }: { kind: 'memory' | 'cpu'; percent?: number; label: string }) {
  useUiLanguage();
  const title = percent === undefined ? label : kind === 'memory'
    ? `${label} · 占主机总内存 ${Number(percent.toFixed(2))}%` : label
  return <td className={`process-meter process-meter-${kind}`} title={uiText(title)}>
    <span className="process-meter-value">
      {percent !== undefined && percent > 0 && <span className="process-meter-fill" aria-hidden="true"
        style={{ width: `max(1px, ${Math.min(percent, 100)}%)` }} />}
      <span>{uiText(label)}</span>
    </span>
  </td>
}

function ProcessUsageCells({ process }: { process: HostProcess }) {
  useUiLanguage();
  return <>
    <ProcessMeter kind="memory" percent={process.memoryPercent} label={formatMonitorSize(process.memoryKiB, Infinity)} />
    <ProcessMeter kind="cpu" percent={process.cpu} label={String(process.cpu ?? '—')} />
  </>
}

function Metric({ label, value, detail }: { label: string; value?: number; detail?: string }) {
  useUiLanguage();
  return <div><dt>{uiText(label)}</dt><dd className="monitor-meter">
    {value !== undefined && <progress value={value} max={100} aria-label={uiText(label)} />}
    <span>{formatCpu(value)}<small>{detail}</small></span>
  </dd></div>
}

function Samples({ label, data, format }: { label: string; data: Sample[]; format(value: number): string }) {
  useUiLanguage();
  const max = Math.max(0, ...data.flatMap(([a, b]) => [a, b ?? 0]))
  return <div className="monitor-chart" role="img" aria-label={uiText(label)}>
    <div className="monitor-axis" aria-hidden="true">{[1, .67, .33].map(scale => <span key={scale}>{format(max * scale)}</span>)}</div>
    <div className="monitor-bars">{data.map(([first, second], index) => <span key={index}>
      <i style={{ height: `${first / (max || 1) * 100}%` }} />
      {second !== undefined && <i style={{ height: `${second / (max || 1) * 100}%` }} />}
    </span>)}</div>
  </div>
}

type SortField = 'pid' | 'user' | 'memoryKiB' | 'cpu' | 'name' | 'executable'
const processColumns: [SortField, string][] = [
  ['pid', 'PID'], ['user', '用户'], ['memoryKiB', '内存'], ['cpu', 'CPU'], ['name', '名称 / 命令行'], ['executable', '位置'],
]

const processId = (process: HostProcess) => `${process.pid}:${process.started ?? ''}`

export function DiagnosticView({ id, kind, address, disconnected, processOrder, active, onTrace }: {
  id: string; kind: Exclude<DiagnosticPane, 'system'>; address?: string; disconnected?: boolean; processOrder?: ProcessOrder;
  active: boolean; onTrace(host: string): void
}) {
  useUiLanguage();
  const [report, setReport] = useState<DiagnosticSection[]>()
  const [processes, setProcesses] = useState<HostProcess[]>()
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [details, setDetails] = useState<HostProcess[]>([])
  const [selectedDetail, setSelectedDetail] = useState('')
  const [selectedRow, setSelectedRow] = useState('')
  const [detailHeight, setDetailHeight] = useState(34)
  const [environmentWidth, setEnvironmentWidth] = useState(35)
  const pending = useRef<{ mode: string } | undefined>(undefined)
  const [sort, setSort] = useState<{ field: SortField; descending: boolean }>({ field: processOrder ?? 'cpu', descending: true })
  const detail = details.find(item => processId(item) === selectedDetail)
  const route = kind === 'routes'
  const [routeMode, setRouteMode] = useState<'trace' | 'routes'>('trace')
  const tracing = route && routeMode === 'trace'
  const openDetail = (process: HostProcess) => {
    const key = processId(process)
    setDetails(previous => previous.some(item => processId(item) === key) ? previous : [...previous, process])
    setSelectedDetail(key)
    setSelectedRow(key)
  }
  const closeDetail = (key: string) => {
    const index = details.findIndex(item => processId(item) === key)
    setDetails(previous => previous.filter(item => processId(item) !== key))
    const next = details[index + 1] ?? details[index - 1]
    if (selectedDetail === key) setSelectedDetail(next ? processId(next) : '')
  }
  async function processOptions(process: HostProcess) {
    setSelectedRow(processId(process))
    try {
      const action = await api().processMenu(!!process.command, !!process.executable)
      if (action === 'details') openDetail(process)
      else if (action) await api().copyProcessText(String(process[action] ?? ''))
    } catch (error) { setError(cleanError(error)) }
  }
  const reload = useCallback(async () => {
    const request = { mode: route ? routeMode : kind }
    if (pending.current?.mode === request.mode || disconnected) return
    pending.current = request
    try {
      if (kind === 'processes') {
        const next = await api().processes(id)
        if (pending.current === request) setProcesses(next)
      } else {
        const next = await api().diagnostic(id, route ? routeMode : kind)
        if (pending.current === request) setReport(next)
      }
      if (pending.current === request) setError('')
    } catch (error) {
      if (pending.current === request) setError(cleanError(error))
    } finally {
      if (pending.current === request) { pending.current = undefined; setBusy(false) }
    }
  }, [id, kind, route, routeMode, disconnected])
  useEffect(() => {
    if (disconnected || !active) return
    void reload()
    if (route && routeMode === 'trace') return
    const interval = setInterval(() => void reload(), 1000)
    return () => clearInterval(interval)
  }, [active, disconnected, route, routeMode, reload])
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
  const status = disconnected ? '此 SSH 会话已断开。' : busy && !report && !processes ?
    route && routeMode === 'trace' ? '正在探测路由跳点…' : '正在读取远程主机…' : ''
  return <section className={`diagnostic-view ${kind === 'processes' ? 'process-view' : `${kind}-view`}${tracing ? ' trace-view' : ''}`} aria-label={diagnosticTitles[kind]}>
    {kind === 'processes' && <div className="diagnostic-tools process-tools">
      <label className="diagnostic-search"><Search size={14} /><input aria-label={uiText("筛选进程")} placeholder={uiText("PID、名称或命令")} value={query} onChange={event => setQuery(event.target.value)} /></label>
    </div>}
    {route && <ConnectionStatus id={id} active={active} disconnected={disconnected} />}
    {route && <div className="diagnostic-tools route-tools">
      <select aria-label={uiText("路由视图")} value={routeMode} disabled={disconnected} onChange={event => {
        pending.current = undefined
        setReport(undefined); setError(''); setBusy(true); setRouteMode(event.target.value === 'routes' ? 'routes' : 'trace')
      }}><option value="trace">{uiText("本机路由追踪（直连探测）")}</option><option value="routes">{uiText("远端路由表")}</option></select>
      {routeMode === 'trace' && <div className="direct-trace-notice"><p className="diagnostic-target"><strong>{uiText("直连探测")}</strong><span>{uiText("本机 →")}<span className="mono">{address}</span></span></p>
        <p>{uiText("遵循本机系统路由，不使用 SSH 配置中的代理或跳板；此结果不能判断代理是否生效。")}</p></div>}
    </div>}
    {error && <p className="diagnostic-message field-error" role="alert">{uiText(error)}</p>}
    {status && <p className="diagnostic-message muted" role="status">{status}</p>}
    {filtered && <div className="diagnostic-section process-grid">
      <ResizableTable columnKey="processes" label={uiText("进程列表")} labels={processColumns.map(([, label]) => label)} defaults={[90, 70, 70, 80]}
        sorts={processColumns.map(([field]) => sort.field === field ? sort.descending ? 'descending' : 'ascending' : 'none')}
        headers={processColumns.map(([field, label]) => <button key={field} onClick={() => setSort({ field, descending: field === sort.field ? !sort.descending : field === 'cpu' || field === 'memoryKiB' })}>
          {uiText(label)}{sort.field === field && <span aria-hidden="true">{sort.descending ? ' ↓' : ' ↑'}</span>}</button>)}>
      <tbody>{filtered.map(process => <tr key={processId(process)} tabIndex={0} aria-selected={selectedRow === processId(process)} onClick={() => openDetail(process)}
        onContextMenu={event => { event.preventDefault(); void processOptions(process) }} onKeyDown={event => {
          if (event.key === 'Enter') openDetail(process)
          if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) { event.preventDefault(); void processOptions(process) }
        }}>
        <td>{process.pid}</td><td>{process.user}</td><ProcessUsageCells process={process} />
        <td title={process.command ?? process.name}><strong>{process.name}</strong>{process.command && process.command !== process.name && <span className="process-args">{process.command}</span>}</td>
        <td title={process.executable}>{process.executable ?? '—'}</td>
      </tr>)}</tbody></ResizableTable>
      {filtered.length === 0 && <p className="monitor-note">{uiText("没有匹配的进程。")}</p>}
    </div>}
    {tracing ? <RouteTraceResults key={address} host={address} report={report} /> : report?.map(section => section.kind === 'endpoints' ?
      <NetworkTable key={id + ':' + section.title} section={section} disconnected={disconnected} stale={!!error}
        onTrace={onTrace} onProblem={error => setError(cleanError(error))} /> :
      <div className="diagnostic-section trace-grid" key={uiText(section.title)}>
      {route && routeMode === 'routes' && <h3>{uiText(section.title)}</h3>}
      {section.columns ? <ResizableTable columnKey={'routes:' + section.columns.join(',')} className="route-record-table" label={uiText(section.title)} labels={section.columns} defaults={['21%', '19%', '12%', '10%', '10%']}>
        <tbody>{section.rows?.map((row, i) => <tr key={i}>{row.map((cell, j) => <td key={j}>{cell}</td>)}</tr>)}
          {!section.rows?.length && <tr><td colSpan={section.columns.length}>{section.text ?? '暂无路由记录。'}</td></tr>}</tbody>
      </ResizableTable> : <p className="diagnostic-message muted">{section.text}</p>}
    </div>)}
    {detail && <>
      <DiagnosticDivider direction="horizontal" label={uiText("调整进程详情高度")} value={detailHeight} onChange={setDetailHeight} />
      <div className="process-details" style={{ flexBasis: `${detailHeight}%` }}>
        <div className="process-detail-tabs" role="tablist" aria-label={uiText("进程详情")}>
          {details.map(process => <div className="process-detail-tab" key={processId(process)}>
            <button type="button" role="tab" aria-selected={selectedDetail === processId(process)} onClick={() => { setSelectedDetail(processId(process)); setSelectedRow(processId(process)) }}>
              {process.pid} · {process.name}</button>
            <button type="button" className="icon-button" title={uiText("关闭进程 {0} 的详情",[process.pid])} onClick={() => closeDetail(processId(process))}><X size={13} /></button>
          </div>)}
        </div>
        {details.map(process => <ProcessDetail key={processId(process)} id={id} process={process} disconnected={disconnected}
          selected={processId(process) === selectedDetail} active={active && processId(process) === selectedDetail}
          environmentWidth={environmentWidth} resizeEnvironment={setEnvironmentWidth} />)}
      </div>
    </>}
  </section>
}

function ProcessDetail({ id, process, disconnected, selected, active, environmentWidth, resizeEnvironment }: {
  id: string; process: HostProcess; disconnected?: boolean; selected: boolean; active: boolean;
  environmentWidth: number; resizeEnvironment(width: number): void
}) {
  useUiLanguage();
  const [details, setDetails] = useState<ProcessDetails>()
  const [error, setError] = useState('')
  const [showEnv, setShowEnv] = useState(false)
  const mounted = useRef(false)
  const reading = useRef(false)
  const lastRead = useRef(-Infinity)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const refresh = useCallback(async () => {
    if (reading.current || performance.now() - lastRead.current < 950) return
    reading.current = true
    lastRead.current = performance.now()
    try {
      const next = await api().processDetails(id, process.pid, process.started)
      if (mounted.current) { setDetails(next); setError('') }
    } catch (failure) {
      if (mounted.current) { setDetails(undefined); setError(cleanError(failure)) }
    } finally { reading.current = false }
  }, [id, process.pid, process.started])
  useEffect(() => {
    if (!active || disconnected) return
    void refresh()
    const timer = setInterval(() => void refresh(), 1000)
    return () => clearInterval(timer)
  }, [active, disconnected, refresh])

  return <div className="process-detail-body" style={{ gridTemplateColumns: `minmax(0, 1fr) 6px minmax(140px, ${environmentWidth}%)` }}
    hidden={!selected} role="tabpanel" aria-label={uiText("进程 {0} 的详情",[process.pid])}>
    <div>
      <dl>{[['PID', process.pid], ['名称', process.name], ['位置', details?.executable || process.executable],
        ['工作目录', details?.cwd], ['命令行', process.command]].map(([label, value]) =>
        <div key={uiText(label)}><dt>{uiText(label)}</dt><dd className="mono">{value || '—'}</dd></div>)}</dl>
      {error && <p className="field-error" role="alert">{uiText(error)}</p>}
    </div>
    <DiagnosticDivider direction="vertical" label={uiText("调整环境变量宽度")} value={environmentWidth} onChange={resizeEnvironment} />
    <div className="process-environment">
      <header><strong>{uiText("环境变量")}</strong>
        {!!details?.environment?.length && <button type="button" className="text-button" aria-pressed={showEnv} onClick={() => setShowEnv(value => !value)}>{showEnv ? uiText("隐藏值") : uiText("显示值")}</button>}</header>
      {details?.environment?.length ? <DataTable columns={['变量', '值']} rows={details.environment.map(({ name, value }) => [name, showEnv ? value : '••••••'])} /> : <p className="muted" role="status">{!details && !error && !disconnected ? uiText("正在读取环境变量…") : details?.environment ? uiText("此进程没有环境变量。") : uiText("暂无可读取的环境变量。")}</p>}
      {details?.truncated && <p className="muted">{uiText("仅显示部分环境变量。")}</p>}
    </div>
  </div>
}

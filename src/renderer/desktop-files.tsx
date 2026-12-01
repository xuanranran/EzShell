import { t as uiText,useLocale as useUiLanguage } from './ui-preferences';
import { useEffect, useRef, useState } from 'react'
import { ArrowDownToLine, ArrowUp, ChevronDown, Ellipsis, Folder, FolderOpen, HardDrive, RefreshCw } from 'lucide-react'
import type { DiagnosticSection, LocalDirectory, LocalPlace, Transfer } from '../shared/api'
import { Modal } from './app'
import { cleanError } from './terminal'
import { fileTypeName, SystemFileIcon, useFileTypeLabels } from './system-file-icon'
import { RouteTraceResults } from './route-trace'

const api = () => window.workbench
const recentKey = 'local-file-location'
const sizeLabel = (bytes: number) => bytes < 1024 ? `${bytes} B` : bytes < 1048576
  ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / 1048576).toFixed(1)} MiB`

export function LocalFiles({ mode, initial, onClose, onChoose }: {
  mode: 'browse' | 'upload' | 'folder'; initial?: string; onClose(): void; onChoose?(paths: string[]): Promise<void>
}) {
  useUiLanguage();
  const [places, setPlaces] = useState<LocalPlace[]>([])
  const [folder, setFolder] = useState<LocalDirectory>()
  const [typed, setTyped] = useState('')
  const [selected, setSelected] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<{ field: 'name' | 'size' | 'kind' | 'modified'; descending: boolean }>({ field: 'name', descending: false })
  const labels = useFileTypeLabels(folder?.entries)
  const request = useRef(0)

  async function open(target: string) {
    const ticket = ++request.current
    setBusy(true)
    setError('')
    try {
      const result = await api().localDirectory(target)
      if (request.current !== ticket) return
      setFolder(result); setTyped(result.path); setSelected([])
      if (mode !== 'folder') localStorage.setItem(recentKey, result.path)
    } catch (error) {
      if (request.current === ticket) setError(cleanError(error))
    } finally { if (request.current === ticket) setBusy(false) }
  }
  useEffect(() => {
    let active = true
    void api().localPlaces().then(list => {
      if (!active) return
      setPlaces(list)
      const place = initial || (mode !== 'folder' ? localStorage.getItem(recentKey) : '') || list[0]?.path
      if (place) void open(place)
    }).catch(error => { if (active) setError(cleanError(error)) })
    return () => { active = false; request.current++ }
  }, [])

  async function choose() {
    if (!folder || !onChoose || sending) return
    const chosen = mode === 'folder' ? [selected[0] ?? folder.path] : selected
    if (!chosen.length) return
    setSending(true); setError('')
    try { await onChoose(chosen); onClose() }
    catch (error) { setError(cleanError(error)) }
    finally { setSending(false) }
  }
  const title = { browse: '本地文件管理器', upload: '选择上传文件', folder: '选择下载文件夹' }[mode]
  const matches = folder?.entries.filter(entry => (mode !== 'folder' || entry.kind === 'directory') &&
    entry.name.toLowerCase().includes(query.trim().toLowerCase()))?.sort((left, right) => {
    const directoriesFirst = Number(right.kind === 'directory') - Number(left.kind === 'directory')
    if (directoriesFirst) return directoriesFirst
    const value = (entry: typeof left) => sort.field === 'kind' ? fileTypeName(entry, labels) : entry[sort.field]
    const a = value(left), b = value(right)
    const order = typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), 'zh-CN', { numeric: true })
    return order * (sort.descending ? -1 : 1) || left.name.localeCompare(right.name, 'zh-CN', { numeric: true })
  }) ?? []
  return <Modal wide className="desktop-file-dialog" title={uiText(title)} onClose={() => { if (!sending) onClose() }}>
    <form className="desktop-file-toolbar" onSubmit={event => { event.preventDefault(); if (typed.trim()) void open(typed) }}>
      <button type="button" className="icon-button" title={uiText("上级目录")} disabled={!folder?.parent || busy || sending}
        onClick={() => folder?.parent && void open(folder.parent)}><ArrowUp size={16} /></button>
      <button type="button" className="icon-button" title={uiText("刷新本地目录")} disabled={!folder || busy || sending}
        onClick={() => folder && void open(folder.path)}><RefreshCw size={15} /></button>
      <input className="mono" aria-label={uiText("本地目录")} value={typed} onChange={event => setTyped(event.target.value)} />
      <input className="desktop-file-filter" aria-label={uiText("筛选本地文件")} placeholder={uiText("筛选")} value={query} onChange={event => setQuery(event.target.value)} />
    </form>
    {error && <p className="field-error" role="alert">{uiText(error)}</p>}
    <div className="desktop-file-split">
      <nav aria-label={uiText("常用位置")}>
        {places.map(place => <button type="button" key={uiText(place.label)} title={place.path} className={folder?.path === place.path ? 'selected' : ''}
          disabled={sending} onClick={() => { setQuery(''); void open(place.path) }}><HardDrive size={15} />{uiText(place.label)}</button>)}
      </nav>
      <div className="desktop-file-list">
        <div className="desktop-file-row desktop-file-head">
          {([['name', '文件名'], ['size', '大小'], ['kind', '类型'], ['modified', '修改时间']] as const).map(([field, title]) =>
            <button key={field} type="button" onClick={() => setSort({ field, descending: sort.field === field && !sort.descending })}>
              {uiText(title)}{sort.field === field ? sort.descending ? ' ↓' : ' ↑' : ''}</button>)}
        </div>
        {matches.map(entry => {
          const directory = entry.kind === 'directory'
          const active = selected.includes(entry.path)
          const openItem = () => {
            if (directory) { setQuery(''); void open(entry.path) }
            else if (mode === 'browse') void api().revealLocal(entry.path).catch(error => setError(cleanError(error)))
          }
          return <button type="button" key={entry.path} className={'desktop-file-row' + (active ? ' selected' : '')} disabled={sending}
            aria-pressed={active} onClick={event => {
              if (mode === 'upload' && directory) { setSelected([]); return }
              setSelected(previous => mode === 'upload' && (event.ctrlKey || event.metaKey)
                ? active ? previous.filter(path => path !== entry.path) : previous.length < 50 ? [...previous, entry.path] : previous : [entry.path])
            }}
            onDoubleClick={openItem} onKeyDown={event => { if (event.key === 'Enter' && (directory || mode === 'browse')) { event.preventDefault(); openItem() } }}>
            <span className="desktop-file-name"><SystemFileIcon name={entry.name} kind={entry.kind} /><span title={entry.name}>{entry.name}</span></span>
            <span>{directory ? '—' : sizeLabel(entry.size)}</span><span title={fileTypeName(entry, labels)}>{fileTypeName(entry, labels)}</span>
            <span>{entry.modified ? new Date(entry.modified).toLocaleString('zh-CN', { hour12: false }) : '—'}</span>
          </button>
        })}
        {!matches.length && <p className="file-note muted">{busy ? uiText("正在读取目录…") : uiText("没有可显示的项目。")}</p>}
      </div>
    </div>
    <div className="dialog-actions">
      {mode === 'browse' && <button className="muted-button" disabled={!folder} onClick={() => folder &&
        void api().revealLocal(selected[0] ?? folder.path).catch(error => setError(cleanError(error)))}><FolderOpen size={15} />{uiText("在系统中显示")}</button>}
      <button className="muted-button" disabled={sending} onClick={onClose}>{mode === 'browse' ? uiText("关闭") : uiText("取消")}</button>
      {mode !== 'browse' && <button className="accent-button" disabled={!folder || busy || sending || (mode === 'upload' && !selected.length)}
        onClick={() => void choose()}>{sending ? uiText("正在上传…") : mode === 'folder' ? uiText("使用此目录") : uiText("上传所选文件{0}",[selected.length ? `（${selected.length}）` : ''])}</button>}
    </div>
  </Modal>
}

export function TraceDialog({ host, onClose }: { host: string; onClose(): void }) {
  useUiLanguage();
  const [report, setReport] = useState<DiagnosticSection[]>()
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    void api().traceHost(host).then(value => { if (active) setReport(value) }, error => { if (active) setError(cleanError(error)) })
    return () => { active = false }
  }, [host])
  return <Modal title={uiText("本机路由追踪（直连探测）· {0}",[host])} className="trace-dialog" wide onClose={onClose}>
    <p className="muted">{uiText("遵循本机系统路由，不使用 SSH 配置中的代理或跳板；此结果不能判断代理是否生效。")}</p>
    <RouteTraceResults key={host} host={host} report={report} error={uiText(error)}
      status={report ? undefined : uiText("正在从本机进行直连探测…")} />
  </Modal>
}

export function SpeedTestDialog({ sessionId, address, onClose }: { sessionId: string; address: string; onClose(): void }) {
  useUiLanguage();
  const [status, setStatus] = useState<'idle' | 'running' | 'done' | 'error'>('idle')
  const [result, setResult] = useState<{ bytes: number; milliseconds: number }>()
  const [error, setError] = useState('')
  async function measure() {
    if (status === 'running') return
    setStatus('running'); setError(''); setResult(undefined)
    try {
      setResult(await api().measureDownload(sessionId)); setStatus('done')
    } catch (problem) { setError(cleanError(problem)); setStatus('error') }
  }
  return <Modal title={uiText("SSH 下载测速")} onClose={onClose}>
    <p className="mono">{address}</p>
    {status === 'running' && <progress aria-label={uiText("SSH 下载测速进行中")} />}
    {result && <p role="status"><strong>{sizeLabel(result.bytes * 1000 / result.milliseconds)}/s</strong>
      {' · '}{sizeLabel(result.bytes)}{' · '}{Math.round(result.milliseconds)}ms</p>}
    {error && <p className="field-error" role="alert">{uiText(error)}</p>}
    <div className="dialog-actions"><button className="muted-button" onClick={onClose}>{uiText("关闭")}</button>
      <button className="accent-button" disabled={status === 'running'} onClick={() => void measure()}>
        {status === 'running' ? uiText("测速中…") : status === 'idle' ? uiText("开始测速") : uiText("重新测速")}</button></div>
  </Modal>
}

export type ToolboxTarget = { id: string; name: string; address: string; sessionId?: string; hostId?: string }
const downloadHistoryKey = 'workbench-download-folders'

export function TransferTools({ targets, activeSessionId, folder, transfers, onFolder, onSetFolder, onTrace, onDiagnostic,
  onSpeedTest, onProxy, onProblem, onRemove }: {
  targets: ToolboxTarget[]; activeSessionId?: string; folder: string; transfers: Transfer[];
  onFolder(): void; onSetFolder(path: string | null): Promise<void>; onTrace(host: string): void;
  onDiagnostic(kind: 'processes' | 'network', sessionId: string): void;
  onSpeedTest(sessionId: string, address: string): void; onProxy(hostId?: string): void;
  onProblem(error: unknown): void; onRemove(id?: string): void
}) {
  useUiLanguage();
  const current = targets.find(target => target.sessionId && target.sessionId === activeSessionId)
  const defaultId = current?.id ?? targets[0]?.id ?? ''
  const defaultAddress = current?.address ?? targets[0]?.address ?? ''
  const [selected, setSelected] = useState(defaultId)
  const [host, setHost] = useState(defaultAddress)
  const [downloadHistory, setDownloadHistory] = useState<string[]>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(downloadHistoryKey) ?? '[]')
      return Array.isArray(saved) ? saved.filter((item): item is string => typeof item === 'string').slice(0, 8) : []
    } catch { return [] }
  })
  useEffect(() => { setSelected(defaultId); setHost(defaultAddress) }, [defaultId, defaultAddress])
  useEffect(() => {
    if (folder) setDownloadHistory(items => [folder, ...items.filter(item => item !== folder)].slice(0, 8))
  }, [folder])
  useEffect(() => { localStorage.setItem(downloadHistoryKey, JSON.stringify(downloadHistory)) }, [downloadHistory])
  const typed = host.trim()
  const matching = targets.filter(target => target.address.toLowerCase() === typed.toLowerCase())
  const connected = matching.filter(target => target.sessionId)
  const picked = matching.find(target => target.id === selected)
  const target = picked ?? (connected.length === 1 ? connected[0] : matching.length === 1 ? matching[0] : undefined)
  const sessionId = target?.sessionId
  const trace = () => { if (typed) onTrace(typed) }

  async function transferActions(transfer?: Transfer) {
    try {
      const action = await api().transferMenu(transfer?.id)
      if (action === 'clear') onRemove()
      else if (transfer) {
        if (action === 'remove') onRemove(transfer.id)
        else if (action === 'retry' && await api().retryTransfer(transfer.id)) onRemove(transfer.id)
        else if (action === 'open' || action === 'reveal') await api().openTransfer(transfer.id, action === 'reveal')
      }
    } catch (error) { onProblem(error) }
  }
  return <section className="transfer-tools" aria-label={uiText("诊断与传输")}>
    <form className="toolbox-line" onSubmit={event => { event.preventDefault(); trace() }}>
      <div className="toolbox-target">
        <input aria-label={uiText("路由目标")} placeholder={uiText("主机名或 IP")} value={host} onChange={event => { setSelected(''); setHost(event.target.value) }} />
        <ChevronDown size={14} aria-hidden="true" />
        <select aria-label={uiText("选择目标设备")} value={picked?.id ?? ''} disabled={!targets.length} onChange={event => {
          const next = targets.find(item => item.id === event.target.value)
          if (next) { setSelected(next.id); setHost(next.address) }
        }}>
          <option value="" disabled>{uiText("选择目标设备")}</option>
          {targets.map(item => <option key={item.id} value={item.id}>
            {item.name} · {item.address}{item.sessionId ? uiText(" · 已连接") : ''}</option>)}
        </select>
      </div>
      <button className="muted-button" type="submit" disabled={!typed}>{uiText("路由追踪")}</button>
    </form>
    <div className="toolbox-actions">
      <button className="muted-button" disabled={!typed} onClick={trace}>{uiText("路由追踪")}</button>
      <button className="muted-button" disabled={!sessionId} onClick={() => sessionId && onDiagnostic('processes', sessionId)}>{uiText("进程管理")}</button>
      <button className="muted-button" disabled={!sessionId} onClick={() => sessionId && onDiagnostic('network', sessionId)}>{uiText("网络监控")}</button>
      <button className="muted-button" disabled={!sessionId} onClick={() => sessionId && onSpeedTest(sessionId, typed)}>{uiText("速度测试")}</button>
      <button className="muted-button" onClick={() => onProxy(target?.hostId)}>{uiText("自定义代理")}</button>
    </div>
    <div className="toolbox-download">
      <label htmlFor="toolbox-download-history"><ArrowDownToLine size={15} />{uiText("下载")}</label>
      <select id="toolbox-download-history" value={folder ? 'current' : ''} title={folder} onChange={event => {
        const previous = downloadHistory[Number(event.target.value)]
        if (event.target.value === 'default' || previous) void onSetFolder(previous ?? null).catch(onProblem)
      }}>
        {folder ? <option value="current">{folder}</option> : <option value="" disabled>{uiText("读取下载位置…")}</option>}
        {downloadHistory.map((path, index) => path !== folder && <option key={path} value={index}>{path}</option>)}
        <option value="default">{uiText("恢复默认下载目录")}</option>
      </select>
      <button className="icon-button" title={uiText("更改下载文件夹")} aria-label={uiText("更改下载文件夹")} onClick={onFolder}><Folder size={15} /></button>
      <button className="icon-button" title={uiText("打开下载文件夹")} disabled={!folder} onClick={() => void api().revealLocal(folder).catch(onProblem)}><FolderOpen size={16} /></button>
    </div>
    <div className="toolbox-transfers" aria-label={uiText("传输记录")} onContextMenu={event => {
      event.preventDefault(); void transferActions()
    }}>
      {transfers.map(transfer => <div className="toolbox-transfer" key={transfer.id} tabIndex={0}
        onDoubleClick={event => {
          if (event.target instanceof Element && !event.target.closest('button') && transfer.status === 'done' && transfer.destination) {
            void api().openTransfer(transfer.id, false).catch(onProblem)
          }
        }}
        onContextMenu={event => { event.preventDefault(); event.stopPropagation(); void transferActions(transfer) }}
        onKeyDown={event => {
          if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
            event.preventDefault(); void transferActions(transfer)
          }
        }}>
        <span title={transfer.error ?? transfer.name}>{transfer.direction === 'upload' ? '↑' : '↓'} {transfer.name}</span>
        <small>{transfer.status === 'running' ? (transfer.total ? `${Math.round(100 * transfer.bytes / transfer.total)}%` : '传输中…') : transfer.status === 'done' ? uiText("已完成") : uiText("失败")}</small>
        {transfer.destination && <button className="icon-button" title={uiText("定位已下载文件")}
          onClick={() => void api().openTransfer(transfer.id, true).catch(onProblem)}><Folder size={14} /></button>}
        <button className="icon-button" title={uiText("传输操作")} aria-label={uiText("{0}的传输操作",[transfer.name])} onClick={() => void transferActions(transfer)}><Ellipsis size={15} /></button>
        {transfer.status === 'running' && <progress aria-label={uiText("{0}的传输进度",[transfer.name])} max={transfer.total || undefined} value={transfer.total ? transfer.bytes : undefined} />}
      </div>)}
      {!transfers.length && <p className="file-note muted">{uiText("暂无传输记录。")}</p>}
    </div>
  </section>
}

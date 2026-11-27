import { useEffect, useRef, useState } from 'react'
import { ArrowDownToLine, ArrowUp, Folder, FolderOpen, HardDrive, RefreshCw } from 'lucide-react'
import type { DiagnosticSection, LocalDirectory, LocalPlace, Transfer } from '../shared/api'
import { Modal } from './app'
import { cleanError } from './terminal'
import { SystemFileIcon } from './system-file-icon'

const api = () => window.workbench
const recentKey = 'local-file-location'
const sizeLabel = (bytes: number) => bytes < 1024 ? `${bytes} B` : bytes < 1048576
  ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / 1048576).toFixed(1)} MiB`

export function LocalFiles({ mode, initial, onClose, onChoose }: {
  mode: 'browse' | 'upload' | 'folder'; initial?: string; onClose(): void; onChoose?(paths: string[]): Promise<void>
}) {
  const [places, setPlaces] = useState<LocalPlace[]>([])
  const [folder, setFolder] = useState<LocalDirectory>()
  const [typed, setTyped] = useState('')
  const [selected, setSelected] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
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
    entry.name.toLowerCase().includes(query.trim().toLowerCase())) ?? []
  return <Modal wide className="desktop-file-dialog" title={title} onClose={() => { if (!sending) onClose() }}>
    <form className="desktop-file-toolbar" onSubmit={event => { event.preventDefault(); if (typed.trim()) void open(typed) }}>
      <button type="button" className="icon-button" title="上级目录" disabled={!folder?.parent || busy || sending}
        onClick={() => folder?.parent && void open(folder.parent)}><ArrowUp size={16} /></button>
      <button type="button" className="icon-button" title="刷新本地目录" disabled={!folder || busy || sending}
        onClick={() => folder && void open(folder.path)}><RefreshCw size={15} /></button>
      <input className="mono" aria-label="本地目录" value={typed} onChange={event => setTyped(event.target.value)} />
      <input className="desktop-file-filter" aria-label="筛选本地文件" placeholder="筛选" value={query} onChange={event => setQuery(event.target.value)} />
    </form>
    {error && <p className="field-error" role="alert">{error}</p>}
    <div className="desktop-file-split">
      <nav aria-label="常用位置">
        {places.map(place => <button type="button" key={place.label} title={place.path} className={folder?.path === place.path ? 'selected' : ''}
          disabled={sending} onClick={() => { setQuery(''); void open(place.path) }}><HardDrive size={15} />{place.label}</button>)}
      </nav>
      <div className="desktop-file-list">
        <div className="desktop-file-row desktop-file-head"><span>文件名</span><span>大小</span><span>类型</span><span>修改时间</span></div>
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
            <span>{directory ? '—' : sizeLabel(entry.size)}</span><span>{directory ? '文件夹' : entry.kind === 'link' ? '链接' : '文件'}</span>
            <span>{entry.modified ? new Date(entry.modified).toLocaleString('zh-CN', { hour12: false }) : '—'}</span>
          </button>
        })}
        {!matches.length && <p className="file-note muted">{busy ? '正在读取目录…' : '没有可显示的项目。'}</p>}
      </div>
    </div>
    <div className="dialog-actions">
      {mode === 'browse' && <button className="muted-button" disabled={!folder} onClick={() => folder &&
        void api().revealLocal(selected[0] ?? folder.path).catch(error => setError(cleanError(error)))}><FolderOpen size={15} /> 在系统中显示</button>}
      <button className="muted-button" disabled={sending} onClick={onClose}>{mode === 'browse' ? '关闭' : '取消'}</button>
      {mode !== 'browse' && <button className="accent-button" disabled={!folder || busy || sending || (mode === 'upload' && !selected.length)}
        onClick={() => void choose()}>{sending ? '正在上传…' : mode === 'folder' ? '使用此目录' : `上传所选文件${selected.length ? `（${selected.length}）` : ''}`}</button>}
    </div>
  </Modal>
}

export function TraceDialog({ host, onClose }: { host: string; onClose(): void }) {
  const [report, setReport] = useState<DiagnosticSection[]>()
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    void api().traceHost(host).then(value => { if (active) setReport(value) }, error => { if (active) setError(cleanError(error)) })
    return () => { active = false }
  }, [host])
  return <Modal title={`路由追踪 · ${host}`} wide onClose={onClose}>
    {error ? <p className="field-error" role="alert">{error}</p> : !report && <p role="status">正在从本机追踪路由…</p>}
    {report?.map(section => <div className="diagnostic-section trace-grid" key={section.title}>
      {section.columns ? <table><thead><tr>{section.columns.map(column => <th key={column}>{column}</th>)}</tr></thead>
        <tbody>{section.rows?.map((row, index) => <tr key={index}>{row.map((cell, col) => <td key={col}>{cell}</td>)}</tr>)}</tbody></table>
        : <p>{section.text}</p>}
    </div>)}
  </Modal>
}

export function TransferTools({ address, sessionId, folder, transfers, onFolder, onTrace, onDiagnostic, onProxy, onProblem }: {
  address?: string; sessionId?: string; folder: string; transfers: Transfer[];
  onFolder(): void; onTrace(host: string): void; onDiagnostic(kind: 'processes' | 'network'): void;
  onProxy(): void; onProblem(error: unknown): void
}) {
  const [host, setHost] = useState(address ?? '')
  const [speed, setSpeed] = useState('')
  const [testing, setTesting] = useState(false)
  useEffect(() => { setHost(address ?? '') }, [address])
  async function measure() {
    if (!sessionId || testing) return
    setTesting(true); setSpeed('')
    try {
      const result = await api().measureDownload(sessionId)
      setSpeed(`${sizeLabel(result.bytes / (result.milliseconds / 1000))}/s · SSH 下载`)
    } catch (error) { onProblem(error) }
    finally { setTesting(false) }
  }
  return <section className="transfer-tools" aria-label="诊断与传输">
    <form className="toolbox-line" onSubmit={event => { event.preventDefault(); if (host.trim()) onTrace(host.trim()) }}>
      <input aria-label="路由目标" placeholder="主机名或 IP" value={host} onChange={event => setHost(event.target.value)} />
      <button className="muted-button" type="submit" disabled={!host.trim()}>路由追踪</button>
    </form>
    <div className="toolbox-actions">
      <button className="muted-button" disabled={!sessionId} onClick={() => onDiagnostic('processes')}>进程管理</button>
      <button className="muted-button" disabled={!sessionId} onClick={() => onDiagnostic('network')}>网络监控</button>
      <button className="muted-button" disabled={!sessionId || testing} onClick={() => void measure()}>{testing ? '测速中…' : 'SSH 下载测速'}</button>
      <button className="muted-button" onClick={onProxy}>代理设置</button>
    </div>
    {speed && <p role="status">{speed}</p>}
    <div className="toolbox-download"><ArrowDownToLine size={15} /><span className="mono" title={folder}>{folder || '读取下载位置…'}</span>
      <button className="text-button" onClick={onFolder}>更改</button>
      <button className="icon-button" title="打开下载文件夹" disabled={!folder} onClick={() => void api().revealLocal(folder).catch(onProblem)}><FolderOpen size={16} /></button>
    </div>
    <div className="toolbox-transfers" aria-label="传输记录">
      {transfers.map(transfer => <div className="toolbox-transfer" key={transfer.id}>
        <span title={transfer.error ?? transfer.name}>{transfer.direction === 'upload' ? '↑' : '↓'} {transfer.name}</span>
        <small>{transfer.status === 'running' ? (transfer.total ? `${Math.round(100 * transfer.bytes / transfer.total)}%` : '传输中…') :
          transfer.status === 'done' ? '已完成' : '失败'}</small>
        {transfer.destination && <button className="icon-button" title="定位已下载文件"
          onClick={() => void api().revealLocal(transfer.destination!).catch(onProblem)}><Folder size={14} /></button>}
      </div>)}
      {!transfers.length && <p className="file-note muted">暂无传输记录。</p>}
    </div>
  </section>
}

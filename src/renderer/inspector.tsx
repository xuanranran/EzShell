import { useEffect, useRef, useState } from 'react'
import { Activity, ArrowDownToLine, ArrowUp, ArrowUpToLine, Cable, File, FileText, Folder, FolderPlus, History, SquareTerminal, Pencil, Play, Plus, RefreshCw, Search, Trash2 } from 'lucide-react'
import type { Diagnostic, DiagnosticSection, Directory, FileEdit, FileEntry, Forward, HostStats, QuickCommand, Transfer } from '../shared/api'
import { Modal } from './app'
import { cleanError, type Tab } from './terminal'

export type FileOpen = FileEdit & { id: string }
type Panel = 'files' | 'commands' | 'forward'
type FileAction = { kind: 'mkdir' } | { kind: 'rename' | 'delete'; entry: FileEntry }

const api = () => window.workbench
const join = (folder: string, name: string) => (folder === '/' ? '' : folder) + '/' + name
const parent = (folder: string) => folder.replace(/\/[^/]+\/?$/, '') || '/'

export function Inspector({ tab, cwd, commands, history, onProblem, onRun, onFill, onEdit, onCommand }: {
  tab?: Tab; cwd?: string; commands: QuickCommand[]; history: string[]; onProblem(error: unknown): void
  onRun(command: string): void; onFill(command: string): void; onEdit(file: FileOpen): void
  onCommand(command?: QuickCommand): void
}) {
  const [panel, setPanel] = useState<Panel>('files')
  const ssh = tab?.hostId && tab.status === 'ready' ? tab.id : undefined
  const isReady = tab?.status === 'ready'
  return <aside className="inspector" aria-label="会话工具">
    <nav className="inspector-tabs" aria-label="会话工具类型">
      <button className={panel === 'files' ? 'selected' : ''} onClick={() => setPanel('files')}><Folder size={15} /> 文件</button>
      <button className={panel === 'commands' ? 'selected' : ''} onClick={() => setPanel('commands')}><SquareTerminal size={15} /> 命令</button>
      <button className={panel === 'forward' ? 'selected' : ''} onClick={() => setPanel('forward')}><Cable size={15} /> 转发</button>
    </nav>
    {panel === 'files' && (ssh ? <Files key={ssh} id={ssh} cwd={cwd} onProblem={onProblem} onEdit={onEdit} />
      : <PanelEmpty icon={<Folder size={25} />} title="远程文件" detail="连接 SSH 后浏览文件、传输和编辑。" />)}
    {panel === 'commands' && <div className="pane-content command-pane">
      <div className="pane-heading"><h2>快捷命令</h2><button className="icon-button" title="添加快捷命令" onClick={() => onCommand()}><Plus size={16} /></button></div>
      {!commands.length && <p className="muted">添加常用命令，便于下次执行。</p>}
      {commands.map(command => <div className="inspector-row" key={command.id}>
        <button title={command.command} className="row-text" onClick={() => onFill(command.command)}>
          <span>{command.name}</span><small className="mono">{command.command}</small></button>
        <button className="icon-button" title="执行命令" disabled={!isReady} onClick={() => onRun(command.command)}><Play size={14} /></button>
        <button className="icon-button" title="编辑快捷命令" onClick={() => onCommand(command)}><Pencil size={13} /></button>
      </div>)}
      <div className="pane-heading secondary-heading"><h2><History size={15} /> 执行历史</h2></div>
      {!history.length && <p className="muted">通过命令栏发送的命令会显示在这里。</p>}
      {history.slice(0, 60).map(command => <button key={command} className="history-command mono" title={command} onClick={() => onFill(command)}>{command}</button>)}
    </div>}
    {panel === 'forward' && (ssh ? <ForwardPanel key={ssh} id={ssh} onProblem={onProblem} />
      : <PanelEmpty icon={<Cable size={25} />} title="SSH 工具" detail="连接 SSH 后管理端口转发。" />)}
  </aside>
}

export const diagnosticTitles = { system: '系统信息', network: '网络', routes: '路由' }
type DiagnosticPane = keyof typeof diagnosticTitles

export function HostMonitor({ id, detail, selected, onOpen }: { id: string; detail: string; selected?: DiagnosticPane; onOpen(value: DiagnosticPane): void }) {
  const [info, setInfo] = useState<HostStats>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const running = useRef(false)
  const refresh = async () => {
    if (running.current) return
    running.current = true
    setBusy(true)
    setFailed(false)
    try { setInfo(await api().stats(id)) }
    catch { setFailed(true) }
    finally { running.current = false; setBusy(false) }
  }
  useEffect(() => {
    void refresh()
    const interval = setInterval(refresh, 10000)
    return () => clearInterval(interval)
  }, [id])
  return <section className="host-monitor" aria-label="当前主机">
    <div className="pane-heading"><h2><Activity size={15} /> 主机状态</h2>
      <button className="icon-button" title="获取主机指标" disabled={busy} onClick={() => void refresh()}><RefreshCw size={14} /></button>
    </div>
    <p className="mono host-address" title={detail}>{detail}</p>
    <div className="diagnostic-launchers">{(Object.keys(diagnosticTitles) as DiagnosticPane[]).map(value =>
      <button className={selected === value ? 'selected' : ''} key={value} aria-pressed={selected === value} onClick={() => onOpen(value)}>{diagnosticTitles[value]}</button>)}</div>
    {failed && <p className="muted">主机指标暂不可用。</p>}
    {info && <dl className="stats">
      <Metric label="CPU" value={info.cpu} />
      <Metric label="内存" value={info.memoryPercent} detail={info.memory} />
      <Metric label="交换" value={info.swapPercent} detail={info.swap} />
      <div><dt>根磁盘</dt><dd>{info.disk || '—'}</dd></div>
      <div><dt>负载</dt><dd>{info.load || '—'}</dd></div>
      <div><dt>运行</dt><dd>{info.uptime || '—'}</dd></div>
    </dl>}
  </section>
}

function Metric({ label, value, detail }: { label: string; value?: number; detail?: string }) {
  return <div><dt>{label}</dt><dd className="metric">
    {value !== undefined && <progress value={value} max={100} aria-label={label} />}
    <span>{value === undefined ? '—' : `${value}%`}{detail && <small>{detail}</small>}</span>
  </dd></div>
}

export function DiagnosticView({ id, kind }: { id: string; kind: DiagnosticPane }) {
  const [report, setReport] = useState<DiagnosticSection[]>()
  const [trace, setTrace] = useState<DiagnosticSection[]>()
  const [busy, setBusy] = useState(true)
  const [tracing, setTracing] = useState(false)
  const [error, setError] = useState('')
  const reload = async (requested: Diagnostic) => {
    const tracingNow = requested === 'trace'
    const progress = tracingNow ? setTracing : setBusy
    progress(true)
    setError('')
    try {
      const data = await api().diagnostic(id, requested)
      if (tracingNow) setTrace(data)
      else setReport(data)
    } catch (error) { setError(cleanError(error)) }
    finally { progress(false) }
  }
  useEffect(() => { void reload(kind) }, [id, kind])
  return <section className="diagnostic-view" aria-label={diagnosticTitles[kind]}>
    <header><h2>{diagnosticTitles[kind]}</h2>
      <button className="muted-button" disabled={busy} onClick={() => void reload(kind)}><RefreshCw size={14} /> 刷新</button>
      {kind === 'routes' && <button className="muted-button" disabled={tracing} onClick={() => void reload('trace')}>{tracing ? '追踪中…' : '从本机追踪'}</button>}
    </header>
    {error && <p className="field-error" role="alert">{error}</p>}
    {busy && !report && <p className="muted" role="status">正在读取远程主机…</p>}
    {[...(trace ?? []), ...(report ?? [])].map(section => <div className="diagnostic-section" key={section.title}>
      <h3>{section.title}</h3>
      {section.columns ? <table><thead><tr>{section.columns.map(column => <th scope="col" key={column}>{column}</th>)}</tr></thead>
        <tbody>{section.rows?.map((row, i) => <tr key={i}>{row.map((cell, j) => <td key={j}>{cell}</td>)}</tr>)}</tbody>
      </table> : <pre className="mono">{section.text}</pre>}
    </div>)}
  </section>
}

function PanelEmpty({ icon, title, detail }: { icon: React.ReactNode; title: string; detail: string }) {
  return <div className="pane-empty"><span>{icon}</span><strong>{title}</strong><p>{detail}</p></div>
}

function Files({ id, cwd, onProblem, onEdit }: {
  id: string; cwd?: string; onProblem(error: unknown): void; onEdit(file: FileOpen): void
}) {
  const [directory, setDirectory] = useState<Directory>()
  const [typed, setTyped] = useState('.')
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<FileEntry>()
  const [busy, setBusy] = useState(false)
  const [transfer, setTransfer] = useState<Transfer>()
  const [action, setAction] = useState<FileAction>()
  const [name, setName] = useState('')
  const [following, setFollowing] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const enter = async (pathname: string) => {
    setBusy(true)
    setLoadError(false)
    try {
      const result = await api().directory(id, pathname)
      setDirectory(result)
      setTyped(result.path)
      setSelected(undefined)
    } catch (error) { setLoadError(true); onProblem(error) }
    finally { setBusy(false) }
  }
  const current = directory?.path
  const selectedPath = current && selected ? join(current, selected.name) : undefined

  useEffect(() => { void enter('.') }, [id])
  useEffect(() => api().onTransfer(setTransfer), [])
  useEffect(() => {
    if (following && cwd && cwd !== current) void enter(cwd)
  }, [cwd, following])

  const edit = (entry: FileEntry) => {
    if (!current || entry.kind !== 'file') return
    void api().readFile(id, join(current, entry.name)).then(file => onEdit({ ...file, id })).catch(onProblem)
  }

  const mutate = async () => {
    if (!action || !current) return
    setBusy(true)
    try {
      if (action.kind === 'mkdir') await api().mkdir(id, current, name)
      else if (action.kind === 'rename') await api().rename(id, current, action.entry.name, name)
      else await api().removeFile(id, join(current, action.entry.name), action.entry.kind === 'directory')
      setAction(undefined)
      await enter(current)
    } catch (error) { onProblem(error) }
    finally { setBusy(false) }
  }

  return <div className="files-pane">
    <div className="file-tools"><form className="remote-path" onSubmit={event => { event.preventDefault(); void enter(typed) }}>
      <Folder size={14} /><input className="mono" aria-label="远程目录" value={typed} onChange={event => setTyped(event.target.value)} />
    </form><div className="pane-toolbar">
      <button className="icon-button" title="上级目录" disabled={!current || current === '/' || busy} onClick={() => current && enter(parent(current))}><ArrowUp size={15} /></button>
      <button className="icon-button" title="刷新目录" onClick={() => enter(current || typed)} disabled={busy}><RefreshCw size={14} /></button>
      <button className="icon-button" title="上传文件" disabled={!current || busy} onClick={() => current &&
        api().upload(id, current).then(uploaded => { if (uploaded) return enter(current) }).catch(onProblem)}><ArrowUpToLine size={15} /></button>
      <button className="icon-button" title="新建目录" disabled={!current || busy} onClick={() => { setName(''); setAction({ kind: 'mkdir' }) }}><FolderPlus size={15} /></button>
      <button className="icon-button" title="下载选中文件" disabled={!selectedPath || selected?.kind === 'directory'} onClick={() => selectedPath && api().download(id, selectedPath).catch(onProblem)}><ArrowDownToLine size={15} /></button>
      <button className="icon-button" title="重命名选中项" disabled={!selected} onClick={() => selected && (setName(selected.name), setAction({ kind: 'rename', entry: selected }))}><Pencil size={13} /></button>
      <button className="icon-button" title="删除选中项" disabled={!selected} onClick={() => selected && setAction({ kind: 'delete', entry: selected })}><Trash2 size={14} /></button>
    </div>
    <label className="remote-filter"><Search size={14} /><input placeholder="筛选文件" aria-label="筛选文件" value={search} onChange={event => setSearch(event.target.value)} /></label>
    <label className="follow"><input type="checkbox" checked={following} onChange={event => setFollowing(event.target.checked)} />跟随终端目录</label>
    </div>
    {loadError && <p className="muted file-note">目录读取失败。查看错误提示或重试。</p>}
    {!loadError && !busy && directory?.entries.length === 0 && <p className="muted file-note">目录为空。</p>}
    <div className="file-list">
      <div className="file-columns" aria-hidden="true"><span>名称</span><span>大小</span><span>修改时间</span></div>
      {directory?.entries.filter(entry => entry.name.toLowerCase().includes(search.toLowerCase())).map(entry => (
        <button className={selected?.name === entry.name ? 'file-entry selected' : 'file-entry'} title={entry.name} key={entry.name}
          onClick={() => setSelected(entry)} onDoubleClick={() => {
            if (!current) return
            if (entry.kind === 'directory' || entry.kind === 'link') void enter(join(current, entry.name))
            else edit(entry)
          }}
          onKeyDown={event => {
            if (event.key !== 'Enter' || !current) return
            if (entry.kind === 'directory' || entry.kind === 'link') void enter(join(current, entry.name))
            else edit(entry)
          }}>
          <span className="file-name">{entry.kind === 'directory' ? <Folder size={15} /> : entry.kind === 'link' ? <Cable size={15} /> : <File size={15} />}
            <span>{entry.name}</span></span><small>{entry.kind === 'file' ? bytes(entry.size) : '—'}</small>
          <small>{entry.modified > 0 ? new Date(entry.modified).toLocaleString('zh-CN', { hour12: false }) : '—'}</small>
        </button>
      ))}
    </div>
    {selected?.kind === 'file' && <button className="text-button edit-remote" onClick={() => edit(selected)}><FileText size={14} /> 编辑选中文本</button>}
    {transfer && <div className="transfer" role="status" title={transfer.error}>
      <span>{transfer.name}</span><strong>{transfer.status === 'done' ? '完成' : transfer.status === 'error' ? '失败'
        : transfer.total ? Math.round(100 * transfer.bytes / transfer.total) + '%' : '准备中'}</strong>
      {transfer.status === 'running' && <progress max={transfer.total || 1} value={transfer.bytes} />}
    </div>}
    {action && <Modal title={action.kind === 'mkdir' ? '新建远程目录' : action.kind === 'rename' ? '重命名远程文件' : '删除远程文件'}
      onClose={() => setAction(undefined)}>
      <form onSubmit={event => { event.preventDefault(); void mutate() }}>
        {action.kind === 'delete' ? <p>删除「{action.entry.name}」？文件夹必须为空。</p>
          : <label>名称<input required value={name} autoFocus onChange={event => setName(event.target.value)} /></label>}
        <div className="dialog-actions">
          <button type="button" className="muted-button" onClick={() => setAction(undefined)}>取消</button>
          <button type="submit" disabled={busy} className={action.kind === 'delete' ? 'danger-button' : 'accent-button'}>
            {action.kind === 'delete' ? '删除' : '确认'}
          </button>
        </div>
      </form>
    </Modal>}
  </div>
}

function bytes(size: number) {
  if (size < 1024) return size + ' B'
  if (size < 1024 * 1024) return (size / 1024).toFixed(1) + ' KB'
  return (size / 1024 / 1024).toFixed(1) + ' MB'
}

function ForwardPanel({ id, onProblem }: { id: string; onProblem(error: unknown): void }) {
  const [forwards, setForwards] = useState<Forward[]>([])
  const [port, setPort] = useState('')
  const [target, setTarget] = useState('127.0.0.1')
  const [targetPort, setTargetPort] = useState('')
  const [pending, setPending] = useState(false)
  const refresh = () => api().forwards(id).then(setForwards)
  useEffect(() => { void refresh().catch(onProblem) }, [id])
  return <div className="pane-content">
    <div className="pane-heading"><h2><Cable size={15} /> 本地端口转发</h2></div>
    <form className="forward-form" onSubmit={event => {
      event.preventDefault(); setPending(true)
      api().addForward(id, Number(port || 0), target, Number(targetPort)).then(refresh).catch(onProblem).finally(() => setPending(false))
    }}>
      <label>本地端口<input type="number" min={0} max={65535} value={port} onChange={event => setPort(event.target.value)} placeholder="自动分配" /></label>
      <label>目标主机<input required value={target} onChange={event => setTarget(event.target.value)} /></label>
      <label>目标端口<input required type="number" min={1} max={65535} value={targetPort} onChange={event => setTargetPort(event.target.value)} /></label>
      <button className="muted-button" disabled={pending} type="submit"><Plus size={15} /> 添加转发</button>
    </form>
    {forwards.map(forward => <div key={forward.id} className="inspector-row">
      <span className="row-text mono"><span>{forward.address}:{forward.port}</span><small>→ {forward.target}:{forward.targetPort}</small></span>
      <button className="icon-button" title="移除转发" onClick={() => api().removeForward(id, forward.id).then(refresh).catch(onProblem)}><Trash2 size={14} /></button>
    </div>)}
  </div>
}

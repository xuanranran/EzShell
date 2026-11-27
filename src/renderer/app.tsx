import { lazy, Suspense, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Cable, Check, ChevronDown, ChevronRight, CircleHelp, Cloud, Code2, Download, Folder, FolderOpen, HardDrive, KeyRound, Monitor, Pencil, Plus, Search, Server, Settings2, TerminalSquare, Trash2, X } from 'lucide-react'
import { localShellSchema, shellLabels, type DesktopApi, type Diagnostic, type Host, type HostInput, type ImportedTheme, type ImportSource, type LocalShell, type QuickCommand, type Resources, type Secret, type Workspace } from '../shared/api'
import { TerminalPane, cleanError, type Tab, type TermControl } from './terminal'
import { importedColors, themes } from './themes'
import { DiagnosticView, HostMonitor, Inspector, diagnosticTitles, type FileOpen } from './inspector'
import { ResourcesDialog } from './resources'

declare global { interface Window { workbench: DesktopApi } }

type DialogState =
  | { kind: 'host'; host?: Host }
  | { kind: 'auth'; host: Host }
  | { kind: 'command'; command?: QuickCommand }
  | { kind: 'cloud' }
  | { kind: 'import' }
  | { kind: 'settings' }
  | { kind: 'resources'; mode: 'keys' | 'proxies' }
  | { kind: 'delete'; host: Host }

const blankWorkspace: Workspace = { hosts: [], commands: [], history: [] }
const blankResources: Resources = { keys: [], proxies: [] }
const newProfile: HostInput = { name: '', host: '', port: 22, username: '', group: '', auth: 'password' }
const api = () => window.workbench
const TextEditor = lazy(() => import('./code-editor'))

export function App() {
  const [workspace, setWorkspace] = useState(blankWorkspace)
  const [resources, setResources] = useState(blankResources)
  const [tabs, setTabs] = useState<Tab[]>([])
  const [active, setActive] = useState<string>()
  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState(() => new Set<string>())
  const [dialog, setDialog] = useState<DialogState>()
  const [notice, setNotice] = useState<{ type: 'error' | 'success'; text: string }>()
  const [input, setInput] = useState('')
  const [search, setSearch] = useState(false)
  const [inspector, setInspector] = useState(true)
  const [diagnostic, setDiagnostic] = useState<Exclude<Diagnostic, 'trace'>>()
  const [dockHeight, setDockHeight] = useState(33)
  const primary = useRef<HTMLElement>(null)
  const [cwd, setCwd] = useState<Record<string, string>>({})
  const [theme, setTheme] = useState(() => localStorage.getItem('terminal-theme') ?? 'graphite')
  const [installedThemes, setInstalledThemes] = useState<ImportedTheme[]>([])
  const localThemes = useMemo(() => new Map(installedThemes.map(value => [`finalshell:${value.name}`, { label: value.name, colors: importedColors(value) }])), [installedThemes])
  const terminalTheme = (Object.hasOwn(themes, theme) ? themes[theme as keyof typeof themes] : localThemes.get(theme) ?? themes.graphite).colors
  const [localShell, setLocalShell] = useState<LocalShell>(() => localShellSchema.safeParse(localStorage.getItem('local-shell')).data ?? 'default')
  const [shells, setShells] = useState<LocalShell[]>(['default'])
  const [size, setSize] = useState(() => Math.max(10, Math.min(25, Number(localStorage.getItem('font-size')) || 14)))
  const [editing, setEditing] = useState<FileOpen>()
  const terms = useRef(new Map<string, TermControl>())
  const tab = tabs.find(item => item.id === active)
  const showDiagnostic = diagnostic && tab?.status === 'ready' ? diagnostic : undefined
  const control = (id: string) => terms.current.get(id)
  const message = (error: unknown) => setNotice({ type: 'error', text: cleanError(error) })
  const refresh = () => api().workspace().then(setWorkspace)

  useEffect(() => {
    if (!window.workbench) return
    void refresh().catch(message)
    void api().resources().then(setResources).catch(message)
    void api().localShells().then(setShells).catch(message)
    void api().finalShellThemes().then(setInstalledThemes).catch(message)
    return api().onSession(event => {
      if (event.kind === 'output') {
        control(event.id)?.write(event.data)
      } else if (event.kind === 'status') {
        setTabs(items => items.map(item => item.id === event.id ? { ...item, status: event.status, secret: undefined } : item))
        if (event.message) message(event.message)
      }
    })
  }, [])
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(undefined), notice.type === 'error' ? 7500 : 4000)
    return () => clearTimeout(timer)
  }, [notice])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey && event.shiftKey && event.code === 'KeyF' && active) {
        event.preventDefault()
        setSearch(value => !value)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active])

  const groups = new Map<string, Host[]>()
  for (const host of [...workspace.hosts].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }))) {
    if (query && ![host.name, host.host, host.username, host.group].join(' ').toLowerCase().includes(query.toLowerCase())) continue
    const key = host.group || '未分组'
    groups.set(key, [...(groups.get(key) ?? []), host])
  }

  function create(host?: Host, secret?: Secret) {
    const next: Tab = { id: crypto.randomUUID(), title: host?.name ?? (localShell === 'default' ? '本地终端' : shellLabels[localShell]), hostId: host?.id,
      detail: host ? `${host.username}@${host.host}` : shellLabels[localShell], localShell: host ? undefined : localShell, secret, status: 'opening' }
    setTabs(items => [...items, next])
    setActive(next.id)
    setDialog(undefined)
    setSearch(false)
    setDiagnostic(undefined)
  }

  function connect(host: Host) {
    if (host.auth === 'agent') create(host)
    else setDialog({ kind: 'auth', host })
  }

  function close(id: string) {
    api().closeSession(id).catch(message)
    const index = tabs.findIndex(item => item.id === id)
    const remaining = tabs.filter(item => item.id !== id)
    setTabs(remaining)
    if (active === id) {
      setActive(remaining[Math.max(0, index - 1)]?.id)
      setSearch(false)
      setDiagnostic(undefined)
    }
    if (editing?.id === id) setEditing(undefined)
    setCwd(current => {
      const next = { ...current }
      delete next[id]
      return next
    })
  }

  async function importProfiles(kind: 'folder' | 'backup', detectedPath?: string) {
    const result = await api().importWorkspace(kind, detectedPath)
    if (!result) return
    await refresh()
    setDialog(undefined)
    setNotice({ type: 'success', text: `已导入 ${result.added} 个连接，跳过 ${result.skipped} 项。` })
  }

  function sendCommand(command: string) {
    if (!tab || tab.status !== 'ready' || !command.trim()) return
    api().sessionData(tab.id, command + '\r')
    void api().recordCommand(command).then(refresh).catch(message)
    setInput('')
    control(tab.id)?.focus()
  }

  return <div className="app">
    <header className="titlebar">
      <div className="brand"><span className="brand-mark"><TerminalSquare size={19} /></span><strong>Shell Workbench</strong></div>
      <div className="title-actions">
        <button className="text-button" onClick={() => setDialog({ kind: 'cloud' })}><Cloud size={16} /> FinalShell 云同步</button>
        <button className="icon-button" title="工作台设置" onClick={() => setDialog({ kind: 'settings' })}><Settings2 size={17} /></button>
      </div>
    </header>
    <main className="workspace">
      <aside className="sidebar" aria-label="连接列表">
        <div className="sidebar-heading"><h1>连接</h1><div className="actions">
          <button className="icon-button" title="导入连接" onClick={() => setDialog({ kind: 'import' })}><FolderOpen size={17} /></button>
          <button className="icon-button strong" title="新建 SSH 连接" onClick={() => setDialog({ kind: 'host' })}><Plus size={17} /></button>
        </div></div>
        <label className="filter"><Search size={15} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索名称或主机" aria-label="搜索连接" /></label>
        <button className="local-link" onClick={() => create()}><Monitor size={17} /><span>本地终端</span><Plus size={14} /></button>
        <div className="profile-list">
          {[...groups.entries()].map(([group, hosts]) => <section className="profile-group" key={group}>
            <button className="group-toggle" onClick={() => setCollapsed(prev => {
              const next = new Set(prev)
              if (next.has(group)) next.delete(group); else next.add(group)
              return next
            })} aria-expanded={!collapsed.has(group)}>
              {collapsed.has(group) ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
              <Folder size={14} /><span>{group}</span><small>{hosts.length}</small>
            </button>
            {(!collapsed.has(group) || query) && hosts.map(host => <div key={host.id} className="profile-row">
              <button className="profile-connect" onClick={() => connect(host)}>
                <Server size={15} /><div><strong>{host.name}</strong><small>{host.username}@{host.host}</small></div>
              </button>
              <button className="icon-button profile-edit" title={`编辑 ${host.name}`} onClick={() => setDialog({ kind: 'host', host })}><Pencil size={13} /></button>
            </div>)}
          </section>)}
          {workspace.hosts.length > 0 && groups.size === 0 && <p className="muted sidebar-note">没有匹配的连接。</p>}
        </div>
        {tab?.hostId && tab.status === 'ready' && <HostMonitor key={tab.id} id={tab.id} detail={tab.detail} selected={diagnostic} onOpen={setDiagnostic} />}
        <div className="sidebar-foot"><span className="small-dot" /> 本地工作区<span className="count">{workspace.hosts.length} 个连接</span></div>
      </aside>
      <section ref={primary} className="primary" aria-label="终端工作区">
        <div className="tab-row">
          <div className="tabs" role="tablist" aria-label="会话">
            {tabs.length === 0 && <span className="tab-placeholder"><TerminalSquare size={16} /> 工作台</span>}
            {tabs.map(item => <div key={item.id} className={active === item.id && !showDiagnostic ? 'session-tab current' : 'session-tab'}>
              <button role="tab" aria-selected={active === item.id && !showDiagnostic} onClick={() => { setActive(item.id); setSearch(false); setDiagnostic(undefined) }}>
                <span className={'session-dot ' + item.status} />{item.title}
              </button>
              <button className="icon-button" title={`关闭 ${item.title}`} onClick={() => close(item.id)}><X size={13} /></button>
            </div>)}
            {showDiagnostic && <div className="session-tab current">
              <button role="tab" aria-selected="true">{diagnosticTitles[showDiagnostic]}</button>
              <button className="icon-button" title="返回终端" onClick={() => setDiagnostic(undefined)}><X size={13} /></button>
            </div>}
          </div>
          <button className="icon-button" title="新建本地标签页" onClick={() => create()}><Plus size={17} /></button>
          {tab && <button className="icon-button" title="搜索终端 (Ctrl+Shift+F)" onClick={() => setSearch(value => !value)}><Search size={15} /></button>}
          <button className={inspector ? 'icon-button toggled' : 'icon-button'} title="切换工具面板" aria-pressed={inspector}
            onClick={() => setInspector(value => !value)}><HardDrive size={16} /></button>
        </div>
        <div className="terminal-area">
          {tabs.length === 0 && <div className="welcome">
            <div className="welcome-icon"><TerminalSquare size={36} strokeWidth={1.45} /></div>
            <h2>打开一个会话</h2>
            <p>连接 SSH 主机，或从本机终端开始。</p>
            <div className="welcome-actions">
              <button className="accent-button" onClick={() => setDialog({ kind: 'host' })}><Plus size={16} /> 新建 SSH 连接</button>
              <button className="muted-button" onClick={() => create()}><Monitor size={16} /> 打开本地终端</button>
            </div>
            {workspace.hosts.length === 0 && <button className="import-link" onClick={() => setDialog({ kind: 'import' })}><FolderOpen size={14} /> 导入已有连接</button>}
          </div>}
          {tabs.map(item => <TerminalPane key={item.id} ref={instance => {
            if (instance) terms.current.set(item.id, instance); else terms.current.delete(item.id)
          }} tab={item} active={active === item.id && !showDiagnostic} theme={terminalTheme} size={size} search={search}
          onSearchClose={() => { setSearch(false); control(item.id)?.focus() }}
          onCwd={path => setCwd(current => ({ ...current, [item.id]: path }))} onError={message} />)}
          {showDiagnostic && tab && <DiagnosticView key={`${tab.id}:${showDiagnostic}`} id={tab.id} kind={showDiagnostic} />}
        </div>
        <form className="composer" onSubmit={event => { event.preventDefault(); sendCommand(input) }}>
          <Code2 size={18} />
          <input aria-label="命令输入" value={input} onChange={event => setInput(event.target.value)} list="command-history"
            placeholder={tab?.status === 'ready' ? '输入命令，回车发送并保存到历史' : '连接后可在这里输入命令'} disabled={tab?.status !== 'ready'} />
          <datalist id="command-history">{workspace.history.slice(0, 60).map(command => <option key={command} value={command} />)}</datalist>
          <button className="muted-button" disabled={!input.trim() || tab?.status !== 'ready'} type="submit">发送 <span className="shortcut">↵</span></button>
        </form>
        {inspector && <>
          <div className="dock-handle" role="separator" aria-label="调整工具面板高度" aria-orientation="horizontal"
            aria-valuemin={24} aria-valuemax={64} aria-valuenow={dockHeight} tabIndex={0}
            onPointerDown={event => event.currentTarget.setPointerCapture(event.pointerId)}
            onPointerMove={event => {
              const bounds = primary.current?.getBoundingClientRect()
              if (bounds && event.currentTarget.hasPointerCapture(event.pointerId)) {
                setDockHeight(Math.max(24, Math.min(64, Math.round((bounds.bottom - event.clientY) / bounds.height * 100))))
              }
            }} onKeyDown={event => {
              if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
              event.preventDefault()
              setDockHeight(height => Math.max(24, Math.min(64, height + (event.key === 'ArrowUp' ? 3 : -3))))
            }}><span /></div>
          <div className="tool-dock" style={{ height: `${dockHeight}%` }}>
            <Inspector tab={tab} cwd={tab && cwd[tab.id]} commands={workspace.commands} history={workspace.history}
              onProblem={message} onRun={sendCommand} onFill={setInput} onEdit={setEditing}
              onCommand={command => setDialog({ kind: 'command', command })} />
          </div>
        </>}
      </section>
    </main>
    <footer className="statusbar">
      <span className={'session-dot ' + (tab?.status ?? '')} /><span>{tab ? statusLabel(tab.status) : '就绪'}</span>
      {tab && <span className="status-detail">{tab.detail}</span>}
      <span className="status-spacer" />
      <span>UTF-8</span><span className="status-separator" /><span>Shell Workbench</span>
    </footer>
    {notice && <button role="status" className={'toast ' + notice.type} onClick={() => setNotice(undefined)}>
      {notice.type === 'success' ? <Check size={17} /> : <CircleHelp size={17} />}<span>{notice.text}</span><X size={15} />
    </button>}
    {dialog?.kind === 'host' && <HostDialog host={dialog.host} hosts={workspace.hosts} resources={resources} onClose={() => setDialog(undefined)}
      onDelete={host => setDialog({ kind: 'delete', host })} onSave={async (host, secret) => {
        await api().saveHost(host, secret); await refresh(); setDialog(undefined)
      }} />}
    {dialog?.kind === 'auth' && <AuthDialog host={dialog.host} onClose={() => setDialog(undefined)} onConnect={create} />}
    {dialog?.kind === 'command' && <CommandDialog command={dialog.command} onClose={() => setDialog(undefined)}
      onSave={async input => { await api().saveCommand(input); await refresh(); setDialog(undefined) }}
      onRemove={async id => { await api().removeCommand(id); await refresh(); setDialog(undefined) }} />}
    {dialog?.kind === 'import' && <ImportDialog onClose={() => setDialog(undefined)} onImport={importProfiles} />}
    {dialog?.kind === 'delete' && <Modal title="删除连接" onClose={() => setDialog(undefined)}>
      <p>从本地工作区删除「{dialog.host.name}」？</p>
      <div className="dialog-actions"><button className="muted-button" onClick={() => setDialog(undefined)}>取消</button>
        <button className="danger-button" onClick={() => api().removeHost(dialog.host.id).then(refresh).then(() => setDialog(undefined)).catch(message)}>删除</button></div>
    </Modal>}
    {dialog?.kind === 'cloud' && <CloudDialog onClose={() => setDialog(undefined)} onSuccess={async result => {
      await refresh()
      setDialog(undefined)
      setNotice({ type: 'success', text: result.snapshots
        ? `已读取 ${result.snapshots} 份云备份。新增 ${result.added} 个连接和 ${result.commandsAdded} 条快捷命令，跳过 ${result.skipped} 个连接。`
        : '此账号没有云备份。' })
    }} />}
    {dialog?.kind === 'settings' && <Modal title="工作台设置" onClose={() => setDialog(undefined)}>
      <div className="form-grid">
        <label>终端配色<select value={Object.hasOwn(themes, theme) || localThemes.has(theme) ? theme : 'graphite'}
          onChange={event => { setTheme(event.target.value); localStorage.setItem('terminal-theme', event.target.value) }}>
          <optgroup label="内置配色">{Object.entries(themes).map(([id, value]) => <option key={id} value={id}>{value.label}</option>)}</optgroup>
          {localThemes.size > 0 && <optgroup label="本机 FinalShell">{[...localThemes].map(([id, value]) => <option key={id} value={id}>{value.label}</option>)}</optgroup>}
        </select></label>
        <label>终端字号<input type="number" min={10} max={25} value={size} onChange={event => {
          const value = Math.max(10, Math.min(25, Number(event.target.value) || 14)); setSize(value); localStorage.setItem('font-size', String(value))
        }} /></label>
        <div className="theme-preview wide-field mono" aria-label="终端配色预览" style={{ background: terminalTheme.background, color: terminalTheme.foreground }}>
          <span><span style={{ color: terminalTheme.green }}>demo@host</span> <span style={{ color: terminalTheme.blue }}>~</span> $ ls -a</span>
          <span style={{ color: terminalTheme.cyan }}>Documents&nbsp;&nbsp;Projects&nbsp;&nbsp;▐</span>
          <span className="theme-swatches" aria-hidden="true">{(['red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'] as const).map(color =>
            <i key={color} style={{ background: terminalTheme[color] }} />)}</span>
        </div>
        <label className="wide-field">本地终端 Shell<select value={localShell} onChange={event => {
          const value = localShellSchema.parse(event.target.value)
          setLocalShell(value); localStorage.setItem('local-shell', value)
        }}>
          {!shells.includes(localShell) && <option value={localShell}>{shellLabels[localShell]}（未检测到）</option>}
          {shells.map(shell => <option key={shell} value={shell}>{shellLabels[shell]}</option>)}
        </select></label>
      </div>
      <div className="settings-resources">
        <button className="muted-button" onClick={() => setDialog({ kind: 'resources', mode: 'keys' })}><KeyRound size={15} /> 密钥管理</button>
        <button className="muted-button" onClick={() => setDialog({ kind: 'resources', mode: 'proxies' })}><Cable size={15} /> 代理服务器</button>
      </div>
      <div className="dialog-actions">
        <button className="muted-button" onClick={() => api().exportWorkspace().then(saved => saved && setNotice({ type: 'success', text: '本地备份已保存。' })).catch(message)}>
          <Download size={16} /> 导出备份
        </button>
        <button className="accent-button" onClick={() => setDialog(undefined)}>完成</button>
      </div>
    </Modal>}
    {dialog?.kind === 'resources' && <ResourcesDialog key={dialog.mode} mode={dialog.mode} resources={resources}
      onClose={() => setDialog({ kind: 'settings' })} onChange={() => api().resources().then(setResources)} />}
    {editing && <Suspense fallback={null}><TextEditor key={`${editing.id}:${editing.path}`} file={editing} onClose={() => setEditing(undefined)} /></Suspense>}
  </div>
}

function CloudDialog({ onClose, onSuccess }: { onClose(): void; onSuccess(result: Awaited<ReturnType<DesktopApi['finalShellPull']>>): Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const form = event.currentTarget
    const data = new FormData(form)
    setBusy(true)
    setError('')
    try {
      const result = await api().finalShellPull({ email: String(data.get('email')), password: String(data.get('password')),
        syncPassword: String(data.get('syncPassword')) })
      form.reset()
      await onSuccess(result)
    } catch (error) { setError(cleanError(error)) }
    finally { setBusy(false) }
  }
  return <Modal title="FinalShell 云同步" onClose={() => { if (!busy) onClose() }}>
    <p>读取云端的 SSH 连接、分组、快捷命令和命令历史，并合并到本机。</p>
    <form onSubmit={submit}>
      <label>账号邮箱<input name="email" type="email" autoComplete="username" required disabled={busy} /></label>
      <label>账号密码<input name="password" type="password" autoComplete="off" required disabled={busy} /></label>
      <label>同步密码<input name="syncPassword" type="password" autoComplete="off" required disabled={busy} /></label>
      {error && <p role="alert" className="field-error">{error}</p>}
      <div className="dialog-actions">
        <button type="button" className="muted-button" disabled={busy} onClick={() => void api().openVendor().catch(error => setError(cleanError(error)))}>官方说明</button>
        <button type="submit" className="accent-button" disabled={busy}><Cloud size={16} />{busy ? '正在登录并同步…' : '登录并同步'}</button>
      </div>
    </form>
  </Modal>
}
function ImportDialog({ onClose, onImport }: {
  onClose(): void; onImport(kind: 'folder' | 'backup', path?: string): Promise<void>
}) {
  const [sources, setSources] = useState<ImportSource[]>()
  const [selected, setSelected] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let cancelled = false
    void api().findFinalShell().then(found => {
      if (cancelled) return
      setSources(found)
      setSelected(found[0]?.path ?? '')
    }).catch(error => {
      if (cancelled) return
      setSources([])
      setError(cleanError(error))
    })
    return () => { cancelled = true }
  }, [])

  const run = async (kind: 'folder' | 'backup', path?: string) => {
    setBusy(true)
    setError('')
    try { await onImport(kind, path) }
    catch (error) { setError(cleanError(error)) }
    finally { setBusy(false) }
  }

  return <Modal title="导入已有连接" onClose={() => { if (!busy) onClose() }}>
    <div aria-live="polite">
      {!sources ? <p>正在检测本机的 FinalShell 连接…</p> : sources.length === 0 ? <p>常用目录里未找到 FinalShell 连接。</p> :
        <fieldset className="import-sources"><legend>检测到的 FinalShell 数据</legend>
          {sources.map(source => <label className="import-source" key={source.path}>
            <input name="import-source" type="radio" checked={selected === source.path} onChange={() => setSelected(source.path)} />
            <span><strong>{source.hosts} 个 SSH 连接</strong><code>{source.path}</code></span>
          </label>)}
        </fieldset>}
      {error && <p className="field-error" role="alert">{error}</p>}
    </div>
    <div className="dialog-actions">
      <button className="muted-button" disabled={busy} onClick={() => void run('folder')}>浏览目录</button>
      <button className="muted-button" disabled={busy} onClick={() => void run('backup')}>打开备份</button>
      {selected && <button className="accent-button" disabled={busy} onClick={() => void run('folder', selected)}>
        <FolderOpen size={15} />{busy ? '正在导入…' : '导入检测到的连接'}</button>}
    </div>
  </Modal>
}

function statusLabel(status: Tab['status']) {
  return { opening: '连接中', ready: '已连接', closed: '已结束', error: '连接失败' }[status]
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose(): void; children: ReactNode; wide?: boolean }) {
  const element = useRef<HTMLDialogElement>(null)
  useEffect(() => { element.current?.showModal() }, [])
  return <dialog ref={element} className={wide ? 'modal wide' : 'modal'} onCancel={event => { event.preventDefault(); onClose() }}>
    <div className="modal-title"><h2>{title}</h2><button className="icon-button" title="关闭" onClick={onClose}><X size={17} /></button></div>
    {children}
  </dialog>
}

function HostDialog({ host, hosts, resources, onClose, onDelete, onSave }: {
  host?: Host; hosts: Host[]; resources: Resources; onClose(): void; onDelete(host: Host): void; onSave(host: HostInput, secret?: Secret): Promise<void>
}) {
  const [draft, setDraft] = useState<HostInput>(host ?? newProfile)
  const [secret, setSecret] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const field = <K extends keyof HostInput,>(key: K, value: HostInput[K]) => setDraft(prev => ({ ...prev, [key]: value }))
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setSaving(true)
    setError('')
    try {
      await onSave({ ...draft, keyId: draft.auth === 'key' ? draft.keyId : undefined, proxyId: draft.jumpId ? undefined : draft.proxyId },
        secret ? draft.auth === 'key' ? { passphrase: secret } : { password: secret } : undefined)
    } catch (error) { setError(cleanError(error)); setSaving(false) }
  }
  return <Modal title={host ? '编辑 SSH 连接' : '新建 SSH 连接'} onClose={onClose}>
    <form onSubmit={submit}>
      <div className="form-grid">
        <label>名称<input autoFocus required value={draft.name} onChange={event => field('name', event.target.value)} placeholder="例如，开发服务器" /></label>
        <label>分组<input value={draft.group} onChange={event => field('group', event.target.value)} placeholder="未分组" /></label>
        <label>主机<input required value={draft.host} onChange={event => field('host', event.target.value)} placeholder="主机名或 IP" /></label>
        <label>端口<input required type="number" min={1} max={65535} value={draft.port || ''} onChange={event => field('port', Number(event.target.value))} /></label>
        <label>用户名<input required value={draft.username} onChange={event => field('username', event.target.value)} /></label>
        <label>认证方式<select value={draft.auth} onChange={event => { field('auth', event.target.value as HostInput['auth']); setSecret('') }}>
          <option value="password">密码</option><option value="key">SSH 私钥</option><option value="agent">SSH Agent</option>
        </select></label>
        {draft.auth === 'key' && resources.keys.length > 0 && <label className="wide-field">密钥管理<select value={draft.keyId ?? ''}
          onChange={event => { field('keyId', event.target.value || undefined); setSecret('') }}>
          <option value="">按文件选择</option>{resources.keys.map(key => <option key={key.id} value={key.id}>{key.name}</option>)}
        </select></label>}
        {draft.auth === 'key' && !draft.keyId && <label className="wide-field">本机私钥 <span className="path-picker">
          <input value={draft.keyPath ?? ''} readOnly placeholder="选择私钥文件" />
          <button className="muted-button" type="button" onClick={() => api().keyFile().then(path => path && field('keyPath', path)).catch(error => setError(cleanError(error)))}>选择</button>
        </span></label>}
        {draft.auth !== 'agent' && <label className="wide-field">{draft.auth === 'key' ? '保存私钥口令' : '保存密码'}
          <input type="password" value={secret} onChange={event => setSecret(event.target.value)} placeholder="可选，留空时保留已存设置" autoComplete="off" />
        </label>}
        <label>跳板机<select value={draft.jumpId ?? ''} onChange={event => field('jumpId', event.target.value || undefined)}>
          <option value="">直接连接</option>{hosts.filter(item => item.id !== host?.id && !item.jumpId).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        <label>代理服务器<select disabled={!!draft.jumpId} value={draft.jumpId ? '' : draft.proxyId ?? ''} onChange={event => field('proxyId', event.target.value || undefined)}>
          <option value="">无</option>{resources.proxies.map(proxy => <option key={proxy.id} value={proxy.id}>{proxy.name}</option>)}
        </select></label>
        <label className="wide-field">远程终端 Shell<select value={draft.shell ?? ''} onChange={event => field('shell', (event.target.value || undefined) as HostInput['shell'])}>
          <option value="">服务器默认</option>{['bash', 'zsh', 'fish', 'sh', 'ash'].map(shell => <option key={shell}>{shell}</option>)}
        </select></label>
      </div>
      {error && <p className="field-error" role="alert">{error}</p>}
      <div className="dialog-actions">
        {host && <button className="icon-button delete-profile" type="button" title="删除连接" onClick={() => onDelete(host)}><Trash2 size={17} /></button>}
        <button type="button" className="muted-button" onClick={onClose}>取消</button>
        <button className="accent-button" disabled={saving} type="submit">保存连接</button>
      </div>
    </form>
  </Modal>
}

function AuthDialog({ host, onClose, onConnect }: { host: Host; onClose(): void; onConnect(host: Host, secret?: Secret): void }) {
  const [value, setValue] = useState('')
  return <Modal title={`连接 ${host.name}`} onClose={onClose}>
    <form onSubmit={event => { event.preventDefault(); onConnect(host, value ? host.auth === 'key' ? { passphrase: value } : { password: value } : undefined) }}>
      <p className="mono muted">{host.username}@{host.host}:{host.port}</p>
      <label>{host.auth === 'key' ? '私钥口令' : 'SSH 密码'}<input autoFocus type="password" value={value}
        onChange={event => setValue(event.target.value)} placeholder="留空使用已保存的凭据" autoComplete="off" /></label>
      <div className="dialog-actions"><button type="button" className="muted-button" onClick={onClose}>取消</button>
        <button type="submit" className="accent-button"><Cable size={15} /> 连接</button></div>
    </form>
  </Modal>
}

function CommandDialog({ command, onClose, onSave, onRemove }: { command?: QuickCommand; onClose(): void; onSave(input: Omit<QuickCommand, 'id'> & { id?: string }): Promise<void>; onRemove(id: string): Promise<void> }) {
  const [name, setName] = useState(command?.name ?? '')
  const [body, setBody] = useState(command?.command ?? '')
  const [error, setError] = useState('')
  return <Modal title={command ? '编辑快捷命令' : '添加快捷命令'} onClose={onClose}>
    <form onSubmit={event => {
      event.preventDefault(); onSave({ id: command?.id, name, command: body }).catch(error => setError(cleanError(error)))
    }}>
      <label>名称<input required value={name} autoFocus onChange={event => setName(event.target.value)} /></label>
      <label>命令<textarea required value={body} onChange={event => setBody(event.target.value)} rows={4} /></label>
      {error && <p role="alert" className="field-error">{error}</p>}
      <div className="dialog-actions">{command && <button className="icon-button delete-profile" type="button" title="删除快捷命令"
        onClick={() => onRemove(command.id).catch(error => setError(cleanError(error)))}><Trash2 size={17} /></button>}
        <button type="button" className="muted-button" onClick={onClose}>取消</button><button className="accent-button" type="submit">保存</button></div>
    </form>
  </Modal>
}

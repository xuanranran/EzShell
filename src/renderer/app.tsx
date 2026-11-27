import { lazy, Suspense, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Cable, Check, CircleHelp, Cloud, Download, FolderOpen, HardDrive, Keyboard, KeyRound, LayoutGrid, Minimize2, Plus, Search, Settings2, ShieldAlert, TerminalSquare, Trash2, X } from 'lucide-react'
import { localShellSchema, shellLabels, type DesktopApi, type Host, type HostInput, type HostTrust, type ImportedTheme, type ImportSource, type LocalShell, type QuickCommand, type Resources, type Secret, type TermiusHost, type TermiusView, type Transfer, type Workspace } from '../shared/api'
import { TerminalPane, cleanError, type Tab, type TermControl } from './terminal'
import { importedColors, themes } from './themes'
import { Inspector, type FileOpen } from './inspector'
import { DiagnosticView, HostMonitor, SystemView, diagnosticTitles, useHostStats, type DiagnosticPane } from './host-monitor'
import { ResourcesDialog } from './resources'
import { TermiusDialog } from './termius'
import { ConnectionManager, QuickConnect, type QuickConnection } from './connections'
import { CommandBar, workbenchFocused, type CommandBarControl } from './command-bar'
import { LocalFiles, TraceDialog, TransferTools } from './desktop-files'
import { Files } from './file-browser'
import { loadBindings, mouseActions, readMouseAction, readShortcut, ShortcutDialog, tabShortcutNumber, type MouseAction } from './terminal-input'

declare global { interface Window { workbench: DesktopApi } }

type DialogState =
  | { kind: 'host'; host?: Host; group?: string }
  | { kind: 'auth'; host: Host; replace?: Tab; keepOpen?: boolean }
  | { kind: 'command'; command?: QuickCommand }
  | { kind: 'cloud' }
  | { kind: 'termius' }
  | { kind: 'import' }
  | { kind: 'connections' }
  | { kind: 'shortcuts' }
  | { kind: 'settings' }
  | { kind: 'localFiles' | 'downloadFolder' }
  | { kind: 'remoteFiles'; id: string }
  | { kind: 'trace'; host: string }
  | { kind: 'resources'; mode: 'keys' | 'proxies' }
  | { kind: 'delete'; host: Host }

const blankWorkspace: Workspace = { hosts: [], commands: [], history: [] }
const blankResources: Resources = { keys: [], proxies: [] }
const newProfile: HostInput = { name: '', host: '', port: 22, username: '', group: '', auth: 'password' }
const api = () => window.workbench
const TextEditor = lazy(() => import('./code-editor'))
type QuickPage = { id: string; kind: 'quick' }
type DiagnosticPage = { id: string; kind: 'diagnostic'; sessionId: string; pane: DiagnosticPane; processOrder?: 'cpu' | 'memoryKiB' }
type Page = QuickPage | DiagnosticPage | Tab
const isTerminal = (page: Page): page is Tab => !('kind' in page)
const quickPage = (): QuickPage => ({ id: crypto.randomUUID(), kind: 'quick' })
const termiusKey = (account: string, id: string) => JSON.stringify(['termius', account.toLowerCase(), id])
const recentId = (tab: Tab) => tab.hostId ?? (tab.termiusAccount && tab.termiusHostId ? termiusKey(tab.termiusAccount, tab.termiusHostId) : undefined)
function readRecent(): string[] | undefined {
  try {
    const recent: unknown = JSON.parse(localStorage.getItem('recent-connections') ?? 'null')
    if (Array.isArray(recent)) return recent.filter((id): id is string => typeof id === 'string').slice(0, 12)
  } catch { /* Older or malformed settings fall back to saved connections. */ }
}

export function App() {
  const [workspace, setWorkspace] = useState(blankWorkspace)
  const [resources, setResources] = useState(blankResources)
  const [pages, setPages] = useState<Page[]>(() => [quickPage()])
  const [active, setActive] = useState<string>()
  const [recent, setRecent] = useState(readRecent)
  const recorded = useRef(new Set<string>())
  const [termius, setTermius] = useState<TermiusView>()
  const [sources, setSources] = useState<ImportSource[]>()
  const [dialog, setDialog] = useState<DialogState>()
  const [trustRequests, setTrustRequests] = useState<HostTrust[]>([])
  const [toolsOpen, setToolsOpen] = useState(false)
  const [downloadFolder, setDownloadFolder] = useState('')
  const [transfers, setTransfers] = useState<Transfer[]>([])
  const [notice, setNotice] = useState<{ type: 'error' | 'success'; text: string }>()
  const [input, setInput] = useState('')
  const [search, setSearch] = useState(false)
  const [inspector, setInspector] = useState(true)
  const [fullscreen, setFullscreen] = useState(false)
  const [bindings, setBindings] = useState(loadBindings)
  const [middle, setMiddle] = useState<MouseAction>(() => readMouseAction('terminal-middle', 'paste'))
  const [right, setRight] = useState<MouseAction>(() => readMouseAction('terminal-right', 'menu'))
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
  const composer = useRef<CommandBarControl>(null)
  const commandGesture = useRef<{ pressed?: string; previousCtrl?: number; tabId?: string }>({})
  const tabs = pages.filter(isTerminal)
  const selectedPage = pages.find(item => item.id === active) ?? pages[0]
  const tab = isTerminal(selectedPage) ? selectedPage : undefined
  const diagnostic = !isTerminal(selectedPage) && selectedPage.kind === 'diagnostic' ? selectedPage : undefined
  const owner = diagnostic ? tabs.find(item => item.id === diagnostic.sessionId) : tab
  const sshTab = owner?.address && owner.status === 'ready' ? owner : undefined
  const fileSession = dialog?.kind === 'remoteFiles' ? tabs.find(tab => tab.id === dialog.id && tab.status === 'ready') : undefined
  const monitor = useHostStats(sshTab?.id)
  const control = (id: string) => terms.current.get(id)
  const message = (error: unknown) => setNotice({ type: 'error', text: cleanError(error) })
  const refresh = () => api().workspace().then(setWorkspace)
  const detect = () => api().findFinalShell().then(setSources).catch(error => { setSources([]); message(error) })

  useEffect(() => {
    if (!window.workbench) return
    void refresh().catch(message)
    void api().resources().then(setResources).catch(message)
    void api().localShells().then(setShells).catch(message)
    void api().finalShellThemes().then(setInstalledThemes).catch(message)
    void api().downloadFolder().then(setDownloadFolder).catch(message)
    void detect()
    let updated = false
    const unsubscribeTermius = api().onTermius(view => { updated = true; setTermius(view) })
    const unsubscribeTransfer = api().onTransfer(event => setTransfers(previous => {
      const index = previous.findIndex(item => item.id === event.id)
      return index < 0 ? [event, ...previous].slice(0, 100) : previous.map(item => item.id === event.id ? event : item)
    }))
    const unsubscribeTrust = api().onHostTrust(request => setTrustRequests(previous => [...previous, request]))
    const unsubscribeTrustClosed = api().onHostTrustClosed(id => setTrustRequests(previous => previous.filter(item => item.id !== id)))
    void api().termiusView().then(view => { if (!updated) setTermius(view) }).catch(message)
    const unsubscribeSession = api().onSession(event => {
      if (event.kind === 'output') {
        control(event.id)?.write(event.data)
      } else if (event.kind === 'status') {
        setPages(items => items.map(item => isTerminal(item) && item.id === event.id ?
          { ...item, status: event.status, secret: undefined, rememberSecret: undefined } : item))
        if (event.message) message(event.message)
      }
    })
    return () => { updated = true; unsubscribeTermius(); unsubscribeSession(); unsubscribeTransfer(); unsubscribeTrust(); unsubscribeTrustClosed() }
  }, [])
  useEffect(() => {
    const open = pages.filter(isTerminal)
    const newlyConnected = open.filter(item => item.status === 'ready' && recentId(item) && !recorded.current.has(item.id))
    recorded.current = new Set(open.filter(item => recorded.current.has(item.id) || newlyConnected.includes(item)).map(item => item.id))
    if (newlyConnected.length) setRecent(previous => [...new Set([...newlyConnected.map(item => recentId(item)!).reverse(), ...(previous ?? [])])].slice(0, 12))
  }, [pages])
  useEffect(() => { if (recent) localStorage.setItem('recent-connections', JSON.stringify(recent)) }, [recent])
  useEffect(() => {
    if (!toolsOpen) return
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Element && !event.target.closest('.transfer-launcher')) setToolsOpen(false)
    }
    window.addEventListener('pointerdown', closeOutside)
    return () => window.removeEventListener('pointerdown', closeOutside)
  }, [toolsOpen])
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(undefined), notice.type === 'error' ? 7500 : 4000)
    return () => clearTimeout(timer)
  }, [notice])
  const quickIndex = new Map<string, QuickConnection>(workspace.hosts.map(host => [host.id, { host, source: 'local' }]))
  if (termius?.email) for (const host of termius.hosts) {
    quickIndex.set(termiusKey(termius.email, host.id), { host, source: 'termius' })
  }
  const quickHosts = (recent ?? workspace.hosts.map(host => host.id)).flatMap(id => quickIndex.get(id) ?? []).slice(0, 12)

  function selectTab(id: string) {
    setActive(id)
    setSearch(false)
  }

  function addTab(next: Tab, replace?: Tab, keepOpen = false) {
    setPages(items => replace ? items.flatMap(item => item.id === replace.id ? [next] :
      !isTerminal(item) && item.kind === 'diagnostic' && item.sessionId === replace.id ? [] : [item]) : [...items, next])
    if (replace) setCwd(current => { const next = { ...current }; delete next[replace.id]; return next })
    selectTab(next.id)
    setDialog(keepOpen ? { kind: 'connections' } : undefined)
  }

  function create(host?: Host, secret?: Secret, replace?: Tab, keepOpen = false, rememberSecret = false) {
    const shell = replace?.localShell ?? localShell
    addTab({ id: crypto.randomUUID(), title: host?.name ?? (shell === 'default' ? '本地终端' : shellLabels[shell]), hostId: host?.id,
      detail: host ? `${host.username}@${host.host}` : shellLabels[shell], address: host?.host, viaRelay: !!(host?.jumpId || host?.proxyId),
      localShell: host ? undefined : shell, secret, rememberSecret, status: 'opening' }, replace, keepOpen)
  }

  function connectTermius(host: TermiusHost, keepOpen = false) {
    addTab({ id: crypto.randomUUID(), title: host.name, termiusHostId: host.id, termiusAccount: termius?.email, address: host.host,
      detail: `${host.username}@${host.host}`, status: 'opening' }, undefined, keepOpen)
  }

  function connect(host: Host, keepOpen = false) {
    if (host.auth === 'key' && !host.keyId && !host.keyPath) { setDialog({ kind: 'host', host }); return }
    if (host.auth !== 'password') { create(host, undefined, undefined, keepOpen); return }
    void api().hasHostSecret(host.id).then(saved => {
      if (saved) create(host, undefined, undefined, keepOpen)
      else setDialog({ kind: 'auth', host, keepOpen })
    }).catch(message)
  }

  function openDiagnostic(pane: DiagnosticPane, processOrder?: DiagnosticPage['processOrder']) {
    if (!sshTab) return
    const id = `${sshTab.id}:${pane}`
    setPages(items => {
      const existing = items.find(item => item.id === id)
      if (!existing) return [...items, { id, kind: 'diagnostic', sessionId: sshTab.id, pane, processOrder }]
      return items.map(item => item.id === id && !isTerminal(item) && item.kind === 'diagnostic' ? { ...item, processOrder } : item)
    })
    selectTab(id)
  }

  function newQuickPage() {
    const next = quickPage()
    setPages(items => [...items, next])
    selectTab(next.id)
  }

  function reconnect(session: Tab) {
    if (session.status !== 'closed' && session.status !== 'error') return
    if (session.termiusHostId) {
      if (!termius?.email || termius.email.toLowerCase() !== session.termiusAccount?.toLowerCase()) {
        message('请先登录创建此会话的 Termius 账号。'); return
      }
      addTab({ ...session, id: crypto.randomUUID(), status: 'opening' }, session); return
    }
    if (!session.hostId) { create(undefined, undefined, session); return }
    const host = workspace.hosts.find(item => item.id === session.hostId)
    if (!host) { message('该连接已从连接管理中移除。'); return }
    if (host.auth === 'agent') create(host, undefined, session)
    else setDialog({ kind: 'auth', host, replace: session })
  }

  const toggleFullScreen = () => { void api().toggleFullScreen().then(setFullscreen).catch(message) }

  useEffect(() => {
    const resetGesture = () => { commandGesture.current = {} }
    const eligible = (event: KeyboardEvent) => workbenchFocused() && !event.isComposing && !event.getModifierState('AltGraph') &&
      !dialog && !editing && !document.querySelector('dialog[open]')
    const inCommandArea = (event: KeyboardEvent) => !!tab && (event.target === document.body ||
      (event.target instanceof HTMLElement && !!event.target.closest('.terminal-mount, .composer')))

    function onKey(event: KeyboardEvent) {
      if (!eligible(event)) { resetGesture(); return }
      const modifier = event.code === 'AltLeft' || event.code === 'AltRight' || event.code === 'ControlLeft' || event.code === 'ControlRight'
      if (modifier && inCommandArea(event) && !event.shiftKey && !event.metaKey && !(event.ctrlKey && event.altKey)) {
        if (event.altKey) event.preventDefault()
        if (!event.repeat) {
          const gesture = commandGesture.current
          commandGesture.current = { pressed: gesture.pressed ? undefined : event.code, tabId: tab?.id,
            previousCtrl: event.ctrlKey && gesture.tabId === tab?.id ? gesture.previousCtrl : undefined }
        }
        return
      }
      resetGesture()
      const target = event.target instanceof HTMLElement ? event.target : undefined
      const inTerminal = target?.closest('.terminal-pane') || target === document.body
      const shortcut = readShortcut(event, bindings)
      const digit = tabShortcutNumber(event)
      if (digit && pages[Number(digit) - 1]) {
        event.preventDefault(); event.stopPropagation()
        if (!event.repeat) selectTab(pages[Number(digit) - 1].id)
        return
      }
      if (!shortcut || (shortcut === 'reconnect' && (!tab || !inTerminal || !['closed', 'error'].includes(tab.status)))) return
      if ((shortcut === 'copy' || shortcut === 'paste') && (!tab || !inTerminal)) return
      if (shortcut === 'find' && !tab) return
      event.preventDefault(); event.stopPropagation()
      if (event.repeat) return
      if (shortcut === 'connections') setDialog({ kind: 'connections' })
      else if (shortcut === 'fullscreen') toggleFullScreen()
      else if (shortcut === 'previous' || shortcut === 'next') {
        const index = pages.indexOf(selectedPage)
        selectTab(pages[(index + pages.length + (shortcut === 'next' ? 1 : -1)) % pages.length].id)
      } else if (shortcut === 'close') close(selectedPage.id)
      else if (tab) {
        if (shortcut === 'reconnect') reconnect(tab)
        else if (shortcut === 'find') setSearch(value => !value)
        else void control(tab.id)?.[shortcut]().catch(message)
      }
    }
    function onKeyUp(event: KeyboardEvent) {
      const gesture = commandGesture.current
      if (event.code !== gesture.pressed) return
      resetGesture()
      if (!eligible(event) || !inCommandArea(event) || gesture.tabId !== tab?.id ||
        event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return
      if (event.code.startsWith('Alt')) {
        event.preventDefault()
        composer.current?.toggleHistory()
      } else {
        const now = performance.now()
        if (gesture.previousCtrl !== undefined && now - gesture.previousCtrl <= 400) composer.current?.toggleFocus()
        else commandGesture.current = { previousCtrl: now, tabId: tab?.id }
      }
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('keyup', onKeyUp, true)
    window.addEventListener('blur', resetGesture)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('keyup', onKeyUp, true)
      window.removeEventListener('blur', resetGesture)
    }
  })

  function close(id: string) {
    const index = pages.findIndex(item => item.id === id)
    if (index === -1) return
    const closing = pages[index]
    const terminal = isTerminal(closing)
    if (terminal) void api().closeSession(id).catch(message)
    const remaining = pages.filter(item => item.id !== id &&
      !(terminal && !isTerminal(item) && item.kind === 'diagnostic' && item.sessionId === id))
    if (!remaining.length) remaining.push(quickPage())
    setPages(remaining)
    if (!remaining.includes(selectedPage)) {
      const source = !terminal && closing.kind === 'diagnostic' ? closing.sessionId : undefined
      setActive(remaining.find(item => item.id === source)?.id ?? remaining[Math.min(remaining.length - 1, Math.max(0, index - 1))].id)
      setSearch(false)
    }
    if (!terminal) return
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
    setNotice({ type: 'success', text: `已导入 ${result.added} 个连接，跳过 ${result.skipped} 项。${result.needsCredential ?
      ` ${result.needsCredential} 个连接需在首次连接时补充凭据。` : ''}` })
  }

  function sendCommand(command: string, returnFocus = true) {
    if (!tab || tab.status !== 'ready' || !command.trim()) return
    api().sessionData(tab.id, command + '\r')
    void api().recordCommand(command).then(refresh).catch(message)
    setInput('')
    if (returnFocus) control(tab.id)?.focus()
  }

  return <div className={fullscreen ? 'app terminal-fullscreen' : 'app'}>
    <header className="titlebar">
      <div className="brand"><span className="brand-mark"><TerminalSquare size={19} /></span><strong>Shell Workbench</strong></div>
      <div className="title-actions">
        <button className="text-button" onClick={() => setDialog({ kind: 'cloud' })}><Cloud size={16} /> FinalShell 云同步</button>
        <button className="text-button" onClick={() => setDialog({ kind: 'termius' })}><Cloud size={16} /> Termius</button>
        <button className="icon-button" title="工作台设置" onClick={() => setDialog({ kind: 'settings' })}><Settings2 size={17} /></button>
      </div>
    </header>
    <main className="workspace">
      <aside className="sidebar" aria-label="主机侧栏">
        {sshTab ? <HostMonitor key={sshTab.id} id={sshTab.id} address={sshTab.address!} selected={diagnostic?.pane} onOpen={openDiagnostic} onProblem={message} monitor={monitor} /> :
          <div className="monitor-idle"><p className="monitor-note">连接 SSH 后显示主机指标。</p></div>}
      </aside>
      <section ref={primary} className="primary" aria-label="终端工作区">
        <div className="tab-row">
          <button className="icon-button connection-launcher" title="连接管理" aria-label="连接管理" aria-haspopup="dialog"
            onClick={() => setDialog({ kind: 'connections' })}><FolderOpen size={19} /></button>
          <div className="tabs" role="tablist" aria-label="会话">
            {pages.map((item, index) => {
              const title = isTerminal(item) ? item.title : item.kind === 'quick' ? '快速连接' :
                `${diagnosticTitles[item.pane]} · ${tabs.find(session => session.id === item.sessionId)?.title ?? 'SSH'}`
              return <div key={item.id} className={selectedPage.id === item.id ? 'session-tab current' : 'session-tab'}>
                <button role="tab" aria-selected={selectedPage.id === item.id} title={title} onClick={() => selectTab(item.id)}>
                  {isTerminal(item) && <span className={'session-dot ' + item.status} />}<span className="tab-number" aria-hidden="true">{index + 1}</span><span className="tab-label">{title}</span>
                </button>
                <button className="icon-button" title={`关闭 ${title}`} onClick={() => close(item.id)}><X size={13} /></button>
              </div>
            })}
          </div>
          <button className="icon-button" title="新建标签页" onClick={newQuickPage}><Plus size={17} /></button>
          {tab && <button className="icon-button" title="搜索终端" onClick={() => setSearch(value => !value)}><Search size={15} /></button>}
          {fullscreen && <button className="icon-button" title="退出全屏" onClick={toggleFullScreen}><Minimize2 size={15} /></button>}
          <button className={inspector ? 'icon-button toggled' : 'icon-button'} title="切换工具面板" aria-pressed={inspector}
            onClick={() => setInspector(value => !value)}><HardDrive size={16} /></button>
          <button className="icon-button" title="本地文件管理器" onClick={() => { setToolsOpen(false); setDialog({ kind: 'localFiles' }) }}><FolderOpen size={16} /></button>
          <button className="icon-button" title="终端文件管理器" disabled={!sshTab} onClick={() => {
            if (sshTab) { setToolsOpen(false); setDialog({ kind: 'remoteFiles', id: sshTab.id }) }
          }}><HardDrive size={15} /></button>
          <div className="transfer-launcher">
            <button className={toolsOpen ? 'icon-button toggled' : 'icon-button'} title="诊断与传输" aria-expanded={toolsOpen}
              onClick={() => setToolsOpen(value => !value)}><LayoutGrid size={16} /></button>
            {toolsOpen && <TransferTools address={sshTab?.address ?? owner?.address} sessionId={sshTab?.id} folder={downloadFolder}
              transfers={transfers} onProblem={message} onFolder={() => { setToolsOpen(false); setDialog({ kind: 'downloadFolder' }) }}
              onTrace={host => { setToolsOpen(false); setDialog({ kind: 'trace', host }) }}
              onDiagnostic={kind => { setToolsOpen(false); openDiagnostic(kind) }}
              onProxy={() => { setToolsOpen(false); setDialog({ kind: 'resources', mode: 'proxies' }) }} />}
          </div>
        </div>
        <div className="terminal-area">
          {!tab && !diagnostic && <QuickConnect hosts={quickHosts} sources={sources}
            onOpen={entry => entry.source === 'termius' ? connectTermius(entry.host as TermiusHost) : connect(entry.host as Host)} onClear={() => setRecent([])}
            onManage={() => setDialog({ kind: 'connections' })} onLocal={() => create()} onImport={() => setDialog({ kind: 'import' })} />}
          {tabs.map(item => <TerminalPane key={item.id} ref={instance => {
            if (instance) terms.current.set(item.id, instance); else terms.current.delete(item.id)
          }} tab={item} active={selectedPage.id === item.id} theme={terminalTheme} size={size} search={search}
          middle={middle} right={right} onFind={() => setSearch(true)} onReconnect={() => reconnect(item)}
          onSearchClose={() => { setSearch(false); control(item.id)?.focus() }}
          onCwd={path => setCwd(current => ({ ...current, [item.id]: path }))} onError={message} />)}
          {diagnostic?.pane === 'system' && (sshTab ? <SystemView monitor={monitor} /> : <p className="diagnostic-closed">此 SSH 会话已断开。</p>)}
          {pages.flatMap(page => {
            if (isTerminal(page) || page.kind !== 'diagnostic' || page.pane === 'system') return []
            const session = tabs.find(item => item.id === page.sessionId)
            return <div className="diagnostic-page" key={page.id} hidden={selectedPage.id !== page.id}>
              <DiagnosticView id={page.sessionId} kind={page.pane} address={session?.address} viaRelay={session?.viaRelay}
                disconnected={session?.status !== 'ready'} processOrder={page.processOrder} />
            </div>
          })}
        </div>
        {tab && <CommandBar key={tab.id} ref={composer} tab={tab} cwd={cwd[tab.id]} value={input} onChange={setInput} onSend={sendCommand}
          history={workspace.history} quick={workspace.commands} onTerminalFocus={() => control(tab.id)?.focus()}
          onCopy={() => { void control(tab.id)?.copy().catch(message) }} onPaste={() => { void control(tab.id)?.paste().catch(message) }}
          onFind={() => setSearch(value => !value)} onSettings={() => setDialog({ kind: 'settings' })} onBottom={() => control(tab.id)?.scrollToBottom()}
          onFullscreen={toggleFullScreen} fullscreen={fullscreen} searching={search} />}
        {inspector && owner && <>
          <div className="dock-handle" hidden={!tab} role="separator" aria-label="调整工具面板高度" aria-orientation="horizontal"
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
          <div className="tool-dock" hidden={!tab} style={{ height: `${dockHeight}%` }}>
            <Inspector tab={owner} cwd={cwd[owner.id]} commands={workspace.commands} history={workspace.history}
              onProblem={message} onRun={sendCommand} onFill={setInput} onEdit={setEditing}
              onCommand={command => setDialog({ kind: 'command', command })} />
          </div>
        </>}
      </section>
    </main>
    <footer className="statusbar">
      <span className={'session-dot ' + (owner?.status ?? '')} /><span>{owner ? statusLabel(owner.status) : '就绪'}</span>
      {owner && <span className="status-detail">{owner.detail}</span>}
      <span className="status-spacer" />
      <span>UTF-8</span><span className="status-separator" /><span>Shell Workbench</span>
    </footer>
    {notice && <button role="status" className={'toast ' + notice.type} onClick={() => setNotice(undefined)}>
      {notice.type === 'success' ? <Check size={17} /> : <CircleHelp size={17} />}<span>{notice.text}</span><X size={15} />
    </button>}
    {dialog?.kind === 'host' && <HostDialog host={dialog.host} group={dialog.group} hosts={workspace.hosts} resources={resources} onClose={() => setDialog(undefined)}
      onDelete={host => setDialog({ kind: 'delete', host })} onSave={async (host, secret) => {
        await api().saveHost(host, secret); await refresh(); setDialog(undefined)
      }} />}
    {dialog?.kind === 'auth' && <AuthDialog host={dialog.host} onClose={() => setDialog(dialog.keepOpen ? { kind: 'connections' } : undefined)}
      allowSaved={!!dialog.replace} onConnect={(host, secret, remember) => create(host, secret, dialog.replace, dialog.keepOpen, remember)} />}
    {dialog?.kind === 'command' && <CommandDialog command={dialog.command} onClose={() => setDialog(undefined)}
      onSave={async input => { await api().saveCommand(input); await refresh(); setDialog(undefined) }}
      onRemove={async id => { await api().removeCommand(id); await refresh(); setDialog(undefined) }} />}
    {dialog?.kind === 'connections' && <ConnectionManager hosts={workspace.hosts} termius={termius} sources={sources}
      onClose={() => setDialog(undefined)} onNew={group => setDialog({ kind: 'host', group })} onEdit={host => setDialog({ kind: 'host', host })}
      onImport={() => setDialog({ kind: 'import' })}
      onChanged={refresh} onTrace={host => setDialog({ kind: 'trace', host })}
      onLocal={connect} onTermius={connectTermius} onVault={() => setDialog({ kind: 'termius' })} />}
    {dialog?.kind === 'import' && <ImportDialog onClose={() => setDialog(undefined)} onImport={importProfiles}
      sources={sources} onDetect={detect} />}
    {dialog?.kind === 'trace' && <TraceDialog key={dialog.host} host={dialog.host} onClose={() => setDialog(undefined)} />}
    {dialog?.kind === 'localFiles' && <LocalFiles mode="browse" onClose={() => setDialog(undefined)} />}
    {dialog?.kind === 'downloadFolder' && <LocalFiles mode="folder" initial={downloadFolder} onClose={() => setDialog(undefined)}
      onChoose={async ([folder]) => setDownloadFolder(await api().setDownloadFolder(folder))} />}
    {dialog?.kind === 'remoteFiles' && <Modal wide className="remote-file-dialog" title={fileSession ? `终端文件管理器 · ${fileSession.title}` : '终端文件管理器'}
      onClose={() => setDialog(undefined)}>
      {fileSession ? <Files key={fileSession.id} id={fileSession.id} cwd={cwd[fileSession.id]} onProblem={message} onEdit={setEditing} /> :
        <p>该 SSH 会话已断开。</p>}
    </Modal>}
    {dialog?.kind === 'termius' && <TermiusDialog hosts={workspace.hosts} resources={resources} onClose={() => setDialog(undefined)} onConnect={connectTermius}
      onCopied={() => Promise.all([refresh(), api().resources().then(setResources)])} />}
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
        {([["鼠标中键", 'terminal-middle', middle, setMiddle], ["鼠标右键", 'terminal-right', right, setRight]] as const).map(([label, key, value, change]) =>
          <label key={key}>{label}<select value={value} onChange={event => {
            const next = event.target.value as MouseAction; change(next); localStorage.setItem(key, next)
          }}>{Object.entries(mouseActions).map(([action, text]) => <option key={action} value={action}>{text}</option>)}</select></label>)}
      </div>
      <div className="settings-resources">
        <button className="muted-button" onClick={() => setDialog({ kind: 'shortcuts' })}><Keyboard size={15} /> 快捷键</button>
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
    {dialog?.kind === 'shortcuts' && <ShortcutDialog bindings={bindings} onClose={() => setDialog({ kind: 'settings' })}
      onChange={value => { setBindings(value); localStorage.setItem('terminal-shortcuts', JSON.stringify(value)) }} />}
    {dialog?.kind === 'resources' && <ResourcesDialog key={dialog.mode} mode={dialog.mode} resources={resources}
      onClose={() => setDialog({ kind: 'settings' })} onChange={() => api().resources().then(setResources)} />}
    {editing && <Suspense fallback={null}><TextEditor key={`${editing.id}:${editing.path}`} file={editing} onClose={() => setEditing(undefined)} /></Suspense>}
    {trustRequests[0] && <TrustDialog key={trustRequests[0].id} request={trustRequests[0]}
      onAnswer={answer => void api().answerHostTrust(trustRequests[0].id, answer).catch(message)} />}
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
function ImportDialog({ onClose, onImport, sources, onDetect }: {
  sources?: ImportSource[]; onDetect(): Promise<void>
  onClose(): void; onImport(kind: 'folder' | 'backup', path?: string): Promise<void>
}) {
  const [selected, setSelected] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const selectedSource = sources?.find(source => source.path === selected)?.path ?? sources?.[0]?.path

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
            <input name="import-source" type="radio" checked={selectedSource === source.path} onChange={() => setSelected(source.path)} />
            <span><strong>{source.hosts} 个 SSH 连接</strong><code>{source.path}</code></span>
          </label>)}
        </fieldset>}
      {error && <p className="field-error" role="alert">{error}</p>}
    </div>
    <div className="dialog-actions">
      <button className="muted-button" disabled={busy} onClick={() => void onDetect()}>重新检测</button>
      <button className="muted-button" disabled={busy} onClick={() => void run('folder')}>浏览目录</button>
      <button className="muted-button" disabled={busy} onClick={() => void run('backup')}>打开备份</button>
      {selectedSource && <button className="accent-button" disabled={busy} onClick={() => void run('folder', selectedSource)}>
        <FolderOpen size={15} />{busy ? '正在导入…' : '导入检测到的连接'}</button>}
    </div>
  </Modal>
}

function statusLabel(status: Tab['status']) {
  return { opening: '连接中', ready: '已连接', closed: '已结束', error: '连接失败' }[status]
}

export function Modal({ title, onClose, children, wide, className }: { title: string; onClose(): void; children: ReactNode; wide?: boolean; className?: string }) {
  const element = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = element.current
    dialog?.showModal()
    dialog?.querySelector<HTMLElement>('[data-initial-focus]')?.focus()
  }, [])
  return <dialog ref={element} className={['modal', wide && 'wide', className].filter(Boolean).join(' ')} onCancel={event => { event.preventDefault(); onClose() }}>
    <div className="modal-title"><h2>{title}</h2><button className="icon-button" title="关闭" onClick={onClose}><X size={17} /></button></div>
    {children}
  </dialog>
}

function HostDialog({ host, group, hosts, resources, onClose, onDelete, onSave }: {
  host?: Host; group?: string; hosts: Host[]; resources: Resources; onClose(): void; onDelete(host: Host): void; onSave(host: HostInput, secret?: Secret): Promise<void>
}) {
  const [draft, setDraft] = useState<HostInput>(host ?? { ...newProfile, group: group ?? '' })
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

function AuthDialog({ host, allowSaved, onClose, onConnect }: { host: Host; allowSaved: boolean; onClose(): void; onConnect(host: Host, secret?: Secret, remember?: boolean): void }) {
  const [value, setValue] = useState('')
  const [remember, setRemember] = useState(true)
  const [saved, setSaved] = useState(false)
  useEffect(() => {
    if (!allowSaved) return
    let active = true
    void api().hasHostSecret(host.id).then(value => { if (active) setSaved(value) }, () => {})
    return () => { active = false }
  }, [allowSaved, host.id])
  return <Modal title={`连接 ${host.name}`} onClose={onClose}>
    <form onSubmit={event => {
      event.preventDefault()
      onConnect(host, value ? host.auth === 'key' ? { passphrase: value } : { password: value } : undefined, remember && !!value)
    }}>
      <p className="mono muted">{host.username}@{host.host}:{host.port}</p>
      <label>{host.auth === 'key' ? '私钥口令' : 'SSH 密码'}<input data-initial-focus type="password" value={value}
        required={host.auth === 'password' && !saved} onChange={event => setValue(event.target.value)}
        placeholder={saved ? '留空使用本机已保存的凭据' : host.auth === 'key' ? '如私钥已加密，请输入口令' : '输入此连接的 SSH 密码'} autoComplete="off" /></label>
      <label className="remember-host"><input type="checkbox" checked={remember} onChange={event => setRemember(event.target.checked)} />
        连接成功后加密保存到本机</label>
      <div className="dialog-actions"><button type="button" className="muted-button" onClick={onClose}>取消</button>
        <button type="submit" className="accent-button"><Cable size={15} /> 连接</button></div>
    </form>
  </Modal>
}

function TrustDialog({ request, onAnswer }: { request: HostTrust; onAnswer(value: boolean): void }) {
  const changed = request.previous.length > 0
  return <Modal title="SSH 主机指纹" className="trust-dialog" onClose={() => onAnswer(false)}>
    <div className="trust-intro"><ShieldAlert size={22} /><div>
      <strong>{changed ? `${request.address} 的主机指纹已变化` : `首次连接 ${request.address}`}</strong>
      <p>请通过可信途径核对服务器指纹。确认后，信任记录保存在本机。</p>
    </div></div>
    {changed && <div className="trust-key"><strong>此前信任的指纹</strong>
      {request.previous.map(fingerprint => <code key={fingerprint}>{fingerprint}</code>)}</div>}
    <div className="trust-key"><strong>服务器当前提供的指纹{request.algorithm ? ` · ${request.algorithm}` : ''}</strong>
      <code>{request.fingerprint}</code></div>
    <div className="dialog-actions">
      <button data-initial-focus type="button" className="muted-button" onClick={() => onAnswer(false)}>取消</button>
      <button type="button" className="accent-button" onClick={() => onAnswer(true)}>{changed ? '更新本机信任并连接' : '信任并连接'}</button>
    </div>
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

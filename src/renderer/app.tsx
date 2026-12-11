import { t as uiText,useLocale as useUiLanguage } from './ui-preferences';
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { ArrowUpCircle, Cable, Check, CircleHelp, Cloud, Download, FolderOpen, HardDrive, Keyboard, KeyRound, LayoutGrid, Minimize2, Plus, Search, Settings2, ShieldAlert, Trash2, X } from 'lucide-react'
import { localShellSchema, shellLabels, type AppUpdate, type DesktopApi, type Host, type HostInput, type HostTrust, type ImportedTheme, type ImportResult, type ImportSource, type LibraryView, type LocalShell, type QuickCommand, type Resources, type Secret, type TermiusHost, type TermiusView, type Transfer, type Workspace } from '../shared/api'
import { TerminalPane, cleanError, type Tab, type TermControl } from './terminal'
import { importedColors, themes } from './themes'
import { Inspector } from './inspector'
import { DiagnosticView, HostMonitor, diagnosticTitles, type DiagnosticPane } from './host-monitor'
import { UpdateNotes } from './update-notes'
import { ResourcesDialog } from './resources'
import { TermiusDialog, TermiusHostEditor, type TermiusTransfer } from './termius'
import { GitHubSyncDialog, useGitHubSyncPreferences } from './github-sync'
import { CloudSyncDialog, FinalShellDialog } from './cloud-sync'
import { ConnectionManager, QuickConnect, type ConnectionClipboard, type QuickConnection } from './connections'
import { CommandBar, workbenchFocused, type CommandBarControl } from './command-bar'
import { LocalFiles, SpeedTestDialog, TraceDialog, TransferTools, type ToolboxTarget } from './desktop-files'
import { Files } from './file-browser'
import { SettingsPages,type SettingsSection } from './settings-pages'
import { useAppearance,useLocale,setAppearance,setLanguage } from './ui-preferences'
import { loadBindings, mouseActions, readMouseAction, readShortcut, ShortcutDialog, tabShortcutNumber, type MouseAction } from './terminal-input'

declare global { interface Window { workbench: DesktopApi } }

type DialogState = (
  | { kind: 'host'; host?: Host; group?: string }
  | { kind: 'auth'; host: Host; replace?: ConnectionSlot; keepOpen?: boolean }
  | { kind: 'command'; command?: QuickCommand }
  | { kind: 'cloud' }
  | { kind: 'githubSync' }
  | { kind: 'sync' }
  | { kind: 'termius'; transfer?: TermiusTransfer; clipboard?: ConnectionClipboard }
  | { kind: 'termiusHost'; id: string; email: string }
  | { kind: 'import' | 'importText'; group?: string }
  | { kind: 'connections' }
  | { kind: 'shortcuts' }
  | { kind: 'settings' }
  | { kind: 'updates'; fromSettings?: true }
  | { kind: 'localFiles' | 'downloadFolder' }
  | { kind: 'remoteFiles'; id: string }
  | { kind: 'trace'; host: string }
  | { kind: 'speedTest'; sessionId: string; address: string }
  | { kind: 'resources'; mode: 'keys' | 'proxies' }
  | { kind: 'delete'; host: Host }
) & { fromManager?: boolean; fromSync?: boolean }

const blankWorkspace: Workspace = { hosts: [], commands: [], history: [] }
const blankResources: Resources = { keys: [], proxies: [] }
const newProfile: HostInput = { name: '', host: '', port: 22, username: '', group: '', auth: 'password' }
const api = () => window.workbench
const logo = new URL('./assets/ezshell.png', import.meta.url).href
type QuickPage = { id: string; kind: 'quick' }
type ConnectionSlot = Tab | QuickPage
type DiagnosticPage = { id: string; kind: 'diagnostic'; sessionId: string; pane: DiagnosticPane; processOrder?: 'cpu' | 'memoryKiB' }
type Page = QuickPage | DiagnosticPage | Tab
type UpdateStatus = { version: string; checking?: boolean; available?: AppUpdate | null; error?: string }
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
  useUiLanguage();
  const {resolved:uiTheme,mode:uiAppearance}=useAppearance()
  const uiLanguage=useLocale()
  const [uiPreferencesReady,setUiPreferencesReady]=useState(false)
  const [settingsPage,setSettingsPage]=useState<SettingsSection>('appearance')
  const [workspace, setWorkspace] = useState(blankWorkspace)
  const [resources, setResources] = useState(blankResources)
  const [pages, setPages] = useState<Page[]>(() => [quickPage()])
  const [active, setActive] = useState<string>()
  const [recent, setRecent] = useState(readRecent)
  const recorded = useRef(new Set<string>())
  const [termius, setTermius] = useState<TermiusView>()
  const [updates, setUpdates] = useState<UpdateStatus>()
  const [updateProgress, setUpdateProgress] = useState<number>()
  const [installError, setInstallError] = useState('')
  const promptedUpdate = useRef<string | undefined>(undefined)
  const [sources, setSources] = useState<ImportSource[]>()
  const [dialog, setDialog] = useState<DialogState>()
  const [connectionClip, setConnectionClip] = useState<ConnectionClipboard>()
  const [pastingConnection, setPastingConnection] = useState(false)
  const connectionPaste = useRef(false)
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
  const [theme, setTheme] = useState(() => localStorage.getItem('terminal-theme') ?? 'auto')
  const [installedThemes, setInstalledThemes] = useState<ImportedTheme[]>([])
  const localThemes = useMemo(() => new Map(installedThemes.map(value => [`finalshell:${value.name}`, { label: value.name, colors: importedColors(value) }])), [installedThemes])
  const terminalTheme = (theme==='auto' ? uiTheme==='light'?themes.paper:themes.graphite : Object.hasOwn(themes, theme) ? themes[theme as keyof typeof themes] : localThemes.get(theme) ?? themes.graphite).colors
  const [localShell, setLocalShell] = useState<LocalShell>(() => localShellSchema.safeParse(localStorage.getItem('local-shell')).data ?? 'default')
  const [shells, setShells] = useState<LocalShell[]>(['default'])
  const [size, setSize] = useState(() => Math.max(10, Math.min(25, Number(localStorage.getItem('font-size')) || 14)))
  const terms = useRef(new Map<string, TermControl>())
  const composer = useRef<CommandBarControl>(null)
  const tabStrip = useRef<HTMLDivElement>(null)
  const connectionAttempt = useRef<{ id: string } | undefined>(undefined)
  const commandGesture = useRef<{ pressed?: string; previousCtrl?: number; tabId?: string }>({})
  const tabs = pages.filter(isTerminal)
  const selectedPage = pages.find(item => item.id === active) ?? pages[0]
  const tab = isTerminal(selectedPage) ? selectedPage : undefined
  const diagnostic = !isTerminal(selectedPage) && selectedPage.kind === 'diagnostic' ? selectedPage : undefined
  const owner = diagnostic ? tabs.find(item => item.id === diagnostic.sessionId) : tab
  const sshTab = owner?.address && owner.status === 'ready' ? owner : undefined
  const fileSession = dialog?.kind === 'remoteFiles' ? tabs.find(tab => tab.id === dialog.id && tab.status === 'ready') : undefined
  const [systemTarget, setSystemTarget] = useState<HTMLDivElement | null>(null)
  const control = (id: string) => terms.current.get(id)
  const message = (error: unknown) => setNotice({ type: 'error', text: cleanError(error) })
  useEffect(()=>{let alive=true;void api().uiPreferences?.().then(value=>{if(alive){setAppearance(value.appearance);setLanguage(value.language)}}).catch(message).finally(()=>{if(alive)setUiPreferencesReady(true)});return()=>{alive=false}},[])
  useEffect(()=>{if(uiPreferencesReady)void api().uiPreferences?.({appearance:uiAppearance,language:uiLanguage}).catch(message)},[uiPreferencesReady,uiAppearance,uiLanguage])
  const refresh = () => api().workspace().then(setWorkspace)
  useGitHubSyncPreferences(() => {
    void Promise.all([refresh(), api().resources().then(setResources)]).catch(message)
    window.dispatchEvent(new Event('ezshell-library-changed'))
    setRecent(readRecent()); setTheme(localStorage.getItem('terminal-theme') ?? 'auto')
    setSize(Math.max(10, Math.min(25, Number(localStorage.getItem('font-size')) || 14)))
    setMiddle(readMouseAction('terminal-middle', 'paste')); setRight(readMouseAction('terminal-right', 'menu'))
  })
  const detect = () => api().findFinalShell().then(setSources).catch(error => { setSources([]); message(error) })
  const returnToManager = () => setDialog(dialog?.fromManager ? { kind: 'connections' } : dialog?.fromSync ? { kind: 'sync' } : undefined)

  async function refreshAppUpdate(version: string) {
    setInstallError('')
    setUpdates(previous => ({ version, checking: true, available: previous?.available }))
    try {
      setUpdates({ version, available: await api().checkAppUpdate() })
    } catch (error) {
      setUpdates(previous => ({ version, available: previous?.available, error: cleanError(error) }))
    }
  }

  async function installAppUpdate() {
    setInstallError('')
    setUpdateProgress(0)
    try { await api().installAppUpdate() }
    catch (error) {
      setInstallError(cleanError(error))
      setUpdateProgress(undefined)
    }
  }

  async function pasteConnection(parent: string) {
    const clip = connectionClip
    if (!clip || connectionPaste.current) return
    connectionPaste.current = true
    setPastingConnection(true)
    try {
      let library: LibraryView | undefined
      let error: string | undefined
      let remaining: ConnectionClipboard | undefined
      if (clip.source === 'local') library = await api().changeLibrary({ action: 'paste', parent, item: clip.item, move: clip.move })
      else {
        const entries = clip.retry?.folder === parent ? clip.retry.pending : clip.entries
        const failed: typeof entries = []
        const details: string[] = []
        for (const entry of entries) {
          try { await api().termiusCopyOut('host', entry.id, parent, clip.account) }
          catch (cause) {
            failed.push(entry)
            details.push(`${entry.name}：${cleanError(cause)}`)
          }
        }
        if (failed.length < entries.length) void api().resources().then(setResources).catch(message)
        if (failed.length) {
          remaining = { ...clip, retry: { folder: parent, pending: failed } }
          error = [`已粘贴 ${clip.entries.length - failed.length} / ${clip.entries.length} 个连接。`, ...details].join('\n')
        }
      }
      setConnectionClip(current => current === clip ? remaining : current)
      return { library, error }
    } finally {
      connectionPaste.current = false
      setPastingConnection(false)
    }
  }

  useEffect(() => {
    const account = termius?.email?.toLowerCase()
    setConnectionClip(current => current?.source === 'termius' && current.account !== account ? undefined : current)
  }, [termius?.email])

  useEffect(() => {
    if (!window.workbench) return
    void refresh().catch(message)
    void api().resources().then(setResources).catch(message)
    void api().localShells().then(setShells).catch(message)
    void api().finalShellThemes().then(setInstalledThemes).catch(message)
    void api().downloadFolder().then(setDownloadFolder).catch(message)
    void api().appUpdateVersion().then(version => {
      if (version) void refreshAppUpdate(version)
    }).catch(() => {})
    void detect()
    let updated = false
    const unsubscribeTermius = api().onTermius(view => { updated = true; setTermius(view) })
    const unsubscribeUpdate = api().onAppUpdateProgress(setUpdateProgress)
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
          { ...item, status: event.status, needsCredential: event.needsCredential, secret: undefined, rememberSecret: undefined } : item))
        if (event.message) message(event.message)
      }
    })
    return () => { updated = true; unsubscribeTermius(); unsubscribeSession(); unsubscribeTransfer(); unsubscribeTrust(); unsubscribeTrustClosed(); unsubscribeUpdate() }
  }, [])
  const availableVersion = updates?.available?.version
  useEffect(() => {
    if (!availableVersion || dialog || trustRequests.length || promptedUpdate.current === availableVersion) return
    promptedUpdate.current = availableVersion
    if (localStorage.getItem('skip-app-update') !== availableVersion) setDialog({ kind: 'updates' })
  }, [availableVersion, dialog, trustRequests.length])
  useEffect(() => {
    const open = pages.filter(isTerminal)
    const newlyConnected = open.filter(item => item.status === 'ready' && recentId(item) && !recorded.current.has(item.id))
    recorded.current = new Set(open.filter(item => recorded.current.has(item.id) || newlyConnected.includes(item)).map(item => item.id))
    if (newlyConnected.length) setRecent(previous => [...new Set([...newlyConnected.map(item => recentId(item)!).reverse(), ...(previous ?? [])])].slice(0, 12))
  }, [pages])
  useEffect(() => { if (recent) localStorage.setItem('recent-connections', JSON.stringify(recent)) }, [recent])
  useEffect(() => {
    if (dialog && dialog.kind !== 'auth') connectionAttempt.current = undefined
  }, [dialog])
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
  const toolboxTargets: ToolboxTarget[] = []
  if (toolsOpen) {
    const connected = new Set<string>()
    for (const session of tabs) {
      if (session.status !== 'ready' || !session.address) continue
      toolboxTargets.push({ id: session.id, sessionId: session.id, hostId: session.hostId, name: session.title, address: session.address })
      const profile = recentId(session)
      if (profile) connected.add(profile)
    }
    for (const [id, { host, source }] of quickIndex) {
      if (!connected.has(id)) toolboxTargets.push({ id: 'profile:' + id, name: host.name, address: host.host,
        hostId: source === 'local' ? host.id : undefined })
    }
  }

  useEffect(() => {
    const strip = tabStrip.current
    const selected = strip?.querySelector('.session-tab.current')
    if (!strip || !selected) return
    const bounds = strip.getBoundingClientRect()
    const tab = selected.getBoundingClientRect()
    const add = selectedPage.id === pages.at(-1)?.id ? strip.querySelector('.tab-add') : undefined
    const right = add?.getBoundingClientRect().right ?? tab.right
    if (tab.left < bounds.left) strip.scrollLeft += tab.left - bounds.left
    else if (right > bounds.right) strip.scrollLeft += right - bounds.right
  }, [selectedPage.id, pages.length])

  function selectTab(id: string) {
    connectionAttempt.current = undefined
    setActive(id)
    setSearch(false)
  }

  function addTab(next: Tab, replace?: ConnectionSlot, keepOpen = false) {
    setPages(items => replace ? items.flatMap(item => item.id === replace.id ? [next] :
      !isTerminal(item) && item.kind === 'diagnostic' && item.sessionId === replace.id ? [] : [item]) : [...items, next])
    if (replace) setCwd(current => { const next = { ...current }; delete next[replace.id]; return next })
    selectTab(next.id)
    setDialog(keepOpen ? { kind: 'connections' } : undefined)
  }

  function create(host?: Host, secret?: Secret, replace?: ConnectionSlot, keepOpen = false, rememberSecret = false) {
    const shell = (replace && isTerminal(replace) ? replace.localShell : undefined) ?? localShell
    addTab({ id: crypto.randomUUID(), title: host?.name ?? (shell === 'default' ? '本地终端' : shellLabels[shell]), hostId: host?.id,
      address: host?.host, username: host?.username,
      localShell: host ? undefined : shell, secret, rememberSecret, status: 'opening' }, replace, keepOpen)
  }

  function connectTermius(host: TermiusHost, keepOpen = false, replace?: QuickPage) {
    addTab({ id: crypto.randomUUID(), title: host.name, termiusHostId: host.id, termiusAccount: termius?.email, address: host.host, username: host.username,
      status: 'opening' }, replace, keepOpen)
  }

  function connect(host: Host, keepOpen = false, replace?: ConnectionSlot, fromManager = false) {
    const attempt = replace ? { id: replace.id } : undefined
    connectionAttempt.current = attempt
    if (host.auth === 'key' && !host.keyId && !host.keyPath) { setDialog({ kind: 'host', host, fromManager }); return }
    if (host.auth !== 'password') { create(host, undefined, replace, keepOpen); return }
    void api().hasHostSecret(host.id).then(saved => {
      if (attempt && connectionAttempt.current !== attempt) return
      if (saved) create(host, undefined, replace, keepOpen)
      else setDialog({ kind: 'auth', host, replace, keepOpen, fromManager })
    }).catch(error => { if (!attempt || connectionAttempt.current === attempt) message(error) })
  }

  function openDiagnostic(pane: DiagnosticPane, processOrder?: DiagnosticPage['processOrder'], sessionId = sshTab?.id) {
    if (!sessionId || !tabs.some(item => item.id === sessionId && item.address && item.status === 'ready')) return
    const id = `${sessionId}:${pane}`
    setPages(items => {
      const existing = items.find(item => item.id === id)
      if (!existing) return [...items, { id, kind: 'diagnostic', sessionId, pane, processOrder }]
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
    if (session.needsCredential && host.auth !== 'agent') setDialog({ kind: 'auth', host, replace: session })
    else connect(host, false, session)
  }

  const toggleFullScreen = () => { void api().toggleFullScreen().then(setFullscreen).catch(message) }

  function toggleTerminalConnection(session: Tab) {
    if (session.status === 'opening' || session.status === 'ready') void api().closeSession(session.id).catch(message)
    else reconnect(session)
  }

  function openConnectionProperties(session: Tab) {
    const host = workspace.hosts.find(item => item.id === session.hostId)
    if (host) setDialog({ kind: 'host', host })
    else if (session.termiusHostId) setDialog({ kind: 'termius' })
    else if (session.address) message('此连接已从连接管理器中移除。')
    else setDialog({ kind: 'settings' })
  }

  useEffect(() => {
    const resetGesture = () => { commandGesture.current = {} }
    const eligible = (event: KeyboardEvent) => workbenchFocused() && !event.isComposing && !event.getModifierState('AltGraph') &&
      !dialog && !document.querySelector('dialog[open]')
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

  function closePages(ids: string[], preserve?: Page) {
    const targets = new Set(ids)
    if (connectionAttempt.current && targets.has(connectionAttempt.current.id)) connectionAttempt.current = undefined
    if (preserve && !isTerminal(preserve) && preserve.kind === 'diagnostic') targets.delete(preserve.sessionId)
    const terminals = tabs.filter(item => targets.has(item.id))
    terminals.forEach(item => { void api().closeSession(item.id).catch(message) })
    const remaining = pages.filter(item => !targets.has(item.id) &&
      !(!isTerminal(item) && item.kind === 'diagnostic' && targets.has(item.sessionId)))
    if (!remaining.length) remaining.push(quickPage())
    setPages(remaining)
    if (!remaining.includes(selectedPage)) {
      const index = pages.indexOf(selectedPage)
      setActive(remaining.find(item => item.id === preserve?.id || item.id === diagnostic?.sessionId)?.id ??
        remaining[Math.min(remaining.length - 1, Math.max(0, index - 1))].id)
      setSearch(false)
    }
    if (terminals.length) setCwd(current => Object.fromEntries(Object.entries(current).filter(([id]) => !targets.has(id))))
  }

  function close(id: string) { closePages([id]) }

  async function tabOptions(item: Page) {
    const session = isTerminal(item) ? item : undefined
    const eligible = tabs.filter(item => item.status === 'closed' || item.status === 'error')
    try {
      const action = await api().tabMenu(!!session, !!session && eligible.includes(session), !!eligible.length,
        session?.status === 'opening' || session?.status === 'ready', pages.length > 1)
      if (action === 'close') close(item.id)
      else if (action === 'closeOthers') closePages(pages.filter(page => page.id !== item.id).map(page => page.id), item)
      else if (action === 'closeAll') closePages(pages.map(page => page.id))
      else if (action === 'disconnect' && session) await api().closeSession(session.id)
      else if (action === 'connect' && session) reconnect(session)
      else if (action === 'duplicate' && session) {
        const host = workspace.hosts.find(host => host.id === session.hostId)
        const cloud = session.termiusHostId && termius?.email === session.termiusAccount
          ? termius?.hosts.find(host => host.id === session.termiusHostId) : undefined
        if (host) connect(host)
        else if (cloud) connectTermius(cloud)
        else if (!session.address) addTab({ ...session, id: crypto.randomUUID(), secret: undefined, status: 'opening' })
        else message('连接记录已移除或所属账号尚未登录。')
      } else if (action === 'connectAll') {
        const restarted: { previous: Tab; next: Tab }[] = []
        for (const previous of eligible) {
          const host = workspace.hosts.find(host => host.id === previous.hostId)
          const canConnect = previous.termiusHostId ? termius?.email === previous.termiusAccount &&
            !!termius?.hosts.some(host => host.id === previous.termiusHostId) :
            !previous.address || !!host && (host.auth === 'agent' || (host.auth === 'key' ? !!(host.keyId || host.keyPath) :
              await api().hasHostSecret(host.id)))
          if (canConnect) restarted.push({ previous, next: { ...previous, id: crypto.randomUUID(), secret: undefined, status: 'opening' } })
        }
        if (restarted.length) {
          const nextById = new Map(restarted.map(({ previous, next }) => [previous.id, next]))
          setPages(current => current.flatMap(page => {
            const replacement = nextById.get(page.id)
            if (replacement) return [replacement]
            return !isTerminal(page) && page.kind === 'diagnostic' && nextById.has(page.sessionId) ? [] : [page]
          }))
          setCwd(current => Object.fromEntries(Object.entries(current).filter(([id]) => !nextById.has(id))))
          selectTab(restarted[0].next.id)
        }
        if (eligible.length > restarted.length) message('部分标签需单独连接以选择密钥、补充凭据或登录账号。')
      }
    } catch (error) { message(error) }
  }

  async function importProfiles(kind: 'folder' | 'backup', detectedPath?: string, destination?: string, fromManager = false) {
    const result = await api().importWorkspace(kind, detectedPath, destination)
    if (result) await finishImport(result, fromManager)
    return result
  }

  async function finishImport(result: ImportResult, fromManager = false) {
    await refresh()
    setDialog(fromManager ? { kind: 'connections' } : undefined)
    setNotice({ type: 'success', text: `已导入 ${result.added} 个连接，跳过 ${result.skipped} 项。${result.needsCredential ?
      ` ${result.needsCredential} 个连接需在首次连接时补充凭据。` : ''}` })
  }

  function recordCommand(command: string) {
    void api().recordCommand(command).then(refresh).catch(message)
  }

  function sendCommand(command: string, returnFocus = true, clearAfterSend = true) {
    if (!tab || tab.status !== 'ready' || !command.trim()) return
    api().sessionData(tab.id, command + '\r')
    recordCommand(command)
    if (clearAfterSend) setInput('')
    if (returnFocus) control(tab.id)?.focus()
  }

  return <div className={fullscreen ? 'app terminal-fullscreen' : 'app'}>
    <header className="titlebar">
      <div className="brand"><img className="brand-mark" src={logo} alt="" /><strong>EzShell</strong></div>
      <div className="title-actions">
        {updates?.available && <button className="text-button" title={uiText("EzShell v{0} 可用",[updates.available.version])}
          onClick={() => setDialog({ kind: 'updates' })}><ArrowUpCircle size={16} />{uiText("有新版本")}</button>}
        <button className="text-button" onClick={() => setDialog({ kind: 'sync' })}><Cloud size={16} />{uiText("云同步")}</button>
        <button className="icon-button" title={uiText("工作台设置")} onClick={() => setDialog({ kind: 'settings' })}><Settings2 size={17} /></button>
      </div>
    </header>
    <main className="workspace">
      <aside className="sidebar" aria-label={uiText("主机侧栏")}>
        {tabs.map(({ id, address, status }) => address && status === 'ready' && <HostMonitor key={id} id={id} address={address}
          visible={sshTab?.id === id} selected={diagnostic?.sessionId === id ? diagnostic.pane : undefined}
          systemTarget={diagnostic?.sessionId === id && diagnostic.pane === 'system' ? systemTarget : undefined}
          onOpen={openDiagnostic} onProblem={message} />)}
        {!sshTab && <div className="monitor-idle"><p className="monitor-note">{uiText("连接 SSH 后显示主机指标。")}</p></div>}
      </aside>
      <section ref={primary} className="primary" aria-label={uiText("终端工作区")}>
        <div className="tab-row">
          <button className="icon-button connection-launcher" title={uiText("连接管理")} aria-label={uiText("连接管理")} aria-haspopup="dialog"
            onClick={() => setDialog({ kind: 'connections' })}><FolderOpen size={19} /></button>
          <div className="tab-strip" ref={tabStrip}>
            <div className="tabs" role="tablist" aria-label={uiText("会话")}>
              {pages.map((item, index) => {
                const title = isTerminal(item) ? item.title : item.kind === 'quick' ? '快速连接' :
                  `${diagnosticTitles[item.pane]} · ${tabs.find(session => session.id === item.sessionId)?.title ?? 'SSH'}`
                return <div key={item.id} className={selectedPage.id === item.id ? 'session-tab current' : 'session-tab'}
                  onContextMenu={event => { event.preventDefault(); void tabOptions(item) }}
                  onKeyDown={event => {
                    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
                      event.preventDefault(); void tabOptions(item)
                    }
                  }}>
                  <button role="tab" aria-selected={selectedPage.id === item.id} title={uiText(title)}
                    aria-label={isTerminal(item) ? `${title} · ${statusLabel(item.status)}` : undefined} onClick={() => selectTab(item.id)}>
                    {isTerminal(item) && <span className={'session-dot ' + item.status} />}<span className="tab-number" aria-hidden="true">{index + 1}</span><span className="tab-label">{uiText(title)}</span>
                  </button>
                  <button className="icon-button" title={uiText("关闭 {0}",[title])} onClick={() => close(item.id)}><X size={13} /></button>
                </div>
              })}
            </div>
            <button className="icon-button tab-add" title={uiText("新建标签页")} aria-label={uiText("新建标签页")} onClick={newQuickPage}><Plus size={17} /></button>
          </div>
          {tab && <button className="icon-button" title={uiText("搜索终端")} onClick={() => setSearch(value => !value)}><Search size={15} /></button>}
          {fullscreen && <button className="icon-button" title={uiText("退出全屏")} onClick={toggleFullScreen}><Minimize2 size={15} /></button>}
          <button className={inspector ? 'icon-button toggled' : 'icon-button'} title={uiText("切换工具面板")} aria-pressed={inspector}
            onClick={() => setInspector(value => !value)}><HardDrive size={16} /></button>
          <button className="icon-button" title={uiText("本地文件管理器")} onClick={() => { setToolsOpen(false); setDialog({ kind: 'localFiles' }) }}><FolderOpen size={16} /></button>
          <button className="icon-button" title={uiText("终端文件管理器")} disabled={!sshTab} onClick={() => {
            if (sshTab) { setToolsOpen(false); setDialog({ kind: 'remoteFiles', id: sshTab.id }) }
          }}><HardDrive size={15} /></button>
          <div className="transfer-launcher">
            <button className={toolsOpen ? 'icon-button toggled' : 'icon-button'} title={uiText("诊断与传输")} aria-expanded={toolsOpen}
              onClick={() => setToolsOpen(value => !value)}><LayoutGrid size={16} /></button>
            {toolsOpen && <TransferTools targets={toolboxTargets} activeSessionId={sshTab?.id} folder={downloadFolder}
              transfers={transfers} onRemove={id => setTransfers(items => items.filter(item => id ? item.id !== id : item.status === 'running'))} onProblem={message} onFolder={() => { setToolsOpen(false); setDialog({ kind: 'downloadFolder' }) }}
              onSetFolder={async path => setDownloadFolder(await api().setDownloadFolder(path))}
              onTrace={host => { setToolsOpen(false); setDialog({ kind: 'trace', host }) }}
              onDiagnostic={(kind, id) => { setToolsOpen(false); openDiagnostic(kind, undefined, id) }}
              onSpeedTest={(sessionId, address) => { setToolsOpen(false); setDialog({ kind: 'speedTest', sessionId, address }) }}
              onProxy={hostId => {
                const host = workspace.hosts.find(item => item.id === hostId)
                setToolsOpen(false)
                setDialog(host ? { kind: 'host', host } : { kind: 'resources', mode: 'proxies' })
              }} />}
          </div>
        </div>
        <div className="terminal-area">
          {!isTerminal(selectedPage) && selectedPage.kind === 'quick' && <QuickConnect hosts={quickHosts} sources={sources}
            onOpen={entry => entry.source === 'termius' ? connectTermius(entry.host as TermiusHost, false, selectedPage) :
              connect(entry.host as Host, false, selectedPage)} onClear={() => setRecent([])}
            onManage={() => setDialog({ kind: 'connections' })} onLocal={() => create()} onImport={() => setDialog({ kind: 'import' })} />}
          {tabs.map(item => <TerminalPane key={item.id} ref={instance => {
            if (instance) terms.current.set(item.id, instance); else terms.current.delete(item.id)
          }} tab={item} active={selectedPage.id === item.id} theme={terminalTheme} size={size} search={search}
          middle={middle} right={right} onFind={() => setSearch(true)} onReconnect={() => reconnect(item)}
          onSearchClose={() => { setSearch(false); control(item.id)?.focus() }}
          onCwd={path => setCwd(current => current[item.id] === path ? current : { ...current, [item.id]: path })} onError={message} onCommand={recordCommand} />)}
          {diagnostic?.pane === 'system' && (sshTab ? <div className="diagnostic-page" ref={setSystemTarget} /> :
            <p className="diagnostic-closed">{uiText("此 SSH 会话已断开。")}</p>)}
          {pages.flatMap(page => {
            if (isTerminal(page) || page.kind !== 'diagnostic' || page.pane === 'system') return []
            const session = tabs.find(item => item.id === page.sessionId)
            return <div className="diagnostic-page" key={page.id} hidden={selectedPage.id !== page.id}>
              <DiagnosticView id={page.sessionId} kind={page.pane} address={session?.address}
                disconnected={session?.status !== 'ready'} processOrder={page.processOrder} active={selectedPage.id === page.id}
                onTrace={host => setDialog({ kind: 'trace', host })} />
            </div>
          })}
        </div>
        {tab && <CommandBar key={tab.id} ref={composer} tab={tab} cwd={cwd[tab.id]} value={input} onChange={setInput} onSend={sendCommand}
          history={workspace.history} quick={workspace.commands} onTerminalFocus={() => control(tab.id)?.focus()}
          onCopy={() => { void control(tab.id)?.copy().catch(message) }} onPaste={() => { void control(tab.id)?.paste().catch(message) }}
          onConnectToggle={() => toggleTerminalConnection(tab)} onFind={() => setSearch(value => !value)}
          onConnectionProperties={() => openConnectionProperties(tab)} onDockToggle={() => setInspector(value => !value)} dockVisible={inspector}
          onFullscreen={toggleFullScreen} fullscreen={fullscreen} searching={search} />}
        {owner && <>
          <div className="dock-handle" hidden={!tab || !inspector} role="separator" aria-label={uiText("调整工具面板高度")} aria-orientation="horizontal"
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
          <div className="tool-dock" hidden={!tab || !inspector} style={{ height: `${dockHeight}%` }}>
            <Inspector tab={owner} cwd={cwd[owner.id]} commands={workspace.commands} history={workspace.history}
              onProblem={message} onRun={sendCommand} onFill={setInput}
              onCommand={command => setDialog({ kind: 'command', command })} />
          </div>
        </>}
      </section>
    </main>
    {notice && <button role="status" className={'toast ' + notice.type} onClick={() => setNotice(undefined)}>
      {notice.type === 'success' ? <Check size={17} /> : <CircleHelp size={17} />}<span>{uiText(notice.text)}</span><X size={15} />
    </button>}
    {(dialog?.kind === 'connections' || dialog?.fromManager) && <ConnectionManager hosts={workspace.hosts} termius={termius} sources={sources}
      clip={connectionClip} pasting={pastingConnection} onClip={setConnectionClip} onPaste={pasteConnection}
      onClose={() => setDialog(undefined)} onNew={group => setDialog({ kind: 'host', group, fromManager: true })}
      onEdit={host => setDialog({ kind: 'host', host, fromManager: true })}
      onImport={group => setDialog({ kind: 'import', group, fromManager: true })}
      onImportSource={(kind, group, detectedPath) => importProfiles(kind, detectedPath, group, true)}
      onImportText={group => setDialog({ kind: 'importText', group, fromManager: true })}
      onChanged={refresh} onTrace={host => setDialog({ kind: 'trace', host, fromManager: true })}
      onLocal={(host, keepOpen) => connect(host, keepOpen, undefined, true)}
      onTermius={connectTermius} onVault={() => setDialog({ kind: 'termius', fromManager: true })}
      onTermiusEdit={host => { if (termius?.email) setDialog({ kind: 'termiusHost', id: host.id, email: termius.email, fromManager: true }) }}
      onTermiusTransfer={(transfer, clipboard) => setDialog({ kind: 'termius', transfer, clipboard, fromManager: true })} />}
    {dialog?.kind === 'host' && <HostDialog host={dialog.host} group={dialog.group} hosts={workspace.hosts} resources={resources} onClose={returnToManager}
      onDelete={host => setDialog({ kind: 'delete', host, fromManager: dialog.fromManager })} onSave={async (host, secret) => {
        await api().saveHost(host, secret); await refresh(); returnToManager()
      }} />}
    {dialog?.kind === 'termiusHost' && <TermiusHostEditor key={dialog.email + ':' + dialog.id} id={dialog.id} email={dialog.email}
      onClose={returnToManager} onSaved={view => {
        setTermius(view); setNotice({ type: 'success', text: '连接已保存并同步到 Termius。' }); returnToManager()
      }} />}
    {dialog?.kind === 'auth' && <AuthDialog host={dialog.host} onClose={returnToManager}
      allowSaved={!!dialog.replace && isTerminal(dialog.replace) && !dialog.replace.needsCredential}
      onConnect={(host, secret, remember) => create(host, secret, dialog.replace, dialog.keepOpen, remember)} />}
    {dialog?.kind === 'command' && <CommandDialog command={dialog.command} onClose={() => setDialog(undefined)}
      onSave={async input => { await api().saveCommand(input); await refresh(); setDialog(undefined) }}
      onRemove={async id => { await api().removeCommand(id); await refresh(); setDialog(undefined) }} />}
    {dialog?.kind === 'importText' && <ImportTextDialog group={dialog.group} onClose={returnToManager}
      onImport={async text => finishImport(await api().importConnectionText(text, dialog.group), dialog.fromManager)} />}
    {dialog?.kind === 'import' && <ImportDialog onClose={returnToManager}
      onImport={async (kind, detectedPath) => { await importProfiles(kind, detectedPath, dialog.group, dialog.fromManager) }}
      onTermius={termius?.email ? () => setDialog({ kind: 'termius', transfer: { direction: 'from', group: dialog.group ?? '' },
        fromManager: dialog.fromManager }) : undefined}
      sources={sources} onDetect={detect} />}
    {dialog?.kind === 'trace' && <TraceDialog key={dialog.host} host={dialog.host} onClose={returnToManager} />}
    {dialog?.kind === 'speedTest' && <SpeedTestDialog key={dialog.sessionId} sessionId={dialog.sessionId} address={dialog.address}
      onClose={() => setDialog(undefined)} />}
    {dialog?.kind === 'localFiles' && <LocalFiles mode="browse" onClose={() => setDialog(undefined)} />}
    {dialog?.kind === 'downloadFolder' && <LocalFiles mode="folder" initial={downloadFolder} onClose={() => setDialog(undefined)}
      onChoose={async ([folder]) => setDownloadFolder(await api().setDownloadFolder(folder))} />}
    {dialog?.kind === 'remoteFiles' && <Modal wide className="remote-file-dialog" title={fileSession ? uiText("终端文件管理器 · {0}",[fileSession.title]) : uiText("终端文件管理器")}
      onClose={() => setDialog(undefined)}>
      {fileSession ? <Files key={fileSession.id} id={fileSession.id} cwd={cwd[fileSession.id]} onProblem={message} /> : <p>{uiText("该 SSH 会话已断开。")}</p>}
    </Modal>}
    {dialog?.kind === 'githubSync' && <GitHubSyncDialog onClose={() => setDialog(undefined)} />}
    {dialog?.kind === 'sync' && <CloudSyncDialog onClose={() => setDialog(undefined)}
      onTermius={() => setDialog({ kind: 'termius', fromSync: true })} onFinalShell={() => setDialog({ kind: 'cloud', fromSync: true })} />}
    {dialog?.kind === 'termius' && <TermiusDialog hosts={workspace.hosts} resources={resources} transfer={dialog.transfer}
      onClose={returnToManager}
      onConnect={connectTermius} onCopied={() => Promise.all([refresh(), api().resources().then(setResources)])}
      onTransferred={count => {
        if (dialog.clipboard) setConnectionClip(current => current === dialog.clipboard ? undefined : current)
        setNotice({ type: 'success', text: `${dialog.transfer?.direction === 'to' ? '复制到 Termius' : '从 Termius 导入'}完成，共处理 ${count} 个连接。` })
        returnToManager()
      }} />}
    {dialog?.kind === 'delete' && <Modal title={uiText("删除连接")} onClose={returnToManager}>
      <p>{uiText("从本地工作区删除「")}{dialog.host.name}」？</p>
      <div className="dialog-actions"><button className="muted-button" onClick={returnToManager}>{uiText("取消")}</button>
        <button className="danger-button" onClick={() => api().removeHost(dialog.host.id).then(refresh).then(returnToManager).catch(message)}>{uiText("删除")}</button></div>
    </Modal>}
    {dialog?.kind === 'cloud' && <FinalShellDialog onClose={returnToManager} onSuccess={async result => {
      await refresh()
      setNotice({ type: 'success', text: result.snapshots
        ? `已读取 ${result.snapshots} 份云备份。新增 ${result.added} 个连接和 ${result.commandsAdded} 条快捷命令，跳过 ${result.skipped} 个连接。`
        : '此账号没有云备份。' })
    }} />}
    {dialog?.kind === 'settings' && <Modal title={uiText("工作台设置")} className="workbench-settings" onClose={() => setDialog(undefined)}>
      <SettingsPages page={settingsPage} setPage={setSettingsPage} terminal={<>
        <h3>{uiText("终端配色")}</h3>
        <div className="form-grid">
          <label>{uiText("终端配色")}<select value={theme==='auto'||Object.hasOwn(themes,theme)||localThemes.has(theme) ? theme : 'auto'} onChange={event=>{setTheme(event.target.value);localStorage.setItem('terminal-theme',event.target.value)}}>
            <option value="auto">{uiText("跟随界面")}</option>
            <optgroup label={uiText("内置配色")}>{Object.entries(themes).map(([id,value])=><option key={id} value={id}>{uiText(value.label)}</option>)}</optgroup>
            {localThemes.size>0&&<optgroup label={uiText("本机 FinalShell")}>{[...localThemes].map(([id,value])=><option key={id} value={id}>{uiText(value.label)}</option>)}</optgroup>}
          </select></label>
          <label>{uiText("终端字号")}<input type="number" min={10} max={25} value={size} onChange={event=>{const value=Math.max(10,Math.min(25,Number(event.target.value)||14));setSize(value);localStorage.setItem('font-size',String(value))}}/></label>
          <div className="theme-preview wide-field mono" aria-label={uiText("终端配色预览")} style={{background:terminalTheme.background,color:terminalTheme.foreground}}>
            <span><span style={{color:terminalTheme.green}}>demo@host</span> <span style={{color:terminalTheme.blue}}>~</span> $ ls -a</span>
            <span style={{color:terminalTheme.cyan}}>Documents&nbsp;&nbsp;Projects&nbsp;&nbsp;▐</span>
            <span className="theme-swatches" aria-hidden="true">{(['red','green','yellow','blue','magenta','cyan','white'] as const).map(color=><i key={color} style={{background:terminalTheme[color]}}/>)}</span>
          </div>
          <label className="wide-field">{uiText("本地终端 Shell")}<select value={localShell} onChange={event=>{const value=localShellSchema.parse(event.target.value);setLocalShell(value);localStorage.setItem('local-shell',value)}}>
            {!shells.includes(localShell)&&<option value={localShell}>{uiText(shellLabels[localShell])}{uiText("（未检测到）")}</option>}
            {shells.map(shell=><option key={shell} value={shell}>{uiText(shellLabels[shell])}</option>)}
          </select></label>
        </div>
      </>} interaction={<>
        <h3>{uiText("鼠标与快捷键")}</h3>
        <div className="form-grid">{([["鼠标中键",'terminal-middle',middle,setMiddle],["鼠标右键",'terminal-right',right,setRight]] as const).map(([label,key,value,change])=><label key={key}>{uiText(label)}<select value={value} onChange={event=>{const next=event.target.value as MouseAction;change(next);localStorage.setItem(key,next)}}>{Object.entries(mouseActions).map(([action,text])=><option key={action} value={action}>{uiText(text)}</option>)}</select></label>)}</div>
        <div className="settings-resources"><button className="muted-button" onClick={()=>setDialog({kind:'shortcuts'})}><Keyboard size={16}/>{uiText("快捷键")}</button></div>
      </>} connections={<>
        <h3>{uiText("连接与安全")}</h3>
        <div className="settings-resource-list"><button className="muted-button" onClick={()=>setDialog({kind:'resources',mode:'keys'})}><KeyRound size={19}/><span>{uiText("密钥管理")}</span></button><button className="muted-button" onClick={()=>setDialog({kind:'resources',mode:'proxies'})}><Cable size={19}/><span>{uiText("代理服务器")}</span></button></div>
      </>} maintenance={<>
        <h3>{uiText("更新与备份")}</h3>
        <div className="settings-resource-list">
          {updates&&<button className="muted-button" onClick={()=>{setDialog({kind:'updates',fromSettings:true});if(!updates.checking)void refreshAppUpdate(updates.version)}}><ArrowUpCircle size={19}/><span>{uiText("检查更新")}</span></button>}
          <button className="muted-button" onClick={()=>api().exportWorkspace().then(saved=>saved&&setNotice({type:'success',text:'本地备份已保存。'})).catch(message)}><Download size={19}/><span>{uiText("导出备份")}</span></button>
        </div>
      </>}/>
      <div className="dialog-actions settings-footer"><button className="accent-button" onClick={()=>setDialog(undefined)}>{uiText("完成")}</button></div>
    </Modal>}
    {dialog?.kind === 'updates' && updates && <Modal className="app-update-dialog"
      title={availableVersion ? '检测到新版本 v' + availableVersion : uiText("应用更新")} busy={updateProgress !== undefined}
      onClose={() => setDialog(dialog.fromSettings ? { kind: 'settings' } : undefined)}>
      <p className="muted">{uiText("当前版本 v")}{updates.version}{availableVersion && <> → v{availableVersion}</>}</p>
      {updateProgress !== undefined ? <>
        <p role="status">{updateProgress === 100 ? uiText("正在校验并安装更新，EzShell 将自动重启…") : '正在下载更新… ' + updateProgress + '%'}</p>
        <progress aria-label={uiText("更新下载进度")} max={100} value={updateProgress} />
      </> : <>
        {(updates.checking || updates.error || !availableVersion) &&
          <p role="status">{updates.checking ? uiText("正在检查更新…") : updates.error ?? '已是最新版本。'}</p>}
        {installError && <p role="alert" className="field-error">{installError}</p>}
        {availableVersion && <UpdateNotes key={availableVersion} version={availableVersion} />}
        {availableVersion && <p className="muted">{uiText("安装时会断开当前终端和文件传输，完成后自动重启 EzShell。")}</p>}
      </>}
      <div className="dialog-actions">
        {updateProgress === undefined && (availableVersion ? <>
          <button className="muted-button" onClick={() => void api().openAppUpdates().catch(error => setInstallError(cleanError(error)))}>{uiText("完整更新日志")}</button>
          <button className="muted-button" onClick={() => {
            localStorage.setItem('skip-app-update', availableVersion)
            setDialog(dialog.fromSettings ? { kind: 'settings' } : undefined)
          }}>{uiText("跳过此版本")}</button>
          <button className="muted-button" onClick={() => setDialog(dialog.fromSettings ? { kind: 'settings' } : undefined)}>{uiText("稍后")}</button>
          <button className="accent-button" disabled={updates.checking} onClick={() => void installAppUpdate()}>
            <Download size={16} />{uiText("立即更新")}</button>
        </> : <>
          <button className="muted-button" disabled={updates.checking} onClick={() => void refreshAppUpdate(updates.version)}>{uiText("重新检查")}</button>
          {(updates.available || updates.error) && <button className="muted-button"
            onClick={() => void api().openAppUpdates().catch(error => setInstallError(cleanError(error)))}>{uiText("打开 GitHub Releases")}</button>}
        </>)}
      </div>
    </Modal>}
    {dialog?.kind === 'shortcuts' && <ShortcutDialog bindings={bindings} onClose={() => setDialog({ kind: 'settings' })}
      onChange={value => { setBindings(value); localStorage.setItem('terminal-shortcuts', JSON.stringify(value)) }} />}
    {dialog?.kind === 'resources' && <ResourcesDialog key={dialog.mode} mode={dialog.mode} resources={resources}
      onClose={() => setDialog({ kind: 'settings' })} onChange={() => api().resources().then(setResources)} />}
    {trustRequests[0] && <TrustDialog key={trustRequests[0].id} request={trustRequests[0]}
      onAnswer={answer => void api().answerHostTrust(trustRequests[0].id, answer).catch(message)} />}
  </div>
}

function ImportDialog({ onClose, onImport, onTermius, sources, onDetect }: {
  sources?: ImportSource[]; onDetect(): Promise<void>
  onClose(): void; onImport(kind: 'folder' | 'backup', path?: string): Promise<void>; onTermius?(): void
}) {
  useUiLanguage();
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

  return <Modal title={uiText("导入已有连接")} onClose={() => { if (!busy) onClose() }}>
    <div aria-live="polite">
      {!sources ? <p>{uiText("正在检测本机的 FinalShell 连接…")}</p> : sources.length === 0 ? <p>{uiText("常用目录里未找到 FinalShell 连接。")}</p> : <fieldset className="import-sources"><legend>{uiText("检测到的 FinalShell 数据")}</legend>
          {sources.map(source => <label className="import-source" key={source.path}>
            <input name="import-source" type="radio" checked={selectedSource === source.path} onChange={() => setSelected(source.path)} />
            <span><strong>{source.hosts}{uiText("个 SSH 连接")}</strong><code>{source.path}</code></span>
          </label>)}
        </fieldset>}
      {error && <p className="field-error" role="alert">{uiText(error)}</p>}
    </div>
    <div className="dialog-actions">
      <button className="muted-button" disabled={busy} onClick={() => void onDetect()}>{uiText("重新检测")}</button>
      <button className="muted-button" disabled={busy} onClick={() => void run('folder')}>{uiText("浏览目录")}</button>
      <button className="muted-button" disabled={busy} onClick={() => void run('backup')}>{uiText("打开备份")}</button>
      {onTermius && <button className="muted-button" disabled={busy} onClick={onTermius}>{uiText("从 Termius 导入")}</button>}
      {selectedSource && <button className="accent-button" disabled={busy} onClick={() => void run('folder', selectedSource)}>
        <FolderOpen size={15} />{busy ? uiText("正在导入…") : uiText("导入检测到的连接")}</button>}
    </div>
  </Modal>
}

function ImportTextDialog({ group, onClose, onImport }: { group?: string; onClose(): void; onImport(text: string): Promise<void> }) {
  useUiLanguage();
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return <Modal title={uiText("从文本导入连接")} onClose={() => { if (!busy) onClose() }}>
    <form onSubmit={event => {
      event.preventDefault()
      if (busy || !text.trim()) return
      setBusy(true); setError('')
      void onImport(text).catch(error => setError(cleanError(error))).finally(() => setBusy(false))
    }}>
      <label>{uiText("每行一个 SSH 地址，可写为 user@host:端口 或 ssh -p 端口 user@host")}<textarea className="mono" rows={7} value={text} onChange={event => setText(event.target.value)} maxLength={200000}
          placeholder="root@192.0.2.10:2222" disabled={busy} data-initial-focus />
      </label>
      {error && <p className="field-error" role="alert">{uiText(error)}</p>}
      <div className="dialog-actions"><button type="button" className="muted-button" disabled={busy} onClick={onClose}>{uiText("取消")}</button>
        <button className="accent-button" type="submit" disabled={busy || !text.trim()}>{busy ? uiText("正在导入…") : uiText("导入到{0}",[group?.split(' / ').at(-1) || '默认文件夹'])}</button></div>
    </form>
  </Modal>
}

function statusLabel(status: Tab['status']) {
  return { opening: '连接中', ready: '已连接', closed: '已结束', error: '连接失败' }[status]
}

export function Modal({ title, onClose, children, wide, className, busy }: {
  title: string; onClose(): void; children: ReactNode; wide?: boolean; className?: string; busy?: boolean
}) {
  useUiLanguage();
  const element = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = element.current
    dialog?.showModal()
    dialog?.querySelector<HTMLElement>('[data-initial-focus]')?.focus()
  }, [])
  return <dialog ref={element} className={['modal', wide && 'wide', className].filter(Boolean).join(' ')}
    onCancel={event => { event.preventDefault(); if (!busy) onClose() }}>
    <div className="modal-title"><h2>{uiText(title)}</h2><button className="icon-button" title={uiText("关闭")} disabled={busy} onClick={onClose}><X size={17} /></button></div>
    {children}
  </dialog>
}

export function HostDialog({ host, group, hosts, resources, onClose, onDelete, onSave }: {
  host?: Host; group?: string; hosts: Host[]; resources: Resources; onClose(): void; onDelete(host: Host): void; onSave(host: HostInput, secret?: Secret): Promise<void>
}) {
  useUiLanguage();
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
  return <Modal title={host ? uiText("编辑 SSH 连接") : uiText("新建 SSH 连接")} className="ssh-host-dialog" busy={saving} onClose={onClose}>
    <form onSubmit={submit}>
      <div className="ssh-host-body">
      <fieldset className="ssh-host-fields" disabled={saving}>
      <section className="ssh-form-section" aria-labelledby="ssh-connection-heading">
        <h3 id="ssh-connection-heading">{uiText("连接信息")}</h3>
        <div className="ssh-name-row">
          <label>{uiText("名称")}<input data-initial-focus required value={draft.name} onChange={event => field('name', event.target.value)} placeholder={uiText("例如，开发服务器")} /></label>
          <label>{uiText("分组")}<span className="ssh-field-optional">{uiText("可选")}</span><input list="ssh-host-groups" value={draft.group} onChange={event => field('group', event.target.value)} placeholder={uiText("默认文件夹")} /></label>
          <datalist id="ssh-host-groups">{[...new Set(hosts.map(item => item.group).filter(Boolean))].map(value => <option key={value} value={value} />)}</datalist>
        </div>
        <div className="ssh-address-row">
          <label>{uiText("主机")}<input required value={draft.host} onChange={event => field('host', event.target.value)} placeholder={uiText("主机名或 IP 地址")} spellCheck={false} /></label>
          <label>{uiText("端口")}<input required type="number" min={1} max={65535} value={draft.port || ''} onChange={event => field('port', Number(event.target.value))} /></label>
        </div>
      </section>
      <section className="ssh-form-section" aria-labelledby="ssh-auth-heading">
        <h3 id="ssh-auth-heading">{uiText("身份认证")}</h3>
        <div className="ssh-auth-grid">
        <label>{uiText("用户名")}<input required value={draft.username} onChange={event => field('username', event.target.value)} placeholder={uiText("例如，root 或 ubuntu")} autoComplete="off" spellCheck={false} /></label>
        <label>{uiText("认证方式")}<select value={draft.auth} onChange={event => { field('auth', event.target.value as HostInput['auth']); setSecret('') }}>
          <option value="password">{uiText("密码")}</option><option value="key">{uiText("SSH 私钥")}</option><option value="agent">SSH Agent</option>
        </select></label>
        {draft.auth === 'key' && resources.keys.length > 0 && <label className="wide-field">{uiText("密钥管理")}<select value={draft.keyId ?? ''}
          onChange={event => { field('keyId', event.target.value || undefined); setSecret('') }}>
          <option value="">{uiText("按文件选择")}</option>{resources.keys.map(key => <option key={key.id} value={key.id}>{key.name}</option>)}
        </select></label>}
        {draft.auth === 'key' && !draft.keyId && <label className="wide-field">{uiText("本机私钥")}<span className="path-picker">
          <input value={draft.keyPath ?? ''} readOnly placeholder={uiText("选择私钥文件")} />
          <button className="muted-button" type="button" onClick={() => api().keyFile().then(path => path && field('keyPath', path)).catch(error => setError(cleanError(error)))}>{uiText("选择")}</button>
        </span></label>}
        {draft.auth !== 'agent' && <label className="wide-field">{draft.auth === 'key' ? uiText("私钥口令") : uiText("密码")} <span className="ssh-field-optional">{uiText("可选")}</span>
          <input type="password" value={secret} onChange={event => setSecret(event.target.value)} placeholder={host ? uiText("留空保留已保存的凭据") : uiText("留空可在连接时输入")} autoComplete="new-password" />
        </label>}
        </div>
        <p className="ssh-form-help">{draft.auth === 'agent' ? uiText("使用本机 SSH Agent 中已加载的密钥。") : uiText("填写的凭据将加密保存在本机。")}</p>
      </section>
      <section className="ssh-form-section" aria-labelledby="ssh-transport-heading">
        <h3 id="ssh-transport-heading">{uiText("连接方式")}</h3>
        <div className="ssh-auth-grid">
        <label>{uiText("跳板机")}<select value={draft.jumpId ?? ''} onChange={event => field('jumpId', event.target.value || undefined)}>
          <option value="">{uiText("直接连接")}</option>{hosts.filter(item => item.id !== host?.id && !item.jumpId).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        <label>{uiText("代理服务器")}<select disabled={!!draft.jumpId} value={draft.jumpId ? '' : draft.proxyId ?? ''} onChange={event => field('proxyId', event.target.value || undefined)}>
          <option value="">{uiText("无")}</option>{resources.proxies.map(proxy => <option key={proxy.id} value={proxy.id}>{proxy.name}</option>)}
        </select></label>
        </div>
        <p className="ssh-form-help">{draft.jumpId ? uiText("通过跳板机连接；代理沿用跳板机自身的设置。") : draft.proxyId ? uiText("SSH 与 SFTP 将通过所选代理连接。") : uiText("使用本机网络直接连接 SSH 主机。")}</p>
      </section>
      <details className="ssh-advanced" open={!!host?.shell}>
        <summary>{uiText("高级设置")}<span>{draft.shell ?? '服务器默认 Shell'}</span></summary>
        <label>{uiText("远程终端 Shell")}<select value={draft.shell ?? ''} onChange={event => field('shell', (event.target.value || undefined) as HostInput['shell'])}>
          <option value="">{uiText("服务器默认")}</option>{['bash', 'zsh', 'fish', 'sh', 'ash'].map(shell => <option key={shell}>{shell}</option>)}
        </select></label>
      </details>
      {error && <p className="field-error" role="alert">{uiText(error)}</p>}
      </fieldset>
      </div>
      <div className="dialog-actions">
        {host && <button className="icon-button delete-profile" disabled={saving} type="button" title={uiText("删除连接")} onClick={() => onDelete(host)}><Trash2 size={17} /></button>}
        <button type="button" className="muted-button" disabled={saving} onClick={onClose}>{uiText("取消")}</button>
        <button className="accent-button" disabled={saving} type="submit">{saving ? uiText("保存中…") : uiText("保存连接")}</button>
      </div>
    </form>
  </Modal>
}

function AuthDialog({ host, allowSaved, onClose, onConnect }: { host: Host; allowSaved: boolean; onClose(): void; onConnect(host: Host, secret?: Secret, remember?: boolean): void }) {
  useUiLanguage();
  const [value, setValue] = useState('')
  const [remember, setRemember] = useState(true)
  const [saved, setSaved] = useState(false)
  useEffect(() => {
    if (!allowSaved) return
    let active = true
    void api().hasHostSecret(host.id).then(value => { if (active) setSaved(value) }, () => {})
    return () => { active = false }
  }, [allowSaved, host.id])
  return <Modal title={uiText("连接 {0}",[host.name])} onClose={onClose}>
    <form onSubmit={event => {
      event.preventDefault()
      onConnect(host, value ? host.auth === 'key' ? { passphrase: value } : { password: value } : undefined, remember && !!value)
    }}>
      <p className="mono muted">{host.username}@{host.host}:{host.port}</p>
      <label>{host.auth === 'key' ? uiText("私钥口令") : uiText("SSH 密码")}<input data-initial-focus type="password" value={value}
        required={host.auth === 'password' && !saved} onChange={event => setValue(event.target.value)}
        placeholder={saved ? uiText("留空使用本机已保存的凭据") : host.auth === 'key' ? uiText("如私钥已加密，请输入口令") : uiText("输入此连接的 SSH 密码")} autoComplete="off" /></label>
      <label className="remember-host"><input type="checkbox" checked={remember} onChange={event => setRemember(event.target.checked)} />{uiText("连接成功后加密保存到本机")}</label>
      <div className="dialog-actions"><button type="button" className="muted-button" onClick={onClose}>{uiText("取消")}</button>
        <button type="submit" className="accent-button"><Cable size={15} />{uiText("连接")}</button></div>
    </form>
  </Modal>
}

function TrustDialog({ request, onAnswer }: { request: HostTrust; onAnswer(value: boolean): void }) {
  useUiLanguage();
  const changed = request.previous.length > 0
  return <Modal title={uiText("SSH 主机指纹")} className="trust-dialog" onClose={() => onAnswer(false)}>
    <div className="trust-intro"><ShieldAlert size={22} /><div>
      <strong>{changed ? uiText("{0} 的主机指纹已变化",[request.address]) : uiText("首次连接 {0}",[request.address])}</strong>
      <p>{uiText("请通过可信途径核对服务器指纹。确认后，信任记录保存在本机。")}</p>
    </div></div>
    {changed && <div className="trust-key"><strong>{uiText("此前信任的指纹")}</strong>
      {request.previous.map(fingerprint => <code key={fingerprint}>{fingerprint}</code>)}</div>}
    <div className="trust-key"><strong>{uiText("服务器当前提供的指纹")}{request.algorithm ? ` · ${request.algorithm}` : ''}</strong>
      <code>{request.fingerprint}</code></div>
    <div className="dialog-actions">
      <button data-initial-focus type="button" className="muted-button" onClick={() => onAnswer(false)}>{uiText("取消")}</button>
      <button type="button" className="accent-button" onClick={() => onAnswer(true)}>{changed ? uiText("更新本机信任并连接") : uiText("信任并连接")}</button>
    </div>
  </Modal>
}

function CommandDialog({ command, onClose, onSave, onRemove }: { command?: QuickCommand; onClose(): void; onSave(input: Omit<QuickCommand, 'id'> & { id?: string }): Promise<void>; onRemove(id: string): Promise<void> }) {
  useUiLanguage();
  const [name, setName] = useState(command?.name ?? '')
  const [body, setBody] = useState(command?.command ?? '')
  const [error, setError] = useState('')
  return <Modal title={command ? uiText("编辑快捷命令") : uiText("添加快捷命令")} onClose={onClose}>
    <form onSubmit={event => {
      event.preventDefault(); onSave({ id: command?.id, name, command: body }).catch(error => setError(cleanError(error)))
    }}>
      <label>{uiText("名称")}<input required value={name} autoFocus onChange={event => setName(event.target.value)} /></label>
      <label>{uiText("命令")}<textarea required value={body} onChange={event => setBody(event.target.value)} rows={4} /></label>
      {error && <p role="alert" className="field-error">{uiText(error)}</p>}
      <div className="dialog-actions">{command && <button className="icon-button delete-profile" type="button" title={uiText("删除快捷命令")}
        onClick={() => onRemove(command.id).catch(error => setError(cleanError(error)))}><Trash2 size={17} /></button>}
        <button type="button" className="muted-button" onClick={onClose}>{uiText("取消")}</button><button className="accent-button" type="submit">{uiText("保存")}</button></div>
    </form>
  </Modal>
}

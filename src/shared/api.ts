import { z } from 'zod'
import type { RemotePathChange } from './remote-paths'
import type { TextEncoding, TextFormat } from './text-editing'
import type { GitHubSyncResolution, GitHubSyncView, SyncPreferences } from './github-sync'

export const localShellSchema = z.enum(['default', 'powershell', 'pwsh', 'cmd', 'wsl', 'git-bash', 'bash', 'zsh', 'fish', 'sh'])
export const remoteShellSchema = z.enum(['bash', 'zsh', 'fish', 'sh', 'ash'])
export type LocalShell = z.infer<typeof localShellSchema>
export const shellLabels: Record<LocalShell, string> = {
  default: '系统默认', powershell: 'Windows PowerShell', pwsh: 'PowerShell 7', cmd: '命令提示符 (CMD)',
  wsl: 'WSL 默认 Shell', 'git-bash': 'Git Bash', bash: 'Bash', zsh: 'Zsh', fish: 'Fish', sh: 'POSIX sh',
}

export const hostSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(160),
  host: z.string().trim().min(1).max(253).regex(/^[\p{L}\p{N}_.:%\-]+$/u),
  port: z.number().int().min(1).max(65535),
  username: z.string().trim().min(1).max(160),
  group: z.string().trim().max(160),
  auth: z.enum(['password', 'key', 'agent']),
  keyPath: z.string().max(4096).optional(),
  keyId: z.string().uuid().optional(),
  jumpId: z.string().uuid().optional(),
  proxyId: z.string().uuid().optional(),
  shell: remoteShellSchema.optional(),
})
export const proxySchema = z.object({
  id: z.string().uuid().optional(), name: hostSchema.shape.name, kind: z.enum(['socks5', 'http']),
  host: hostSchema.shape.host, port: hostSchema.shape.port, username: z.string().max(160).optional(),
})
export type ProxyInput = z.infer<typeof proxySchema>
export type ProxyProfile = ProxyInput & { id: string }
export type KeyProfile = { id: string; name: string; path: string; publicKey: string; fingerprint: string }
export type Resources = { keys: KeyProfile[]; proxies: ProxyProfile[] }
export type ImportedTheme = { name: string; background: string; foreground: string; cursor: string; selection: string; ansi: string[] }
export const quickSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(160),
  command: z.string().max(8192).min(1),
})
export const secretSchema = z.object({
  password: z.string().max(4096).optional(),
  passphrase: z.string().max(4096).optional(),
})
export const finalShellCredentials = z.object({
  username: z.string().trim().min(1).max(254), password: z.string().min(1).max(4096), syncPassword: z.string().min(1).max(4096),
})
export type FinalShellCredentials = z.infer<typeof finalShellCredentials>
export type FinalShellResult = { added: number; skipped: number; commandsAdded: number; snapshots: number }
export type FinalShellView = { username?: string; refreshed?: number; syncing: boolean; error?: string }

export const termiusCredentials = z.object({
  email: z.email().max(254), password: z.string().min(1).max(4096), otp: z.string().trim().min(1).max(32).optional(),
  initialize: z.boolean().optional(),
})
export type TermiusCredentials = z.infer<typeof termiusCredentials>
export const termiusHostInput = hostSchema.pick({ name: true, host: true, port: true, username: true, group: true }).extend({
  password: z.string().max(4096).optional(), key: z.string().max(80).optional(),
})
export type TermiusHostInput = z.infer<typeof termiusHostInput>
export type TermiusHost = { id: string; name: string; host: string; port: number; username: string; group: string; revision: string }
export const termiusHostUpdate = termiusHostInput.omit({ password: true, key: true }).extend({
  id: z.string().min(1).max(80), revision: z.string().regex(/^[a-f0-9]{64}$/), email: z.email().max(254),
  authentication: z.discriminatedUnion('mode', [
    z.object({ mode: z.literal('keep') }),
    z.object({ mode: z.literal('password'), password: z.string().min(1).max(4096) }),
    z.object({ mode: z.literal('key'), key: z.string().min(1).max(80) }),
    z.object({ mode: z.literal('agent') }),
  ]),
})
export type TermiusHostUpdate = z.infer<typeof termiusHostUpdate>
export type TermiusHostEdit = { host: TermiusHost; email: string; hasPassword: boolean; key?: string;
  groups: string[]; keys: TermiusView['keys'] }
export type TermiusItemKind = 'host' | 'key' | 'fingerprint'
export type TermiusView = { email?: string; refreshed?: number; error?: string; hosts: TermiusHost[];
  keys: { id: string; name: string; fingerprint?: string }[]; fingerprints: { id: string; hosts: string; fingerprint?: string }[] }

export type HostInput = z.infer<typeof hostSchema>
export type Host = HostInput & { readonly id: string }
export const connectionIdentity = ({ host, port, username, group, name }: Pick<Host, 'host' | 'port' | 'username' | 'group' | 'name'>) =>
  JSON.stringify([host.toLowerCase(), port, username, group, name])
export type QuickInput = z.infer<typeof quickSchema>
export type QuickCommand = QuickInput & { readonly id: string }
export type Secret = z.infer<typeof secretSchema>
export type SessionRequest = { id: string; hostId?: string; termiusHostId?: string; localShell?: LocalShell; secret?: Secret; rememberSecret?: boolean; cols: number; rows: number }
export type ConnectionHop = { kind: 'proxy' | 'jump' | 'target'; name: string; host: string; port: number; protocol?: 'SOCKS5' | 'HTTP CONNECT' }
export type ConnectionLatency = { status: 'ok' | 'unavailable'; milliseconds?: number; checkedAt: number }
export type SessionConnection = { hops: ConnectionHop[]; proxyLatency?: ConnectionLatency; responseMs?: number; responseAt?: number }
export type SessionEvent =
  | { id: string; kind: 'output'; data: Uint8Array | string }
  | { id: string; kind: 'status'; status: 'ready' | 'closed' | 'error'; message?: string; needsCredential?: boolean }
  | { id: string; kind: 'cwd'; path: string }
  | { id: string; kind: 'filesMoved'; changes: RemotePathChange[] }
export type HostTrust = { id: string; address: string; fingerprint: string; previous: string[]; algorithm?: string }
export type FileEntry = { name: string; kind: 'directory' | 'file' | 'link'; size: number; modified: number; mode?: number; user?: string; group?: string }
export const fileKindSchema = z.enum(['directory', 'file', 'link'])
export type FileMenuAction = 'refresh' | 'open' | 'editor' | 'copy' | 'download' | 'upload' |
  'preferText' | 'preferSystem' | 'preferBuiltIn' | 'preferExternal' | 'archive' | 'rebuild' | 'mkdir' | 'createFile' | 'rename' | 'delete' | 'quickDelete' | 'permissions' | 'cut' | 'paste'
export const fileOpenPreferencesSchema = z.object({ mode: z.enum(['text', 'system']), editor: z.enum(['builtIn', 'external']) })
export type FileOpenPreferences = z.infer<typeof fileOpenPreferencesSchema>
export type ProcessMenuAction = 'details' | 'pid' | 'command' | 'executable'
export const permissionScopeSchema = z.enum(['all', 'files', 'directories'])
export type PermissionScope = z.infer<typeof permissionScopeSchema>
export type TransferMenuAction = 'retry' | 'open' | 'reveal' | 'remove' | 'clear'
export type NetworkMenuAction = 'ip' | 'port' | 'trace'
export type TabMenuAction = 'duplicate' | 'connect' | 'connectAll' | 'disconnect' | 'close' | 'closeOthers' | 'closeAll'
export type TerminalMenuAction = 'copy' | 'paste' | 'pasteSelection' | 'find' | 'clear' | 'reconnect'
export type Directory = { path: string; entries: FileEntry[] }
export type FileEdit = { path: string; target?: string; text: string; version: string; editId?: string; format?: TextFormat }
export type Transfer = { id: string; name: string; sessionId: string; direction: 'upload' | 'download'; destination?: string;
  status: 'running' | 'done' | 'error'; bytes: number; total: number; error?: string }
export type Forward = { id: string; address: string; port: number; target: string; targetPort: number }
export type Workspace = { hosts: Host[]; commands: QuickCommand[]; history: string[] }
export type ImportResult = { added: number; skipped: number; name: string; needsCredential?: number }
export type LibraryItem = { kind: 'host'; id: string } | { kind: 'folder'; group: string }
export type LibraryChange =
  | { action: 'folder'; parent: string; name: string }
  | { action: 'rename'; item: LibraryItem; name: string }
  | { action: 'paste'; item: LibraryItem; parent: string; move: boolean }
  | { action: 'delete'; item: LibraryItem }
  | { action: 'restore'; id: string }
export type LibraryView = { groups: string[]; trash: { id: string; name: string; count: number }[] }
export type LocalDirectory = { path: string; parent?: string; entries: (FileEntry & { path: string })[] }
export type LocalPlace = { label: string; path: string }
export type ImportSource = { path: string; hosts: number; invalid: number }
export type HostProcess = { pid: number; started?: string; user: string; name: string; memoryKiB?: number; memoryPercent?: number; cpu?: number; command?: string; executable?: string }
export type ProcessDetails = { executable?: string; cwd?: string; environment?: { name: string; value: string }[]; truncated?: boolean }
export type MountUsage = { device: string; path: string; availableKiB: number; totalKiB: number; usedKiB: number; percent: number }
export type InterfaceRate = { name: string; receive: number; transmit: number; receivedBytes: number; sentBytes: number }
export type MemoryUse = { totalKiB: number; usedKiB: number; availableKiB: number; percent: number }
export type SystemProfile = { distribution?: string; kernel?: string; release?: string; architecture?: string; hostname?: string;
  cpuModel?: string; cores?: number; frequency?: string; cache?: string; bogomips?: string }
export type HostStats = { cpu?: number; uptime?: string; memory?: string; memoryPercent?: number; swap?: string; swapPercent?: number; disk?: string; load?: string;
  responseMs?: number; processes: HostProcess[]; memoryProcesses: HostProcess[]; mounts: MountUsage[]; interfaces: InterfaceRate[];
  system: SystemProfile; cpuBreakdown?: number[]; ram?: MemoryUse; swapSpace?: MemoryUse }
export const diagnosticSchema = z.enum(['system', 'network', 'routes', 'trace'])
export type Diagnostic = z.infer<typeof diagnosticSchema>
export type NetworkPeer = { key: string; host: string; port: string; localHost: string; localPort: string;
  upload?: number; download?: number; location?: string }
export type NetworkEndpoint = { key: string; pid: string; name: string; host?: string; port?: string; connections: NetworkPeer[] }
export type DiagnosticSection = { kind?: 'endpoints'; title: string; text?: string; columns?: string[]; rows?: string[][]; endpoints?: NetworkEndpoint[] }
export type HostRegistration = { address: string; fields: [string, string][]; notice?: string }
export type AppUpdate = { version: string; installer: string }
export type EditorDocument = Pick<FileEdit, 'path' | 'text' | 'format'>
export type EditorApi = {
  platform: NodeJS.Platform
  document(): Promise<EditorDocument>
  reopen(encoding: TextEncoding | 'auto'): Promise<EditorDocument | null>
  onPathChanged(listener: (path: string) => void): () => void
  save(text: string): Promise<void>
  setDirty(dirty: boolean): void
  close(): void
}

export interface DesktopApi {
  uiPreferences(value?: {appearance:'auto'|'light'|'dark';language:import('./i18n').Language}): Promise<{appearance:'auto'|'light'|'dark';language:import('./i18n').Language}>
  githubSyncView(): Promise<GitHubSyncView>
  githubSyncConfigure(clientId: string, slug: string): Promise<GitHubSyncView>
  githubSyncLogin(prepare?: boolean): Promise<GitHubSyncView>
  githubSyncTokenLogin(token: string, prepare?: boolean): Promise<GitHubSyncView>
  githubSyncPrepare(): Promise<GitHubSyncView>
  githubSyncCancelLogin(): Promise<GitHubSyncView>
  githubSyncUnlock(password: string, remember: boolean): Promise<GitHubSyncView>
  githubSyncNow(resolution?: GitHubSyncResolution): Promise<GitHubSyncView>
  githubSyncOverwrite(direction: 'upload' | 'download', confirmed: boolean): Promise<GitHubSyncView>
  githubSyncAutomatic(enabled: boolean): Promise<GitHubSyncView>
  githubSyncLock(): Promise<GitHubSyncView>
  githubSyncDisconnect(): Promise<GitHubSyncView>
  githubSyncOpen(target: 'repository' | 'install' | 'create' | 'device' | 'register' | 'backups' | 'tokens' | 'tokenSettings'): Promise<void>
  githubSyncPreferences(value: SyncPreferences): Promise<void>
  onGitHubSync(listener: (view: GitHubSyncView) => void): () => void
  onGitHubSyncApplied(listener: (preferences: SyncPreferences) => void): () => void
  platform: NodeJS.Platform
  appUpdateVersion(): Promise<string | null>
  checkAppUpdate(): Promise<AppUpdate | null>
  appUpdateNotes(): Promise<string[]>
  openAppUpdates(): Promise<void>
  installAppUpdate(): Promise<void>
  onAppUpdateProgress(listener: (percent: number) => void): () => void
  workspace(): Promise<Workspace>
  saveHost(host: HostInput, secret?: Secret): Promise<Host>
  removeHost(id: string): Promise<void>
  hasHostSecret(id: string): Promise<boolean>
  onHostTrust(listener: (request: HostTrust) => void): () => void
  onHostTrustClosed(listener: (id: string) => void): () => void
  answerHostTrust(id: string, trust: boolean): Promise<void>
  library(): Promise<LibraryView>
  changeLibrary(input: LibraryChange): Promise<LibraryView>
  keyFile(): Promise<string | null>
  resources(): Promise<Resources>
  localShells(): Promise<LocalShell[]>
  finalShellThemes(): Promise<ImportedTheme[]>
  addKey(mode: 'import' | 'generate', name: string, passphrase: string): Promise<boolean>
  removeKey(id: string): Promise<void>
  copyPublicKey(id: string): Promise<void>
  saveProxy(input: ProxyInput, password?: string): Promise<void>
  removeProxy(id: string): Promise<void>
  saveCommand(command: QuickInput): Promise<QuickCommand>
  removeCommand(id: string): Promise<void>
  recordCommand(command: string): Promise<void>
  findFinalShell(): Promise<ImportSource[]>
  importWorkspace(kind: 'folder' | 'backup', detectedPath?: string, destination?: string): Promise<ImportResult | null>
  importConnectionText(text: string, destination?: string): Promise<ImportResult>
  exportWorkspace(item?: LibraryItem): Promise<boolean>
  openVendor(): Promise<void>
  finalShellPull(credentials: FinalShellCredentials): Promise<FinalShellResult>
  finalShellView(): Promise<FinalShellView>
  finalShellRefresh(): Promise<FinalShellResult>
  finalShellLogout(): Promise<FinalShellView>
  onFinalShell(listener: (view: FinalShellView) => void): () => void
  termiusView(): Promise<TermiusView>
  termiusLogin(credentials: TermiusCredentials): Promise<TermiusView>
  termiusLogout(): Promise<void>
  termiusRefresh(): Promise<TermiusView>
  termiusSave(input: TermiusHostInput): Promise<TermiusView>
  termiusEdit(id: string, expectedEmail: string): Promise<TermiusHostEdit>
  termiusUpdate(input: TermiusHostUpdate): Promise<TermiusView>
  termiusRemove(kind: TermiusItemKind, id: string, revision?: string): Promise<TermiusView>
  termiusCopyIn(kind: TermiusItemKind, id: string, passphrase?: string, expectedEmail?: string): Promise<TermiusView>
  termiusCopyOut(kind: TermiusItemKind, id: string, destination?: string, expectedEmail?: string): Promise<void>
  termiusLocalFingerprints(): Promise<{ id: string; label: string }[]>
  onTermius(listener: (view: TermiusView) => void): () => void
  createSession(request: SessionRequest): Promise<void>
  sessionData(id: string, data: string): void
  resizeSession(id: string, cols: number, rows: number): void
  closeSession(id: string): Promise<void>
  onSession(listener: (event: SessionEvent) => void): () => void
  readTerminalClipboard(): Promise<string>
  writeTerminalClipboard(value: string): Promise<void>
  terminalMenu(hasSelection: boolean, connected: boolean): Promise<TerminalMenuAction | null>
  tabMenu(canDuplicate: boolean, canConnect: boolean, canConnectAll: boolean, canDisconnect: boolean, hasOthers: boolean): Promise<TabMenuAction | null>
  networkMenu(hasIp: boolean, hasPort: boolean): Promise<NetworkMenuAction | null>
  toggleFullScreen(): Promise<boolean>
  transferMenu(id?: string): Promise<TransferMenuAction | null>
  retryTransfer(id: string): Promise<boolean>
  openTransfer(id: string, reveal: boolean): Promise<void>
  onTransfer(listener: (event: Transfer) => void): () => void
  directory(id: string, path: string): Promise<Directory>
  remoteKind(id: string, path: string): Promise<'file' | 'directory'>
  completePath(id: string, parent: string, prefix: string, cwd?: string, showHidden?: boolean, fullPath?: boolean): Promise<{ name: string; directory: boolean; path?: string }[]>
  openEditor(id: string, path: string): Promise<void>
  mkdir(id: string, parent: string, name: string): Promise<void>
  rename(id: string, parent: string, oldName: string, newName: string): Promise<void>
  removeFile(id: string, path: string, directory: boolean): Promise<void>
  removeTree(id: string, paths: string | string[]): Promise<void>
  createFile(id: string, parent: string, name: string): Promise<void>
  chmod(id: string, path: string, mode: number, scope?: PermissionScope, mask?: number): Promise<void>
  fileMenu(kind?: FileEntry['kind'], tree?: boolean, preferences?: FileOpenPreferences, selection?: { count: number; exportable: boolean; paste: boolean; permissions?: boolean }): Promise<FileMenuAction | null>
  copyRemotePath(path: string): Promise<void>
  processMenu(hasCommand: boolean, hasExecutable: boolean): Promise<ProcessMenuAction | null>
  copyProcessText(value: string): Promise<void>
  archive(id: string, path: string): Promise<boolean>
  chooseEditor(): Promise<string | null>
  openRemote(id: string, path: string, mode: 'external' | 'system'): Promise<string | null>
  finishExternal(handle: string, save: boolean): Promise<void>
  upload(id: string, path: string, localFiles?: string[], source?: 'drop'): Promise<boolean>
  replaceDroppedFile(id: string, remote: string, local: string): Promise<boolean>
  droppedFilePath(file: File): string
  moveRemoteFiles(id: string, sources: string[], folder: string): Promise<number>
  dragRemoteFiles(id: string, files: string[]): Promise<void>
  download(id: string, path: string): Promise<boolean>
  localPlaces(): Promise<LocalPlace[]>
  localDirectory(path: string): Promise<LocalDirectory>
  fileTypeLabels(types: string[]): Promise<Record<string, string>>
  fileTypeIcon(type: string): Promise<string | undefined>
  revealLocal(path: string): Promise<void>
  downloadFolder(): Promise<string>
  setDownloadFolder(path: string | null): Promise<string>
  traceHost(host: string): Promise<DiagnosticSection[]>
  hostRegistration(host: string): Promise<HostRegistration>
  measureDownload(id: string): Promise<{ bytes: number; milliseconds: number }>
  stats(id: string): Promise<HostStats>
  sessionConnection(id: string): Promise<SessionConnection>
  processes(id: string): Promise<HostProcess[]>
  processDetails(id: string, pid: number, started?: string): Promise<ProcessDetails>
  copySshAddress(id: string): Promise<void>
  diagnostic(id: string, kind: Diagnostic): Promise<DiagnosticSection[]>
  forwards(id: string): Promise<Forward[]>
  addForward(id: string, port: number, target: string, targetPort: number): Promise<Forward>
  removeForward(id: string, forwardId: string): Promise<void>
}

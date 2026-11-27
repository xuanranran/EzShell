import { z } from 'zod'

export const hostSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(160),
  host: z.string().trim().min(1).max(253).regex(/^[\p{L}\p{N}_.:%\-]+$/u),
  port: z.number().int().min(1).max(65535),
  username: z.string().trim().min(1).max(160),
  group: z.string().trim().max(160),
  auth: z.enum(['password', 'key', 'agent']),
  keyPath: z.string().max(4096).optional(),
  jumpId: z.string().uuid().optional(),
})
export const quickSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(160),
  command: z.string().max(8192).min(1),
})
export const secretSchema = z.object({
  password: z.string().max(4096).optional(),
  passphrase: z.string().max(4096).optional(),
})

export type HostInput = z.infer<typeof hostSchema>
export type Host = HostInput & { readonly id: string }
export type QuickInput = z.infer<typeof quickSchema>
export type QuickCommand = QuickInput & { readonly id: string }
export type Secret = z.infer<typeof secretSchema>
export type SessionRequest = { id: string; hostId?: string; secret?: Secret; cols: number; rows: number }
export type SessionEvent =
  | { id: string; kind: 'output'; data: Uint8Array | string }
  | { id: string; kind: 'status'; status: 'ready' | 'closed' | 'error'; message?: string }
  | { id: string; kind: 'cwd'; path: string }
export type FileEntry = { name: string; kind: 'directory' | 'file' | 'link'; size: number; modified: number }
export type Directory = { path: string; entries: FileEntry[] }
export type FileEdit = { path: string; text: string; version: string }
export type Transfer = { id: string; name: string; status: 'running' | 'done' | 'error'; bytes: number; total: number; error?: string }
export type Forward = { id: string; address: string; port: number; target: string; targetPort: number }
export type Workspace = { hosts: Host[]; commands: QuickCommand[]; history: string[] }
export type ImportResult = { added: number; skipped: number; name: string }
export type HostStats = { cpu?: number; uptime?: string; memory?: string; disk?: string; load?: string }

export interface DesktopApi {
  workspace(): Promise<Workspace>
  saveHost(host: HostInput, secret?: Secret): Promise<Host>
  removeHost(id: string): Promise<void>
  keyFile(): Promise<string | null>
  saveCommand(command: QuickInput): Promise<QuickCommand>
  removeCommand(id: string): Promise<void>
  recordCommand(command: string): Promise<void>
  importWorkspace(): Promise<ImportResult | null>
  exportWorkspace(): Promise<boolean>
  openVendor(): Promise<void>
  createSession(request: SessionRequest): Promise<void>
  sessionData(id: string, data: string): void
  resizeSession(id: string, cols: number, rows: number): void
  closeSession(id: string): Promise<void>
  onSession(listener: (event: SessionEvent) => void): () => void
  onTransfer(listener: (event: Transfer) => void): () => void
  directory(id: string, path: string): Promise<Directory>
  readFile(id: string, path: string): Promise<FileEdit>
  writeFile(id: string, file: FileEdit): Promise<void>
  mkdir(id: string, parent: string, name: string): Promise<void>
  rename(id: string, parent: string, oldName: string, newName: string): Promise<void>
  removeFile(id: string, path: string, directory: boolean): Promise<void>
  upload(id: string, path: string): Promise<boolean>
  download(id: string, path: string): Promise<boolean>
  stats(id: string): Promise<HostStats>
  forwards(id: string): Promise<Forward[]>
  addForward(id: string, port: number, target: string, targetPort: number): Promise<Forward>
  removeForward(id: string, forwardId: string): Promise<void>
}

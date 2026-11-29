import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, realpath, rename, rm, writeFile, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import type { SyncPreferences } from '../shared/github-sync'
import { type Host, type HostInput, type ImportSource, type KeyProfile, type LibraryChange, type LibraryItem, type LibraryView, type ProxyInput, type ProxyProfile, type QuickInput, type Resources, type Workspace, connectionIdentity, hostSchema, quickSchema } from '../shared/api'

type Removed = { id: string; name: string; hosts: Host[]; groups: string[] }
type State = Workspace & Resources & { fingerprints: Record<string, string>; hostPublicKeys: Record<string, string>; secrets: Record<string, string>; proxySecrets: Record<string, string>; groups: string[]; trash: Removed[]; downloadFolder?: string; syncPreferences?: SyncPreferences }
export type SyncedStoreState = Pick<State, 'hosts' | 'commands' | 'history' | 'keys' | 'proxies' | 'fingerprints' | 'hostPublicKeys' | 'secrets' | 'proxySecrets' | 'groups' | 'syncPreferences'>
const syncFileChange = z.object({ name: z.enum(['termius-session.json', 'finalshell-session.json']),
  before: z.string().max(256 * 1024).optional(), after: z.string().max(256 * 1024).optional() }).strict()
export type SyncFileChange = z.infer<typeof syncFileChange>
const syncJournal = z.object({ version: z.literal(1), nextHash: z.string().regex(/^[a-f\d]{64}$/), files: z.array(syncFileChange).max(2) }).strict()
const stateHash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const fresh = (): State => ({ hosts: [], commands: [], history: [], keys: [], proxies: [], fingerprints: {}, hostPublicKeys: {}, secrets: {}, proxySecrets: {}, groups: [], trash: [] })
const nested = (group: string, root: string) => group === root || group.startsWith(root + ' / ')
const hasGroup = (state: State, group: string) => !group || state.groups.some(value => nested(value, group)) ||
  state.hosts.some(host => nested(host.group, group))
const childGroup = (parent: string, name: string) => hostSchema.shape.group.parse([parent, name].filter(Boolean).join(' / '))
const libraryView = (state: State): LibraryView => ({ groups: state.groups, trash: state.trash.map(({ id, name, hosts }) => ({ id, name, count: hosts.length })) })
const bareCommandName = /^[\p{L}\p{N}_][\p{L}\p{M}\p{N}_.-]*$/u
const keepHistoryCommand = (command: string) => {
  const value = command.trim()
  return value !== '' && !bareCommandName.test(value)
}
const backupSchema = z.object({
  format: z.literal('shell-workbench'),
  version: z.literal(1),
  hosts: z.array(hostSchema).max(10000),
  commands: z.array(quickSchema).max(2000),
  history: z.array(z.string().max(8192)).max(500),
  groups: z.array(hostSchema.shape.group.min(1)).max(10000).optional(),
})
export type Backup = z.infer<typeof backupSchema>

export function parseConnectionText(text: string): { backup: Backup; invalid: number } {
  const hosts: HostInput[] = []
  let invalid = 0
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const match = /^(?:ssh\s+(?:-p\s+(\d{1,5})\s+)?)?([^@\s]+)@(\[[^\]]+\]|[^:\s]+)(?::(\d{1,5}))?$/.exec(line)
    if (!match || (match[1] && match[4])) { invalid++; continue }
    const [, optionPort, username, address, suffixPort] = match
    const host = address.replace(/^\[(.*)\]$/, '$1')
    const parsed = hostSchema.safeParse({ name: username + '@' + host, host, username,
      port: Number(optionPort ?? suffixPort ?? 22), group: '', auth: 'password' })
    if (parsed.success) hosts.push(parsed.data)
    else invalid++
  }
  return { backup: { format: 'shell-workbench', version: 1, hosts, commands: [], history: [] }, invalid }
}

export class Store {
  private state = fresh()
  private pending: Promise<unknown> = Promise.resolve()
  private revision = 0
  private changes = new Set<() => void>()
  private recoveryRequired = false

  constructor(private readonly file: string, private readonly syncWrite = writeAtomic) {}

  captureSync() { return { state: structuredClone(this.state), revision: this.revision } }
  onChange(listener: () => void) { this.changes.add(listener); return () => { this.changes.delete(listener) } }
  async setSyncPreferences(value: SyncPreferences) {
    if (JSON.stringify(this.state.syncPreferences ?? {}) === JSON.stringify(value)) return
    await this.update(next => { next.syncPreferences = value })
  }
  private journalFile() { return this.file + '.sync-transaction' }
  get syncBackupDirectory() { return path.join(path.dirname(this.file), 'sync-backups') }
  private async saveSyncSnapshot() {
    const directory = this.syncBackupDirectory
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const names = (await readdir(directory, { withFileTypes: true })).filter(item => item.isFile() && /^\d{13}-[a-f\d]{12}-[a-f\d-]{36}\.json$/.test(item.name))
      .map(item => item.name).sort().reverse()
    const accounts: Record<string, string | null> = {}
    for (const name of ['termius-session.json', 'finalshell-session.json']) {
      const content = await this.readOptional(path.join(path.dirname(this.file), name))
      accounts[name] = content === undefined ? null : z.string().parse(JSON.parse(content))
    }
    const snapshot = { workspace: this.state, accounts }, hash = stateHash(snapshot)
    if (names[0]) {
      try {
        const latest = path.join(directory, names[0])
        if ((await stat(latest)).size <= 32 * 1024 * 1024 && JSON.parse(await readFile(latest, 'utf8')).hash === hash) return
      } catch { /* An older damaged snapshot must not prevent a new recovery point. */ }
    }
    const stamp = Math.max(Date.now(), Number(names[0]?.slice(0, 13) ?? 0) + 1)
    const name = `${stamp}-${hash.slice(0, 12)}-${randomUUID()}.json`
    await this.syncWrite(path.join(directory, name), { format: 'ezshell-local-recovery', version: 1, created: stamp, hash, ...snapshot })
    // Only regular files with this application's generated names are retained.
    for (const old of names.slice(4)) await rm(path.join(directory, old), { force: true }).catch(() => {})
  }
  private async readOptional(file: string) { return readFile(file, 'utf8').catch(error => { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error }) }
  private async writeSyncFile(change: SyncFileChange, direction: 'before' | 'after') {
    const file = path.join(path.dirname(this.file), change.name), content = change[direction]
    if (content === undefined) await rm(file, { force: true })
    else await this.syncWrite(file, JSON.parse(content))
  }
  private async recoverSync(forceRollback = false) {
    const content = await this.readOptional(this.journalFile())
    if (content === undefined) return
    if (content.length > 1024 * 1024) throw new Error('同步恢复记录过大，请保留本机文件并检查恢复副本。')
    const journal = syncJournal.parse(JSON.parse(content))
    if (new Set(journal.files.map(file => file.name)).size !== journal.files.length) throw new Error('同步恢复记录包含重复文件。')
    const equal = (a: string | undefined, b: string | undefined) => a === undefined || b === undefined ? a === b : JSON.stringify(JSON.parse(a)) === JSON.stringify(JSON.parse(b))
    const workspace = await this.readOptional(this.file)
    let committed = false
    try { committed = !forceRollback && workspace !== undefined && stateHash(JSON.parse(workspace)) === journal.nextHash } catch { /* Restore the recovery copy below. */ }
    for (const file of journal.files) {
      const current = await this.readOptional(path.join(path.dirname(this.file), file.name))
      if (!equal(current, file.before) && !equal(current, file.after)) throw new Error('云账号在恢复期间发生变化，已停止写入；请保留本机文件并检查恢复副本。')
      if (!equal(current, file.after)) committed = false
    }
    if (!committed) {
      const previous = JSON.parse(await readFile(this.file + '.before-github-sync', 'utf8'))
      for (const file of journal.files) await this.writeSyncFile(file, 'before')
      await this.syncWrite(this.file, previous)
    }
    await rm(this.journalFile(), { force: true })
  }
  applySync(state: SyncedStoreState, expectedRevision: number, files: SyncFileChange[] = []) {
    const result = this.pending.then(async () => {
      if (this.recoveryRequired) throw new Error('上次同步尚未恢复完成，请重启应用后重试。')
      if (this.revision !== expectedRevision) throw new Error('本机配置在同步期间已改变，请重试同步。')
      files = z.array(syncFileChange).max(2).parse(files)
      if (new Set(files.map(file => file.name)).size !== files.length) throw new Error('同步包含重复账号文件。')
      for (const file of files) if (await this.readOptional(path.join(path.dirname(this.file), file.name)) !== file.before) throw new Error('云账号登录在同步期间已改变，请重试。')
      const next = { ...structuredClone(this.state), ...state }
      await this.saveSyncSnapshot()
      await this.syncWrite(this.file + '.before-github-sync', this.state)
      for (const file of files) if (file.before !== undefined) await this.syncWrite(path.join(path.dirname(this.file), file.name + '.before-github-sync'), JSON.parse(file.before))
      await this.syncWrite(this.journalFile(), { version: 1, nextHash: stateHash(next), files })
      try {
        for (const file of files) await this.writeSyncFile(file, 'after')
        await this.syncWrite(this.file, next)
      } catch (error) {
        this.recoveryRequired = true
        try { await this.recoverSync(true); this.recoveryRequired = false }
        catch { throw new Error('同步写入中断，恢复副本已保留。请重启应用完成恢复后再同步。') }
        throw error
      }
      this.state = next; this.revision++
      try { await rm(this.journalFile(), { force: true }) }
      catch { this.recoveryRequired = true; throw new Error('配置已应用，但恢复记录未能清理。请重启应用后继续，避免部分写入。') }
      for (const listener of this.changes) { try { listener() } catch { /* A committed change remains committed. */ } }
    })
    this.pending = result.catch(() => {}); return result
  }
  accountUpdate<T>(action: () => Promise<T>): Promise<T> {
    const result = this.pending.then(async () => {
      if (this.recoveryRequired) throw new Error('请先重启应用完成同步恢复。')
      const value = await action(); this.revision++
      for (const listener of this.changes) { try { listener() } catch { /* Preserve committed account changes. */ } }
      return value
    })
    this.pending = result.catch(() => {}); return result
  }

  async load() {
    await this.recoverSync()
    try {
      const data = JSON.parse(await readFile(this.file, 'utf8')) as Partial<State>
      this.state = { ...fresh(), ...data }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }

  get workspace(): Workspace {
    const { hosts, commands, history } = this.state
    return { hosts, commands, history: history.filter(keepHistoryCommand) }
  }

  get resources(): Resources {
    const { keys, proxies } = this.state
    return { keys, proxies }
  }

  get library() { return libraryView(this.state) }
  hasLibraryGroup(group: string) { return hasGroup(this.state, group) }
  get downloadFolder() { return this.state.downloadFolder }
  setDownloadFolder(folder?: string) { return this.update(next => { next.downloadFolder = folder }) }

  exportConnections(item?: LibraryItem): Workspace & Pick<Backup, 'groups'> {
    if (!item) return { ...this.workspace, groups: this.state.groups }
    if (item.kind === 'host') return { hosts: [this.host(item.id)], commands: [], history: [] }
    const { group } = item
    if (!group) return { hosts: this.state.hosts, commands: [], history: [], groups: this.state.groups }
    const hosts = this.state.hosts.filter(host => nested(host.group, group))
    const groups = this.state.groups.filter(value => nested(value, group))
    if (!hosts.length && !groups.length) throw new Error('找不到该文件夹。')
    return { hosts, commands: [], history: [], groups: [...new Set([group, ...groups])] }
  }

  rememberHostSecret(expected: Host, previous: string | undefined, secret: string) {
    return this.update(next => {
      const host = next.hosts.find(item => item.id === expected.id)
      if (!host || host.auth !== expected.auth || host.host !== expected.host || host.port !== expected.port ||
        host.username !== expected.username || host.keyPath !== expected.keyPath || host.keyId !== expected.keyId ||
        next.secrets[host.id] !== previous) throw new Error('连接凭据已经更新，请在编辑连接中检查。')
      next.secrets[host.id] = secret
    })
  }

  key(id: string) {
    const key = this.state.keys.find(item => item.id === id)
    if (!key) throw new Error('找不到该 SSH 私钥。')
    return key
  }

  proxy(id: string) {
    const proxy = this.state.proxies.find(item => item.id === id)
    if (!proxy) throw new Error('找不到该代理服务器。')
    return proxy
  }

  proxySecret(id: string) { return this.state.proxySecrets[id] }

  saveKey(key: KeyProfile) {
    return this.update(next => {
      if (next.keys.some(item => item.fingerprint === key.fingerprint)) throw new Error('此密钥已经在密钥管理中。')
      next.keys.push(key)
    })
  }

  removeKey(id: string) {
    return this.update(next => {
      if (next.hosts.some(host => host.keyId === id)) throw new Error('此密钥仍被连接使用，请先修改连接。')
      next.keys = next.keys.filter(key => key.id !== id)
    })
  }

  saveProxy(input: ProxyInput, secret?: string) {
    return this.update(next => {
      const proxy: ProxyProfile = { ...input, id: input.id ?? randomUUID() }
      const previous = next.proxies.find(item => item.id === proxy.id)
      if (secret) next.proxySecrets[proxy.id] = secret
      else if (previous && (previous.host !== proxy.host || previous.port !== proxy.port || previous.kind !== proxy.kind || previous.username !== proxy.username)) {
        delete next.proxySecrets[proxy.id]
      }
      next.proxies = [...next.proxies.filter(item => item.id !== proxy.id), proxy]
    })
  }

  removeProxy(id: string) {
    return this.update(next => {
      if (next.hosts.some(host => host.proxyId === id)) throw new Error('此代理仍被连接使用，请先修改连接。')
      next.proxies = next.proxies.filter(proxy => proxy.id !== id)
      delete next.proxySecrets[id]
    })
  }

  host(id: string) {
    const host = this.state.hosts.find(host => host.id === id)
    if (!host) throw new Error('找不到该连接。')
    return host
  }

  secret(id: string) { return this.state.hosts.some(host => host.id === id) ? this.state.secrets[id] : undefined }

  missingFinalShellCredentials(inputs: HostInput[]) {
    const endpoint = (host: HostInput) => JSON.stringify([host.host.toLowerCase(), host.port, host.username, host.name])
    const configured = new Set(this.state.hosts.filter(host => this.state.secrets[host.id] || host.auth === 'agent' ||
      (host.auth === 'key' && (host.keyId || host.keyPath))).map(endpoint))
    return new Set(inputs.map(endpoint).filter(key => !configured.has(key))).size
  }
  fingerprint(endpoint: string) { return this.state.fingerprints[endpoint] }
  hostPublicKey(endpoint: string) { return this.state.hostPublicKeys[endpoint] }
  hostKeyEndpoints() { return Object.keys(this.state.hostPublicKeys) }

  private update<T>(change: (next: State) => T | Promise<T>): Promise<T> {
    const result = this.pending.then(async () => {
      if (this.recoveryRequired) throw new Error('请先重启应用完成同步恢复。')
      const next = structuredClone(this.state)
      const output = await change(next)
      await writeAtomic(this.file, next)
      this.state = next
      this.revision++
      for (const listener of this.changes) { try { listener() } catch { /* Observers must not roll back a saved change. */ } }
      return output
    })
    this.pending = result.catch(() => {})
    return result
  }

  saveHost(input: HostInput, secret?: string, importIntoFolder = false) {
    return this.update(next => {
      if (importIntoFolder) {
        if (!hasGroup(next, input.group)) throw new Error('目标文件夹已不存在。')
        const identity = connectionIdentity(input)
        const existing = next.hosts.find(host => connectionIdentity(host) === identity)
        if (existing) return existing
      }
      const host = { ...input, id: input.id ?? randomUUID() }
      if (host.jumpId === host.id) throw new Error('跳板机不能是该连接本身。')
      if (host.jumpId && !next.hosts.some(item => item.id === host.jumpId)) throw new Error('找不到所选跳板机。')
      if (host.proxyId && host.jumpId) throw new Error('代理应该配置在首跳连接上。')
      if (host.proxyId && !next.proxies.some(item => item.id === host.proxyId)) throw new Error('找不到所选代理。')
      if (host.keyId && !next.keys.some(item => item.id === host.keyId)) throw new Error('找不到所选私钥。')
      const previous = next.hosts.find(item => item.id === host.id)
      next.hosts = [...next.hosts.filter(item => item.id !== host.id), host]
      if (secret) next.secrets[host.id] = secret
      else if (previous && (previous.auth !== host.auth || previous.username !== host.username
          || previous.host !== host.host || previous.port !== host.port || previous.keyPath !== host.keyPath || previous.keyId !== host.keyId)) {
        delete next.secrets[host.id]
      }
      return host
    })
  }

  removeHost(id: string) {
    return this.changeLibrary({ action: 'delete', item: { kind: 'host', id } }).then(() => undefined)
  }

  changeLibrary(change: LibraryChange) {
    return this.update(next => {
      const groups = () => [...new Set([...next.groups, ...next.hosts.map(host => host.group)])]
      if ((change.action === 'folder' || change.action === 'paste') && !hasGroup(next, change.parent)) throw new Error('目标文件夹已不存在。')
      if (change.action === 'folder') {
        const group = childGroup(change.parent, change.name)
        if (groups().some(existing => nested(existing, group))) throw new Error('此文件夹已经存在。')
        next.groups.push(group)
      } else if (change.action === 'restore') {
        const entry = next.trash.find(entry => entry.id === change.id)
        if (!entry) throw new Error('找不到该已删除项目。')
        if (entry.hosts.some(host => next.hosts.some(active => active.id === host.id))) throw new Error('存在相同的连接，无法恢复。')
        const available = new Set([...next.hosts, ...entry.hosts].map(host => host.id))
        for (const host of entry.hosts) {
          const keyId = next.keys.some(key => key.id === host.keyId) ? host.keyId : undefined
          const proxyId = next.proxies.some(proxy => proxy.id === host.proxyId) ? host.proxyId : undefined
          if (host.keyId && !keyId) delete next.secrets[host.id]
          next.hosts.push({ ...host, keyId, proxyId, jumpId: host.jumpId && available.has(host.jumpId) ? host.jumpId : undefined })
        }
        next.groups = [...new Set([...next.groups, ...entry.groups])]
        next.trash = next.trash.filter(item => item.id !== entry.id)
      } else {
        const { item } = change
        const folder = item.kind === 'folder' ? item.group : undefined
        if (folder === '') throw new Error('请选择默认目录内的项目。')
        const hosts = item.kind === 'host' ? next.hosts.filter(host => host.id === item.id) : next.hosts.filter(host => nested(host.group, item.group))
        const folders = folder ? next.groups.filter(group => nested(group, folder)) : []
        if (!hosts.length && !folders.length) throw new Error('找不到该连接或文件夹。')
        const ids = new Set(hosts.map(host => host.id))
        const label = folder?.split(' / ').at(-1) ?? hosts[0].name
        if (change.action === 'delete') {
          next.trash.unshift({ id: randomUUID(), name: label, hosts, groups: folders })
          next.hosts = next.hosts.filter(host => !ids.has(host.id)).map(host => host.jumpId && ids.has(host.jumpId) ? { ...host, jumpId: undefined } : host)
          next.groups = next.groups.filter(group => !folders.includes(group))
        } else if (folder) {
          const sourceParent = folder.split(' / ').slice(0, -1).join(' / ')
          const parent = change.action === 'paste' ? change.parent : sourceParent
          const move = change.action === 'rename' || change.move
          let target = childGroup(parent, change.action === 'rename' ? change.name : label)
          if (move && target === folder) return libraryView(next)
          if (nested(parent, folder)) throw new Error('请选择该文件夹之外的目录。')
          if (change.action === 'paste' && !move && groups().some(group => nested(group, target))) {
            target = childGroup(parent, label + ' ' + randomUUID().slice(0, 6))
          }
          if (groups().some(group => nested(group, target))) throw new Error('目标文件夹已经存在。')
          const destination = (group: string) => hostSchema.shape.group.parse(target + group.slice(folder.length))
          const moved = folders.map(destination)
          next.groups = [...new Set([...(move ? next.groups.filter(group => !folders.includes(group)) : next.groups), target, ...moved])]
          const replacements = new Map(hosts.map(host => [host.id, move ? host.id : randomUUID()]))
          if (move) next.hosts = next.hosts.map(host => ids.has(host.id) ? { ...host, group: destination(host.group) } : host)
          else for (const host of hosts) {
            const id = replacements.get(host.id)!
            next.hosts.push({ ...host, id, group: destination(host.group), jumpId: host.jumpId ? replacements.get(host.jumpId) ?? host.jumpId : undefined })
            if (next.secrets[host.id]) next.secrets[id] = next.secrets[host.id]
          }
        } else {
          const [host] = hosts
          if (change.action === 'rename') {
            next.hosts = next.hosts.map(entry => entry.id === host.id ? { ...entry, name: change.name } : entry)
          } else if (change.move) {
            next.hosts = next.hosts.map(entry => entry.id === host.id ? { ...entry, group: change.parent } : entry)
          } else {
            const id = randomUUID()
            next.hosts.push({ ...host, id, group: change.parent })
            if (next.secrets[host.id]) next.secrets[id] = next.secrets[host.id]
          }
        }
      }
      return libraryView(next)
    })
  }

  saveFingerprint(endpoint: string, fingerprint: string, publicKey?: string) {
    return this.saveFingerprints([{ endpoint, fingerprint, publicKey }])
  }

  replaceFingerprint(endpoint: string, expected: string | undefined, fingerprint: string, publicKey?: string) {
    return this.update(next => {
      if (next.fingerprints[endpoint] !== expected) throw new Error('信任记录已更新，请重新连接后再次核对。')
      next.fingerprints[endpoint] = fingerprint
      if (publicKey) next.hostPublicKeys[endpoint] = publicKey
      else delete next.hostPublicKeys[endpoint]
    })
  }

  saveFingerprints(entries: { endpoint: string; fingerprint: string; publicKey?: string }[]) {
    return this.update(next => {
      for (const { endpoint, fingerprint, publicKey } of entries) {
        if (next.fingerprints[endpoint] && next.fingerprints[endpoint] !== fingerprint) {
          throw new Error('已保存的主机指纹发生变化。')
        }
        next.fingerprints[endpoint] = fingerprint
        if (publicKey) next.hostPublicKeys[endpoint] = publicKey
      }
    })
  }

  saveCommand(input: QuickInput) {
    return this.update(next => {
      const command = { ...input, id: input.id ?? randomUUID() }
      next.commands = [...next.commands.filter(item => item.id !== command.id), command]
      return command
    })
  }

  removeCommand(id: string) {
    return this.update(next => { next.commands = next.commands.filter(command => command.id !== id) })
  }

  async record(command: string) {
    if (!keepHistoryCommand(command)) return
    const value = command.trim()
    await this.update(next => { next.history = [value, ...next.history.filter(item => item !== value)].slice(0, 500) })
  }

  merge(backup: Backup, defaultFolder = false, destination?: string) {
    return this.update(next => {
      if (destination !== undefined && !hasGroup(next, destination)) throw new Error('目标文件夹已不存在。')
      const target = (group: string) => defaultFolder ? destination ?? '' : childGroup(destination ?? '', group)
      const existing = new Map(next.hosts.map(item => [connectionIdentity(item), item.id]))
      const ids = new Map<string, string>()
      const added: Host[] = []
      for (const input of backup.hosts) {
        const group = target(input.group)
        const old = existing.get(connectionIdentity({ ...input, group }))
        if (old) {
          if (input.id) ids.set(input.id, old)
          continue
        }
        const { keyId: _keyId, proxyId: _proxyId, ...profile } = input
        const host = { ...profile, group, id: randomUUID() }
        if (input.id) ids.set(input.id, host.id)
        existing.set(connectionIdentity(host), host.id)
        added.push(host)
      }
      next.hosts.push(...added.map(item => ({ ...item, jumpId: item.jumpId ? ids.get(item.jumpId) : undefined })))
      if (!defaultFolder && backup.groups?.length) next.groups = [...new Set([...next.groups, ...backup.groups.map(target)])]
      const commandCount = next.commands.length
      for (const command of backup.commands) {
        if (!next.commands.some(item => item.name === command.name && item.command === command.command)) {
          next.commands.push({ ...command, id: randomUUID() })
        }
      }
      next.history = [...new Set([...next.history, ...backup.history.filter(keepHistoryCommand)])].slice(0, 500)
      return { added: added.length, skipped: backup.hosts.length - added.length, commandsAdded: next.commands.length - commandCount }
    })
  }
}

export async function writeAtomic(file: string, value: unknown) {
  await mkdir(path.dirname(file), { recursive: true })
  const tmp = path.join(path.dirname(file), '.' + path.basename(file) + '.' + randomUUID())
  try {
    await writeFile(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
    await rename(tmp, file)
  } finally {
    await rm(tmp, { force: true })
  }
}

export async function readBackup(file: string) {
  if ((await stat(file)).size > 16 * 1024 * 1024) throw new Error('备份文件过大。')
  return backupSchema.parse(JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, '')))
}

export function finalShellProfile(value: Record<string, unknown>, group: string) {
  if (!value.host || value.conection_type === 2 || value.conection_type === 3 || Number(value.delete_time) > 0) return undefined
  const parsed = hostSchema.safeParse({
    name: value.name || value.host, host: value.host, port: Number(value.port || 22),
    username: value.user_name, group: (group || 'FinalShell').slice(0, 160), auth: value.secret_key_id ? 'key' : 'password',
  })
  return parsed.success ? parsed.data : undefined
}

export async function detectFinalShell(roots: string[]): Promise<ImportSource[]> {
  const sources = await Promise.all(roots.map(async root => {
    try {
      const conn = await realpath(path.join(root, 'conn'))
      const { backup, invalid } = await readFinalShell(conn)
      return backup.hosts.length ? { path: conn, hosts: backup.hosts.length, invalid } : undefined
    } catch {
      return undefined
    }
  }))
  return [...new Map(sources.flatMap(source => source ? [[source.path, source] as const] : [])).values()]
}

export async function readFinalShell(folder: string): Promise<{ backup: Backup; invalid: number }> {
  const candidate = path.join(folder, 'conn')
  const conn = await stat(candidate).then(info => info.isDirectory() ? candidate : folder, () => folder)
  const profiles: HostInput[] = []
  let invalid = 0
  let visited = 0
  async function scan(dir: string, group: string, depth: number) {
    if (depth > 12) return
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (++visited > 50000) throw new Error('连接目录项目过多。')
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        const metadata = path.join(file, 'folder.json')
        const label = await stat(metadata).then(async info => {
          if (!info.isFile() || info.size > 65536) return entry.name
          const data = JSON.parse((await readFile(metadata, 'utf8')).replace(/^\uFEFF/, '')) as { name?: unknown }
          return typeof data.name === 'string' && data.name.trim() ? data.name.trim().slice(0, 160) : entry.name
        }).catch(() => entry.name)
        await scan(file, [group, label].filter(Boolean).join(' / '), depth + 1)
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.json') && entry.name.toLowerCase() !== 'folder.json') {
        try {
          if ((await stat(file)).size > 1024 * 1024) throw new Error('Profile too large')
          const value = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, '')) as Record<string, unknown>
          const profile = finalShellProfile(value, group)
          if (profile) profiles.push(profile)
          else invalid++
        } catch {
          invalid++
        }
      }
    }
  }
  await scan(conn, '', 0)
  return { backup: { format: 'shell-workbench', version: 1, hosts: profiles, commands: [], history: [] }, invalid }
}

export function checksum(contents: Buffer) {
  return createHash('sha256').update(contents).digest('hex')
}

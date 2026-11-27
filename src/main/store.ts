import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, realpath, rename, rm, writeFile, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { type Host, type HostInput, type ImportSource, type KeyProfile, type ProxyInput, type ProxyProfile, type QuickInput, type Resources, type Workspace, hostSchema, quickSchema } from '../shared/api'

type State = Workspace & Resources & { fingerprints: Record<string, string>; hostPublicKeys: Record<string, string>; secrets: Record<string, string>; proxySecrets: Record<string, string> }
const fresh = (): State => ({ hosts: [], commands: [], history: [], keys: [], proxies: [], fingerprints: {}, hostPublicKeys: {}, secrets: {}, proxySecrets: {} })
const backupSchema = z.object({
  format: z.literal('shell-workbench'),
  version: z.literal(1),
  hosts: z.array(hostSchema).max(10000),
  commands: z.array(quickSchema).max(2000),
  history: z.array(z.string().max(8192)).max(500),
})
export type Backup = z.infer<typeof backupSchema>

export class Store {
  private state = fresh()
  private pending: Promise<unknown> = Promise.resolve()

  constructor(private readonly file: string) {}

  async load() {
    try {
      const data = JSON.parse(await readFile(this.file, 'utf8')) as Partial<State>
      this.state = { ...fresh(), ...data }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }

  get workspace(): Workspace {
    const { hosts, commands, history } = this.state
    return { hosts, commands, history }
  }

  get resources(): Resources {
    const { keys, proxies } = this.state
    return { keys, proxies }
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

  secret(id: string) { return this.state.secrets[id] }
  fingerprint(endpoint: string) { return this.state.fingerprints[endpoint] }
  hostPublicKey(endpoint: string) { return this.state.hostPublicKeys[endpoint] }
  hostKeyEndpoints() { return Object.keys(this.state.hostPublicKeys) }

  private update<T>(change: (next: State) => T): Promise<T> {
    const result = this.pending.then(async () => {
      const next = structuredClone(this.state)
      const output = change(next)
      await writeAtomic(this.file, next)
      this.state = next
      return output
    })
    this.pending = result.catch(() => {})
    return result
  }

  saveHost(input: HostInput, secret?: string) {
    return this.update(next => {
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
    return this.update(next => {
      next.hosts = next.hosts.filter(host => host.id !== id)
        .map(host => host.jumpId === id ? { ...host, jumpId: undefined } : host)
      delete next.secrets[id]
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

  record(command: string) {
    return this.update(next => { next.history = [command, ...next.history.filter(item => item !== command)].slice(0, 500) })
  }

  merge(backup: Backup, defaultFolder = false) {
    return this.update(next => {
      const endpoint = ({ host, port, username, group, name }: HostInput) =>
        JSON.stringify([host.toLowerCase(), port, username, defaultFolder ? '' : group, name])
      const existing = new Map(next.hosts.map(item => [endpoint(item), item.id]))
      const ids = new Map<string, string>()
      const added: Host[] = []
      for (const input of backup.hosts) {
        const old = existing.get(endpoint(input))
        if (old) {
          if (input.id) ids.set(input.id, old)
          continue
        }
        const { keyId: _keyId, proxyId: _proxyId, ...profile } = input
        const host = { ...profile, group: defaultFolder ? '' : profile.group, id: randomUUID() }
        if (input.id) ids.set(input.id, host.id)
        existing.set(endpoint(input), host.id)
        added.push(host)
      }
      next.hosts.push(...added.map(item => ({ ...item, jumpId: item.jumpId ? ids.get(item.jumpId) : undefined })))
      const commandCount = next.commands.length
      for (const command of backup.commands) {
        if (!next.commands.some(item => item.name === command.name && item.command === command.command)) {
          next.commands.push({ ...command, id: randomUUID() })
        }
      }
      next.history = [...new Set([...next.history, ...backup.history])].slice(0, 500)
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
  if (!value.host || value.conection_type === 2 || value.conection_type === 3) return undefined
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

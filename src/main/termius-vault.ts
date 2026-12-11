import { createHash, randomInt } from 'node:crypto'
import { utils } from 'ssh2'
import { connectionIdentity, type TermiusHostEdit, type TermiusHostInput, type TermiusHostUpdate, type TermiusItemKind, type TermiusView } from '../shared/api'
import { openTermius, resumeTermius, termiusSessionRejected, type TermiusConnection, type TermiusLogin, type TermiusResume, type WireObject } from './termius-api'

const encryptedFields = {
  host_set: ['address', 'label', 'cloud_instance_id', 'cloud_instance_type'],
  group_set: ['label'],
  sshconfig_set: ['env_variables'],
  identity_set: ['label', 'username', 'password'],
  sshconfigidentity_set: [],
  sshkeycrypt_set: ['label', 'private_key', 'public_key', 'passphrase'],
  knownhost_set: ['hostnames', 'key'],
} as const
type Collection = keyof typeof encryptedFields
type CloudId = string | number
const wireRecord = Symbol('wireRecord')
type Entry = WireObject & { id: CloudId; [wireRecord]?: WireObject }
type Snapshot = { [Key in Collection]: Map<string, Entry> }
export type CloudKey = { name: string; privateKey: string; publicKey?: string; passphrase?: string }
export type CloudFingerprint = { hosts: string; key: string; fingerprint?: string }
const collectionFor: Record<TermiusItemKind, Collection> = {
  host: 'host_set', key: 'sshkeycrypt_set', fingerprint: 'knownhost_set',
}
const collections = Object.keys(encryptedFields) as Collection[]
const blankSnapshot = () => Object.fromEntries(collections.map(name => [name, new Map()])) as Snapshot
const blankView = () => ({ hosts: [], keys: [], fingerprints: [] })
const string = (input: unknown): string | undefined => typeof input === 'string' ? input : undefined

function object(input: unknown): WireObject | undefined {
  return input !== null && typeof input === 'object' && !Array.isArray(input) ? input as WireObject : undefined
}

function remoteId(value: unknown): CloudId | undefined {
  const id = object(value)?.id ?? value
  return typeof id === 'string' && id.length <= 80 || typeof id === 'number' && Number.isSafeInteger(id) ? id as CloudId : undefined
}

function entryFrom(snapshot: Snapshot, set: Collection, value: unknown) {
  const id = remoteId(value)
  return id === undefined ? undefined : snapshot[set].get(String(id))
}

function personal(row: WireObject) {
  return row.is_shared !== true && row.encrypted_with == null
}

export function hostFingerprint(publicKey?: string) {
  if (!publicKey) return undefined
  const result = utils.parseKey(publicKey)
  if (result instanceof Error || Array.isArray(result)) return undefined
  return 'SHA256:' + createHash('sha256').update(result.getPublicSSH()).digest('base64').replace(/=+$/, '')
}

function revision(entry: Entry) {
  const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical) : object(value)
    ? Object.fromEntries(Object.entries(value as WireObject).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)])) : value
  return createHash('sha256').update(JSON.stringify(canonical(entry))).digest('hex')
}

function hostRecords(snapshot: Snapshot, row: Entry) {
  const config = entryFrom(snapshot, 'sshconfig_set', row.ssh_config)
  const links = config ? [...snapshot.sshconfigidentity_set.values()].filter(item => String(remoteId(item.ssh_config)) === String(config.id)) : []
  const identity = entryFrom(snapshot, 'identity_set', links[0]?.identity ?? config?.identity)
  return { config, links, identity }
}

function hostRevision(snapshot: Snapshot, row: Entry) {
  const { config, links, identity } = hostRecords(snapshot, row)
  return revision({ id: row.id, host: row, config, links, identity, group: groupName(snapshot, row.group),
    key: entryFrom(snapshot, 'sshkeycrypt_set', identity?.ssh_key) })
}

function groupName(snapshot: Snapshot, value: unknown) {
  const names: string[] = []
  const visited = new Set<CloudId>()
  let group = entryFrom(snapshot, 'group_set', value)
  while (group && !visited.has(group.id) && names.length < 24) {
    visited.add(group.id)
    if (typeof group.label === 'string' && group.label) names.unshift(group.label)
    group = entryFrom(snapshot, 'group_set', group.parent_group)
  }
  return names.join(' / ')
}

function sshHost(snapshot: Snapshot, row: Entry) {
  const { config, identity } = hostRecords(snapshot, row)
  if (!config || typeof row.address !== 'string' || !row.address) return undefined
  const port = Number(config.port || 22)
  if (!Number.isInteger(port) || port < 1 || port > 65535) return undefined
  return {
    id: String(row.id), host: row.address, name: string(row.label) || row.address, port,
    username: string(identity?.username) || '', group: groupName(snapshot, row.group),
    revision: hostRevision(snapshot, row), password: string(identity?.password), key: remoteId(identity?.ssh_key),
  }
}

export class TermiusVault {
  private data = blankSnapshot()
  private connection?: TermiusConnection
  private cursor?: string
  private refreshed?: number
  private error?: string
  private timer?: NodeJS.Timeout
  private pending: Promise<unknown> = Promise.resolve()
  private stopped = false
  private forget?: () => Promise<void>

  constructor(private readonly deviceId: () => Promise<string>, private readonly notify: (view: TermiusView) => void,
    private readonly connect = openTermius) {}

  view(): TermiusView {
    if (!this.connection) return blankView()
    return {
      email: this.connection.email, refreshed: this.refreshed, error: this.error,
      hosts: [...this.data.host_set.values()].flatMap(row => {
        const host = sshHost(this.data, row)
        if (!host) return []
        const { password: _password, key: _key, ...display } = host
        return [display]
      }).sort((a, b) => a.name.localeCompare(b.name)),
      keys: [...this.data.sshkeycrypt_set.values()].map(row => ({
        id: String(row.id), name: string(row.label) || 'SSH 密钥', fingerprint: hostFingerprint(string(row.public_key)),
      })),
      fingerprints: [...this.data.knownhost_set.values()].map(row => ({
        id: String(row.id), hosts: string(row.hostnames) || '', fingerprint: hostFingerprint(string(row.key)),
      })),
    }
  }

  get accountId() { return this.connection?.accountId }
  get accountEmail() { return this.connection?.email }

  login(credentials: TermiusLogin, persist?: (data: TermiusResume) => Promise<void>) {
    return this.run(async () => {
      if (this.connection) throw new Error('请先退出当前 Termius 账号。')
      const connection = await this.connect(credentials, await this.deviceId())
      if (this.stopped) {
        connection.close()
        throw new Error('工作台已关闭。')
      }
      this.connection = connection
      try {
        await this.sync(true)
      } catch (error) {
        this.disconnect()
        throw error
      }
      if (connection.resume && persist) {
        try { await persist(connection.resume) }
        catch { this.error = '本机无法保存 Termius 会话，关闭应用后需重新登录。'; this.notify(this.view()) }
      }
      this.schedule()
      return this.view()
    })
  }

  restore(load: () => Promise<TermiusConnection | undefined>, forget: () => Promise<void>) {
    return this.run(async () => {
      this.forget = forget
      if (this.connection || this.stopped) return
      const connection = await load()
      if (!connection) return
      if (this.stopped) { connection.close(); return }
      this.connection = connection
      this.notify(this.view())
      try { await this.sync(true) }
      catch (error) {
        if (await this.expire(error)) return
        this.error = '暂未连上 Termius，将自动重试。'
        this.notify(this.view())
      }
      this.schedule()
    })
  }

  logout() { return this.run(async () => { await this.forget?.(); this.disconnect() }) }

  adoptSession(resume?: TermiusResume, stillCurrent?: () => Promise<boolean>) {
    return this.run(async () => {
      if (stillCurrent && !await stillCurrent()) return
      this.disconnect()
      if (!resume || this.stopped) return
      this.connection = resumeTermius(resume)
      this.notify(this.view())
      try { await this.sync(true) }
      catch (error) {
        if (await this.expire(error)) return
        this.error = 'Termius 登录已恢复，暂未连上服务，将自动重试。'; this.notify(this.view())
      }
      this.schedule()
    })
  }

  dispose() {
    this.stopped = true
    this.disconnect()
  }

  refresh() {
    return this.run(async () => {
      try { return await this.sync(true) }
      catch (error) {
        if (await this.expire(error)) throw new Error('Termius 会话已过期，请重新登录。')
        throw error
      }
    })
  }

  localHost(id: string) {
    const row = this.data.host_set.get(id)
    const host = row && sshHost(this.data, row)
    if (!host) throw new Error('Termius 连接不存在或不使用 SSH。')
    return { ...host, key: host.key == null ? undefined : this.localKey(String(host.key)) }
  }

  localKey(id: string): CloudKey {
    const row = this.data.sshkeycrypt_set.get(id)
    const privateKey = string(row?.private_key)
    if (!row || !privateKey) throw new Error('这条 Termius 密钥没有可复制的私钥。')
    return { name: string(row.label) || 'SSH 密钥', privateKey, publicKey: string(row.public_key), passphrase: string(row.passphrase) }
  }

  localFingerprint(id: string): CloudFingerprint {
    const row = this.data.knownhost_set.get(id)
    const hosts = string(row?.hostnames), key = string(row?.key)
    if (!hosts || !key) throw new Error('此 Termius 主机指纹无法读取。')
    return { hosts, key, fingerprint: hostFingerprint(key) }
  }

  fingerprintsFor(host: string, port: number) {
    const address = host.toLowerCase()
    const names = port === 22 ? [address, `[${address}]:22`] : [`[${address}]:${port}`]
    return this.view().fingerprints.filter(item => item.hosts.toLowerCase().split(',').some(name => names.includes(name.trim())))
      .flatMap(item => item.fingerprint ? [item.fingerprint] : [])
  }

  editHost(id: string, expectedEmail: string): Promise<TermiusHostEdit> {
    const account = this.accountId
    return this.run(async () => {
      try {
        this.checkEditorAccount(account, expectedEmail)
        await this.sync(true)
        const row = this.data.host_set.get(id)
        const host = row && sshHost(this.data, row)
        if (!host) throw new Error('Termius 连接不存在或不使用 SSH。')
        const { password, key, ...display } = host
        return { host: display, email: this.accountEmail!, hasPassword: !!password,
          key: key == null ? undefined : String(key), keys: this.view().keys,
          groups: [...new Set([...this.data.group_set.values()].map(row => groupName(this.data, row.id)))].filter(Boolean).sort() }
      } catch (error) {
        if (await this.expire(error)) throw new Error('Termius 会话已过期，请重新登录。')
        throw error
      }
    })
  }

  updateHost(input: TermiusHostUpdate) {
    const account = this.accountId
    return this.run(async () => {
      try {
        this.checkEditorAccount(account, input.email)
        await this.sync(true)
        const row = this.data.host_set.get(input.id)
        const host = row && sshHost(this.data, row)
        if (!row || !host) throw new Error('此 Termius 连接已不存在，请刷新后确认。')
        if (input.revision !== host.revision) throw new Error('该 Termius 连接或关联凭据已被别处修改，请重新读取后再编辑。')
        const { config, links, identity } = hostRecords(this.data, row)
        if (!config) throw new Error('Termius 连接不存在或不使用 SSH。')
        const groupPath = input.group.split(' / ').map(part => part.trim()).filter(Boolean).join(' / ')
        if (input.authentication.mode === 'keep' && input.name === host.name && input.host === host.host &&
            input.port === host.port && input.username === host.username && groupPath === host.group) return this.view()
        const draft: WireObject = {}
        const make = this.writeWith(draft)
        let group: CloudId | null = remoteId(row.group) ?? null
        if (groupPath !== host.group) {
          group = null
          const groups = new Map([...this.data.group_set.values()].map(row => [groupName(this.data, row.id), row.id]))
          let name = ''
          for (const label of groupPath.split(' / ').filter(Boolean)) {
            name = name ? name + ' / ' + label : label
            group = groups.get(name) ?? make('group_set', { label }, { parent_group: group, ssh_config: null, telnet_config: null })
          }
        }
        let configId: CloudId = config.id
        const authentication = input.authentication
        const changeIdentity = authentication.mode !== 'keep' || input.username !== host.username
        if (changeIdentity || input.port !== host.port) {
          // Configurations and identities may be used by other hosts or groups.
          // Copy on write keeps their credentials and advanced settings untouched.
          let identityId = identity?.id
          if (changeIdentity) {
            const parts = identity ? this.recordParts('identity_set', identity) : { fields: { is_visible: false }, relations: {} }
            const fields: WireObject = { ...parts.fields, username: input.username, is_visible: false }
            const relations: WireObject = { ...parts.relations }
            if (authentication.mode !== 'keep') {
              fields.password = authentication.mode === 'password' ? authentication.password : ''
              const key = authentication.mode === 'key' ? this.data.sshkeycrypt_set.get(authentication.key) : undefined
              if (authentication.mode === 'key' && !key) throw new Error('Termius Vault 中的密钥已不存在。')
              relations.ssh_key = key?.id ?? null
            }
            identityId = make('identity_set', fields, relations)
          }
          const parts = this.recordParts('sshconfig_set', config)
          const relations = { ...parts.relations }
          if (identityId !== undefined && (!links.length || 'identity' in relations)) relations.identity = identityId
          configId = make('sshconfig_set', { ...parts.fields, port: input.port }, relations)
          for (const [index, link] of links.entries()) {
            const copied = this.recordParts('sshconfigidentity_set', link)
            make('sshconfigidentity_set', copied.fields, { ...copied.relations, ssh_config: configId,
              ...(index === 0 && identityId !== undefined ? { identity: identityId } : {}) })
          }
          if (!links.length && identityId !== undefined) make('sshconfigidentity_set', {}, { ssh_config: configId, identity: identityId })
        }
        this.writeExisting(draft, 'host_set', row, { label: input.name, address: input.host }, { group, ssh_config: configId })
        const matches = () => {
          const current = this.data.host_set.get(input.id)
          const saved = current && sshHost(this.data, current)
          if (!saved || saved.name !== input.name || saved.host !== input.host || saved.port !== input.port ||
              saved.username !== input.username || saved.group !== groupPath) return false
          if (authentication.mode === 'password') return saved.password === authentication.password && saved.key == null
          if (authentication.mode === 'key') return String(saved.key) === authentication.key && !saved.password
          if (authentication.mode === 'agent') return saved.key == null && !saved.password
          return saved.password === host.password && saved.key === host.key
        }
        let pushFailure: unknown
        try { await this.requireConnection().push({ last_synced: this.cursor, delete_sets: {}, ...draft }) }
        catch (error) {
          if (termiusSessionRejected(error)) throw error
          pushFailure = error
        }
        try { await this.sync(true) }
        catch (error) {
          if (termiusSessionRejected(error)) throw error
          throw new Error('Termius 保存结果暂无法确认，请保留修改并重新读取云端状态后核对，勿重复提交。')
        }
        if (!matches()) {
          if (pushFailure) throw new Error('Termius 同步未确认成功，修改仍保留在编辑窗口，请重新读取云端状态后核对。')
          throw new Error('Termius 返回的连接与本次修改不一致，请重新读取后核对。')
        }
        return this.view()
      } catch (error) {
        if (await this.expire(error)) throw new Error('Termius 会话已过期，请重新登录。')
        throw error
      }
    })
  }

  private checkEditorAccount(account: string | undefined, email: string) {
    this.requireAccount(account)
    if (this.accountEmail?.toLowerCase() !== email.toLowerCase()) throw new Error('Termius 登录账号已变化，请确认后重试。')
  }

  private recordParts(set: Collection, entry: Entry) {
    const connection = this.requireConnection()
    const wire = entry[wireRecord] ?? entry
    const metadata = new Set(['id', 'local_id', 'created_at', 'updated_at', 'is_shared', 'encrypted_with', 'content'])
    if (typeof wire.content === 'string') {
      const fields = object(JSON.parse(connection.decrypt(wire.content, false)))
      if (!fields) throw new Error('Termius Vault 返回了未知的记录格式。')
      const relations = Object.fromEntries(Object.entries(wire).filter(([key]) => !metadata.has(key)))
      return { fields, relations }
    }
    const relationKeys = new Set(['group', 'parent_group', 'ssh_config', 'telnet_config', 'identity', 'ssh_key', 'proxy', 'jump_host', 'gateway'])
    const relations = Object.fromEntries(Object.entries(wire).filter(([key]) => !metadata.has(key) && relationKeys.has(key)))
    const fields = Object.fromEntries(Object.entries(entry).filter(([key]) => !metadata.has(key) && !relationKeys.has(key)))
    return { fields, relations }
  }

  private writeExisting(draft: WireObject, set: Collection, entry: Entry, fields: WireObject, relations: WireObject) {
    const connection = this.requireConnection()
    const wire = entry[wireRecord] ?? entry
    const original = this.recordParts(set, entry)
    let updated: WireObject
    if (typeof wire.content === 'string') {
      updated = { ...wire, ...relations, content: connection.encrypt(JSON.stringify({ ...original.fields, ...fields }), false) }
    } else {
      const encrypted = Object.fromEntries(Object.entries(fields).map(([key, value]) => [key,
        typeof value === 'string' && (encryptedFields[set] as readonly string[]).includes(key) ? connection.encrypt(value, true) : value]))
      updated = { ...wire, ...encrypted, ...relations }
    }
    draft[set] = [updated]
  }

  saveHost(input: TermiusHostInput, material?: CloudKey, accountId = this.accountId, skipExisting = false) {
    return this.run(async () => {
      this.requireAccount(accountId)
      await this.sync(false)
      if (skipExisting) {
        const identity = connectionIdentity(input)
        const view = this.view()
        if (view.hosts.some(host => connectionIdentity(host) === identity)) return view
      }
      const draft: WireObject = {}
      const make = this.writeWith(draft)
      const key = material ? make('sshkeycrypt_set', {
        label: material.name, private_key: material.privateKey, public_key: material.publicKey, passphrase: material.passphrase,
      }) : input.key ? this.data.sshkeycrypt_set.get(input.key)?.id : undefined
      if (input.key && key === undefined) throw new Error('Termius Vault 中的密钥已不存在。')
      const identity = make('identity_set', { label: input.name, username: input.username, password: input.password,
        is_visible: false }, { ssh_key: key ?? null })
      const config = make('sshconfig_set', { port: input.port, charset: 'UTF-8' })
      make('sshconfigidentity_set', {}, { ssh_config: config, identity })
      let group: string | number | null = null
      if (input.group.trim()) {
        const groups = new Map([...this.data.group_set.values()].map(row => [groupName(this.data, row.id), row.id]))
        group = groups.get(input.group) ?? null
        if (group === null) {
          let name = ''
          for (const label of input.group.split(' / ').filter(Boolean)) {
            name = name ? name + ' / ' + label : label
            group = groups.get(name) ?? make('group_set', { label }, { parent_group: group, ssh_config: null, telnet_config: null })
          }
        }
      }
      const ref = make('host_set', { label: input.name, address: input.host }, { group, ssh_config: config, telnet_config: null })
      return this.pushCreated(draft, 'host_set', ref)
    })
  }

  saveKey(key: CloudKey, accountId = this.accountId) {
    return this.run(async () => {
      this.requireAccount(accountId)
      await this.sync(false)
      const fingerprint = hostFingerprint(key.publicKey)
      if (fingerprint && this.view().keys.some(item => item.fingerprint === fingerprint)) return this.view()
      const draft: WireObject = {}
      const ref = this.writeWith(draft)('sshkeycrypt_set', { label: key.name, private_key: key.privateKey,
        public_key: key.publicKey, passphrase: key.passphrase })
      return this.pushCreated(draft, 'sshkeycrypt_set', ref)
    })
  }

  saveFingerprint(hosts: string, key: string, accountId = this.accountId) {
    return this.run(async () => {
      this.requireAccount(accountId)
      await this.sync(false)
      if (!hostFingerprint(key)) throw new Error('此记录缺少可用于同步的 SSH 主机公钥。')
      if ([...this.data.knownhost_set.values()].some(row => row.hostnames === hosts && row.key === key)) return this.view()
      const draft: WireObject = {}
      const ref = this.writeWith(draft)('knownhost_set', { hostnames: hosts, key })
      return this.pushCreated(draft, 'knownhost_set', ref)
    })
  }

  remove(kind: TermiusItemKind, id: string, expectedRevision?: string) {
    return this.run(async () => {
      const set = collectionFor[kind]
      const before = this.data[set].get(id)
      if (!before) throw new Error('此 Termius 条目已经不存在。')
      const itemRevision = (entry: Entry) => kind === 'host' ? hostRevision(this.data, entry) : revision(entry)
      const check = expectedRevision ?? itemRevision(before)
      await this.sync(true)
      const current = this.data[set].get(id)
      if (!current) return this.view()
      if (check !== itemRevision(current)) throw new Error('该云端条目已被别处修改。请刷新后再次确认。')
      await this.requireConnection().push({ last_synced: this.cursor, delete_sets: { [set]: [current.id] } })
      await this.sync(true)
      if (this.data[set].has(id)) throw new Error('Termius 尚未确认删除，请刷新核对。')
      return this.view()
    })
  }

  private writeWith(draft: WireObject) {
    const connection = this.requireConnection()
    const ids = new Set<number>()
    return (set: Collection, fields: WireObject, relations: WireObject = {}) => {
      let localId: number
      do { localId = randomInt(1, 2147483647) } while (ids.has(localId))
      ids.add(localId)
      const common = { local_id: localId, is_shared: false, encrypted_with: null }
      let row: WireObject
      if (connection.schema === 'v5') row = { ...common, content: connection.encrypt(JSON.stringify({ version: 1, ...fields }), false), ...relations }
      else {
        const legacy = Object.fromEntries(Object.entries(fields).map(([key, value]) => [
          key, typeof value === 'string' && (encryptedFields[set] as readonly string[]).includes(key)
            ? connection.encrypt(value, true) : value,
        ]))
        row = { ...common, ...legacy, ...relations }
      }
      const rows = draft[set]
      draft[set] = Array.isArray(rows) ? [...rows, row] : [row]
      return set + '/' + localId
    }
  }

  private async pushCreated(draft: WireObject, set: Collection, ref: string) {
    const connection = this.requireConnection()
    const ack = await connection.push({ last_synced: this.cursor, delete_sets: {}, ...draft })
    const localId = ref.split('/')[1]
    const rows = ack[set]
    const created = Array.isArray(rows) ? rows.find(item => String(object(item)?.local_id) === localId) : undefined
    await this.sync(true)
    if (created == null || !entryFrom(this.data, set, created)) {
      throw new Error('已请求写入，但服务端未返回可核对的记录编号。请先刷新确认，避免重复创建。')
    }
    return this.view()
  }

  private async sync(full: boolean) {
    const connection = this.requireConnection()
    const cursor = full ? undefined : this.cursor
    const reply = await connection.pull(cursor)
    if (connection !== this.connection) throw new Error('Termius 会话已关闭。')
    const data = cursor ? Object.fromEntries(collections.map(set => [set, new Map(this.data[set])])) as Snapshot : blankSnapshot()
    const deleted = object(reply.delete_sets) ?? object(reply.deleted_sets)
    for (const set of collections) {
      const rows = reply[set]
      if (Array.isArray(rows)) for (const input of rows) {
        const row = object(input)
        const id = remoteId(row?.id)
        if (!row || id === undefined || !personal(row)) continue
        let fields: WireObject
        if (typeof row.content === 'string') {
          const decoded = object(JSON.parse(connection.decrypt(row.content, false)))
          if (!decoded) throw new Error('Termius Vault 返回了未知的记录格式。')
          fields = decoded
        } else fields = Object.fromEntries(encryptedFields[set].flatMap(key => typeof row[key] === 'string'
          ? [[key, row[key] ? connection.decrypt(row[key], true) : row[key]]] : []))
        data[set].set(String(id), { ...row, ...fields, id, [wireRecord]: row })
      }
      const removed = deleted?.[set]
      if (Array.isArray(removed)) for (const id of removed) data[set].delete(String(remoteId(id)))
    }
    this.data = data
    this.cursor = string(reply.now)?.slice(0, 19)
    this.error = undefined
    this.refreshed = Date.now()
    const view = this.view()
    this.notify(view)
    return view
  }

  private requireConnection() {
    if (!this.connection || this.stopped) throw new Error('请先登录 Termius。')
    return this.connection
  }

  private requireAccount(expected?: string) {
    if (this.requireConnection().accountId !== expected) throw new Error('Termius 账号已切换，请重新选择要复制的条目。')
  }

  private disconnect() {
    clearTimeout(this.timer)
    this.connection?.close()
    this.connection = undefined
    this.cursor = undefined
    this.refreshed = undefined
    this.error = undefined
    this.data = blankSnapshot()
    this.notify(this.view())
  }

  private async expire(error: unknown) {
    if (!termiusSessionRejected(error)) return false
    await this.forget?.().catch(() => {})
    this.disconnect()
    return true
  }

  private run<T>(action: () => T | Promise<T>) {
    const result = this.pending.then(action)
    this.pending = result.catch(() => {})
    return result
  }

  private schedule() {
    clearTimeout(this.timer)
    if (!this.connection || this.stopped) return
    this.timer = setTimeout(() => {
      void this.run(async () => {
        if (!this.connection || this.stopped) return
        try { await this.sync(false) }
        catch (error) {
          if (await this.expire(error)) return
          this.error = '自动同步暂不可用，保留最近读取的数据。'; this.notify(this.view())
        }
      }).finally(() => this.schedule())
    }, this.error ? 15000 : 5000)
    this.timer.unref()
  }
}

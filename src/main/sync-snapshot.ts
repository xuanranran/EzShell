import { createHash } from 'node:crypto'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { utils } from 'ssh2'
import { hostSchema, proxySchema, quickSchema, secretSchema, type Host, type KeyProfile } from '../shared/api'
import { isSyncPreference, type SyncPreferences } from '../shared/github-sync'
import { readPrivateKey, publicIdentity } from './keys'
import { Store, type SyncedStoreState, type SyncFileChange } from './store'
import { termiusResumeSchema, type TermiusResume } from './termius-api'
import { finalShellSessionSchema, type FinalShellSession } from './finalshell-account'
import { canonical, type SyncDocument, type SyncValue } from './sync-vault'

const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const identity = z.string().uuid()
const trustIdentity = z.union([
  z.tuple([hostSchema.shape.host, hostSchema.shape.port]),
  z.tuple([z.literal('termius'), termiusResumeSchema.shape.accountId, hostSchema.shape.host, hostSchema.shape.port]),
])
const trustEndpoint = z.string().max(1024).refine(value => {
  try { return trustIdentity.safeParse(JSON.parse(value)).success } catch { return false }
})
const hostValue = z.object({ host: hostSchema.extend({ id: identity }), secret: secretSchema.optional() }).strict()
const proxyValue = z.object({ proxy: proxySchema.extend({ id: identity }), secret: z.string().max(4096).optional() }).strict()
const keyValue = z.object({ id: identity, name: z.string().max(160), privateKey: z.string().min(1).max(1024 * 1024),
  publicKey: z.string().max(65536), fingerprint: z.string().max(256) }).strict()
export const syncPreferencesSchema = z.record(z.string().refine(isSyncPreference), z.string().max(8192))
  .refine(value => Object.keys(value).length < 100)
const recentValues = (preferences: SyncPreferences) => {
  try { return z.array(z.string().max(512)).max(12).parse(JSON.parse(preferences['recent-connections'] ?? '[]')) }
  catch { return [] }
}
export class SyncSnapshotAdapter {
  constructor(private readonly store: Store, private readonly directory: string,
    private readonly protect: (value: string) => Promise<string>, private readonly unprotect: (value: string) => Promise<string>,
    private readonly applied: (preferences: SyncPreferences, resume: TermiusResume | undefined, sessionChanged: boolean,
      finalShell?: FinalShellSession, finalShellChanged?: boolean) => void) {}
  private sessionFile() { return path.join(this.directory, 'termius-session.json') }
  private finalShellFile() { return path.join(this.directory, 'finalshell-session.json') }
  private async readSessionFile(file = this.sessionFile()) {
    try {
      if ((await stat(file)).size > 128 * 1024) throw new Error('云账号登录文件过大。')
      return await readFile(file, 'utf8')
    } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error }
  }
  async capture() {
    const { state, revision } = this.store.captureSync()
    const values: Record<string, SyncValue> = {}
    const savedKeys = new Map<string, KeyProfile>(state.keys.map(key => [key.id, key]))
    for (const host of state.hosts) {
      const encoded = state.secrets[host.id]
      const secret = encoded ? secretSchema.parse(JSON.parse(await this.unprotect(encoded))) : undefined
      const profile = { ...host }
      if (profile.auth === 'key' && !profile.keyId && profile.keyPath) {
        const privateKey = await readPrivateKey(profile.keyPath)
        const publicKey = publicIdentity(privateKey, secret?.passphrase ?? '')
        const hash = digest('ezshell-key:' + profile.id)
        const keyId = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`
        savedKeys.set(keyId, { id: keyId, name: profile.name, path: profile.keyPath, ...publicKey }); profile.keyId = keyId
      }
      delete profile.keyPath
      values['host:' + profile.id] = { host: profile, ...(secret ? { secret } : {}) } as SyncValue
    }
    for (const key of savedKeys.values()) {
      values['key:' + key.id] = { id: key.id, name: key.name, privateKey: (await readPrivateKey(key.path)).toString('utf8'), publicKey: key.publicKey, fingerprint: key.fingerprint }
    }
    for (const proxy of state.proxies) {
      const secret = state.proxySecrets[proxy.id] ? await this.unprotect(state.proxySecrets[proxy.id]) : undefined
      values['proxy:' + proxy.id] = { proxy, ...(secret ? { secret } : {}) } as SyncValue
    }
    for (const command of state.commands) values['command:' + command.id] = command
    for (const group of state.groups) values['group:' + digest(group)] = group
    for (const command of state.history) values['history:' + digest(command)] = command
    for (const [endpoint, fingerprint] of Object.entries(state.fingerprints)) values['trust:' + digest(endpoint)] = {
      endpoint, fingerprint, ...(state.hostPublicKeys[endpoint] ? { publicKey: state.hostPublicKeys[endpoint] } : {}) }
    const preferences = syncPreferencesSchema.parse(state.syncPreferences ?? {})
    for (const [key, value] of Object.entries(preferences)) if (key !== 'recent-connections') values['preference:' + digest(key)] = { key, value }
    for (const recent of recentValues(preferences)) values['recent:' + digest(recent)] = recent
    const session = await this.readSessionFile()
    if (session) {
      const resume = termiusResumeSchema.parse(JSON.parse(await this.unprotect(z.string().max(128 * 1024).parse(JSON.parse(session)))))
      values['termius:account'] = resume as unknown as SyncValue
    }
    const finalShellSession = await this.readSessionFile(this.finalShellFile())
    if (finalShellSession) {
      const saved = finalShellSessionSchema.parse(JSON.parse(await this.unprotect(z.string().max(128 * 1024).parse(JSON.parse(finalShellSession)))))
      // Refresh times are local status, not account changes. Synchronizing them
      // would create conflicts when two devices pull the same account.
      values['finalshell:account'] = { version: saved.version, credentials: saved.credentials }
    }
    return { values: JSON.parse(JSON.stringify(values)) as Record<string, SyncValue>, revision, session, finalShellSession }
  }
  validate(document: SyncDocument) {
    const state: SyncedStoreState = { hosts: [], commands: [], history: [], keys: [], proxies: [], groups: [],
      secrets: {}, proxySecrets: {}, fingerprints: {}, hostPublicKeys: {}, syncPreferences: {} }
    const keys: z.infer<typeof keyValue>[] = []
    const hostSecrets = new Map<string, z.infer<typeof secretSchema>>()
    const proxySecrets = new Map<string, string>()
    let resume: TermiusResume | undefined
    let finalShell: FinalShellSession | undefined
    const records = Object.entries(document.records).filter(([, record]) => !record.deleted).sort((a, b) => b[1].updated - a[1].updated || a[0].localeCompare(b[0]))
    const recent: string[] = []
    for (const [key, record] of records) {
      const value = record.value
      const kind = key.split(':')[0]
      try { switch (kind) {
        case 'host': { const item = hostValue.parse(value); if (key !== 'host:' + item.host.id) throw new Error('设备连接的记录 ID 不匹配。'); delete item.host.keyPath; state.hosts.push(item.host as Host); if (item.secret) hostSecrets.set(item.host.id, item.secret); break }
        case 'proxy': { const item = proxyValue.parse(value); if (key !== 'proxy:' + item.proxy.id) throw new Error('代理的记录 ID 不匹配。'); state.proxies.push(item.proxy); if (item.secret !== undefined) proxySecrets.set(item.proxy.id, item.secret); break }
        case 'key': { const item = keyValue.parse(value); if (key !== 'key:' + item.id) throw new Error('SSH 密钥的记录 ID 不匹配。'); keys.push(item); break }
        case 'command': { const item = quickSchema.extend({ id: identity }).parse(value); if (key !== 'command:' + item.id) throw new Error('快捷命令的记录 ID 不匹配。'); state.commands.push(item); break }
        case 'group': state.groups.push(hostSchema.shape.group.min(1).parse(value)); break
        case 'history': if (state.history.length < 500) state.history.push(z.string().max(8192).parse(value)); break
        case 'recent': recent.push(z.string().max(512).parse(value)); break
        case 'preference': { const item = z.object({ key: z.string().refine(isSyncPreference), value: z.string().max(8192) }).parse(value); state.syncPreferences![item.key] = item.value; break }
        case 'termius': if (key !== 'termius:account') throw new Error('Termius 登录记录无效。'); resume = termiusResumeSchema.parse(value); break
        case 'finalshell': {
          if (key !== 'finalshell:account') throw new Error('FinalShell 登录记录无效。')
          finalShell = finalShellSessionSchema.parse(value); break
        }
        case 'trust': { const item = z.object({ endpoint: trustEndpoint, fingerprint: z.string().max(256), publicKey: z.string().max(65536).optional() }).parse(value); state.fingerprints[item.endpoint] = item.fingerprint; if (item.publicKey) state.hostPublicKeys[item.endpoint] = item.publicKey; break }
      } } catch (error) {
        if (error instanceof z.ZodError) {
          const labels: Record<string, string> = { host: '设备连接', proxy: '代理', key: 'SSH 密钥', command: '快捷命令',
            group: '连接目录', history: '命令历史', recent: '快速连接', preference: '偏好设置', termius: 'Termius 登录',
            finalshell: 'FinalShell 登录', trust: 'SSH 主机指纹' }
          throw new Error(`同步配置中的${labels[kind] ?? '记录'}格式无效，本机配置已保留。`)
        }
        throw error
      }
    }
    const hostIds = new Set(state.hosts.map(host => host.id))
    const validRecent = recent.filter(value => {
      if (identity.safeParse(value).success) return hostIds.has(value)
      try { return z.tuple([z.literal('termius'), z.string().min(1).max(254), z.string().min(1).max(80)]).safeParse(JSON.parse(value)).success } catch { return false }
    })
    state.syncPreferences!['recent-connections'] = JSON.stringify([...new Set(validRecent)].slice(0, 12))
    if (state.hosts.length > 10000 || keys.length > 1000 || state.proxies.length > 1000 || state.commands.length > 2000 || state.groups.length > 10000) throw new Error('同步配置数量超过限制。')
    const unique = (items: { id: string }[]) => new Set(items.map(item => item.id)).size === items.length
    if (![state.hosts, keys, state.proxies, state.commands].every(items => unique(items))) throw new Error('保险库包含重复的配置 ID。')
    for (const key of keys) {
      const parsed = utils.parseKey(key.publicKey)
      if (parsed instanceof Error || Array.isArray(parsed) || 'SHA256:' + createHash('sha256').update(parsed.getPublicSSH()).digest('base64').replace(/=+$/, '') !== key.fingerprint) throw new Error('同步 SSH 公钥与指纹不匹配。')
      const privateKey = utils.parseKey(key.privateKey)
      if (privateKey instanceof Error) {
        if (!/^Encrypted .*private.*key detected, but no passphrase given$/i.test(privateKey.message)) throw new Error('同步 SSH 私钥格式无法识别。')
      } else if (Array.isArray(privateKey) || !privateKey.isPrivateKey() || !privateKey.getPublicSSH().equals(parsed.getPublicSSH())) throw new Error('同步 SSH 私钥与公钥不匹配。')
    }
    for (const host of state.hosts) {
      if ((host.keyId && !keys.some(key => key.id === host.keyId)) || (host.proxyId && !state.proxies.some(proxy => proxy.id === host.proxyId)) ||
        (host.jumpId && !state.hosts.some(item => item.id === host.jumpId))) throw new Error('同步配置引用了已删除的密钥、代理或跳板机，请处理对应配置后重试。')
    }
    return { state, keys, hostSecrets, proxySecrets, resume, finalShell }
  }
  async assertUnchanged(expected: Awaited<ReturnType<SyncSnapshotAdapter['capture']>>) {
    if (this.store.captureSync().revision !== expected.revision || await this.readSessionFile() !== expected.session ||
      await this.readSessionFile(this.finalShellFile()) !== expected.finalShellSession) throw new Error('本机配置在同步期间已改变，请重试同步。')
  }
  async apply(document: SyncDocument, expected: Awaited<ReturnType<SyncSnapshotAdapter['capture']>>) {
    const { state, keys, hostSecrets, proxySecrets, resume, finalShell } = this.validate(document)
    await this.assertUnchanged(expected)
    const keyDirectory = path.join(this.directory, 'keys')
    await mkdir(keyDirectory, { recursive: true, mode: 0o700 })
    for (const key of keys) {
      const file = path.join(keyDirectory, key.id + '-sync-' + digest(key.privateKey).slice(0, 24))
      try { await writeFile(file, key.privateKey, { flag: 'wx', mode: 0o600 }) }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        if (digest(await readFile(file, 'utf8')) !== digest(key.privateKey)) throw new Error('同步私钥的本机副本不匹配。') }
      state.keys.push({ id: key.id, name: key.name, path: file, publicKey: key.publicKey, fingerprint: key.fingerprint })
    }
    for (const [id, secret] of hostSecrets) state.secrets[id] = await this.protect(JSON.stringify(secret))
    for (const [id, secret] of proxySecrets) state.proxySecrets[id] = await this.protect(secret)
    const previousResume = expected.values['termius:account']
    const sessionChanged = canonical(previousResume) !== canonical(resume)
    const files: SyncFileChange[] = []
    if (sessionChanged) {
      const after = resume ? JSON.stringify(await this.protect(JSON.stringify(resume)), null, 2) + '\n' : undefined
      files.push({ name: 'termius-session.json', before: expected.session, after })
    }
    const finalShellChanged = canonical(expected.values['finalshell:account']) !== canonical(finalShell)
    if (finalShellChanged) {
      const after = finalShell ? JSON.stringify(await this.protect(JSON.stringify(finalShell)), null, 2) + '\n' : undefined
      files.push({ name: 'finalshell-session.json', before: expected.finalShellSession, after })
    }
    // Workspace and both account files commit under one Store queue. The journal
    // contains only OS-protected account strings and recovers interrupted writes.
    await this.store.applySync(state, expected.revision, files)
    this.applied(state.syncPreferences!, resume, sessionChanged, finalShell, finalShellChanged)
  }
  label(key: string, document: SyncDocument) {
    const value = document.records[key]?.value as Record<string, unknown> | undefined
    const labels: Record<string, string> = { host: '设备连接', key: 'SSH 密钥', proxy: '代理', command: '快捷命令', group: '连接目录', history: '命令历史', recent: '快速连接记录', preference: '应用设置', termius: 'Termius 登录', finalshell: 'FinalShell 登录', trust: '主机指纹' }
    const kind = key.split(':')[0]
    const name = kind === 'host' ? (value?.host as { name?: string })?.name : typeof value?.name === 'string' ? value.name : undefined
    return labels[kind] + (name ? ' · ' + name : '')
  }
}

import { createHash, randomUUID } from 'node:crypto'
import { release } from 'node:os'
import { io, type Socket } from 'socket.io-client'
import { z } from 'zod'
import { decryptTermius, encryptTermius, legacyTermius, legacyTermiusKeys, sealTermius, termiusLibrary, type TermiusLibrary } from './termius-crypto'
import { readPersonalKeyRecord } from './termius-key-record'

const origin = 'https://api.termius.com'
const version = '10.4.1'
const syncPath = '/api/v4/terminal/sync/'
const personalKeysPath = '/api/v3/keyserver/key/my/'
const jsonRecord = z.record(z.string(), z.unknown())
const tokenSchema = z.string().min(1).max(8192).regex(/^[!-~]+$/)
const base64 = z.string().min(1).max(32768).regex(/^[A-Za-z0-9+/_-]+={0,2}$/)
const challengeSchema = z.object({
  identifier: z.string().min(1).max(1024),
  salt: base64,
  public_data: z.string().min(1).max(4096),
})
const loginReply = z.object({
  credentials: z.object({
    token: z.string().min(1).max(32768),
    salt: base64,
    hmac_salt: base64,
    personal_keyset: z.unknown().optional(),
  }),
  bulk_account: z.object({
    account: z.object({
      user_id: z.union([z.string(), z.number()]),
      feature_toggles: z.object({ encryption_schema: z.enum(['v3', 'v5']) }),
      authorized_features: z.object({ websocket_sync: z.boolean().optional() }).nullish(),
    }),
  }),
})

export type TermiusLogin = { email: string; password: string; otp?: string; initialize?: boolean }
export type WireObject = Record<string, unknown>
const exactBase64 = (size: number) => z.string().max(100).refine(value => /^[\w+/]+={0,2}$/.test(value) && Buffer.from(value, 'base64').length === size)
export const termiusResumeSchema = z.object({
  version: z.literal(1), accountId: z.string().min(1).max(128), email: z.email(), schema: z.enum(['v3', 'v5']),
  token: tokenSchema, websocket: z.boolean(), legacy: z.tuple([exactBase64(32), exactBase64(32), exactBase64(8), exactBase64(8)]),
  personal: exactBase64(32).optional(),
}).refine(value => value.schema === 'v3' || !!value.personal)
export type TermiusResume = z.infer<typeof termiusResumeSchema>
export type TermiusConnection = {
  accountId: string
  email: string
  schema: 'v3' | 'v5'
  resume?: TermiusResume
  pull(since?: string): Promise<WireObject>
  push(data: WireObject): Promise<WireObject>
  encrypt(text: string, legacy?: boolean): string
  decrypt(text: string, legacy?: boolean): string
  close(): void
}

class LoginError extends Error {
  constructor(readonly code: number) {
    super({
      2: 'Termius 拒绝登录。请核对账号、密码和设备验证。',
      3: '请输入 Termius 的双重验证码后重试。',
      4: 'Termius 暂时限制登录，请稍后重试。',
      5: '该 Termius 账号已安排删除。',
      6: 'Termius 要求更新客户端协议。',
      8: 'Termius 拒绝了登录证明。',
      10: 'Termius 验证码无效或已过期。',
      12: '请在邮件或官方客户端中批准 Shell Workbench 设备，然后重试。',
    }[code] ?? 'Termius 登录未完成。')
  }
}

class TermiusHttpError extends Error {
  constructor(readonly status: number) { super('Termius 服务请求失败（HTTP ' + status + '）。') }
}
export const termiusSessionRejected = (error: unknown) => error instanceof TermiusHttpError && [401, 403].includes(error.status)

function normalizeKeys(input: unknown): unknown {
  if (Array.isArray(input)) return input.map(normalizeKeys)
  if (input === null || typeof input !== 'object') return input
  return Object.fromEntries(Object.entries(input).map(([key, value]) => [
    key.replace(/List$/, '').replace(/[A-Z]/g, char => '_' + char.toLowerCase()), normalizeKeys(value),
  ]))
}

function exchange(socket: Socket, event: string, timeout: number, action?: () => void) {
  return new Promise<unknown>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer)
      socket.off(event, receive)
      socket.off('grpc-error-response', failure)
      socket.off('grpc-stream-error', streamFailure)
      socket.off('proxy-error', socketFailure)
      socket.off('connect_error', socketFailure)
      socket.off('disconnect', socketFailure)
    }
    const receive = (value: unknown) => { cleanup(); resolve(value) }
    const failure = (value: { code?: number }) => { cleanup(); reject(new LoginError(Number(value?.code))) }
    const streamFailure = (value: { code?: number }) => { cleanup(); reject(new LoginError(value?.code === 8 ? 4 : 0)) }
    const socketFailure = () => { cleanup(); reject(new Error('无法连接 Termius 登录服务。')) }
    const timer = setTimeout(() => { cleanup(); reject(new Error('Termius 登录请求超时。')) }, timeout)
    socket.once(event, receive)
    socket.once('grpc-error-response', failure)
    socket.once('grpc-stream-error', streamFailure)
    socket.once('proxy-error', socketFailure)
    socket.once('connect_error', socketFailure)
    socket.once('disconnect', socketFailure)
    action?.()
  })
}

function deviceInfo(id: string) {
  return { token: id, app_version: version, os_version: release(), name: 'Shell Workbench', sub_name: '' }
}

async function srpLogin(library: TermiusLibrary, credentials: TermiusLogin, deviceId: string) {
  const socket = io(origin + '/login_v2', {
    autoConnect: false, path: '/socket.io/grpc-proxy', transports: ['websocket'],
    reconnection: false, multiplex: false, timeout: 12000,
  })
  try {
    await exchange(socket, 'connect', 13000, () => { socket.connect() })
    const initial = await exchange(socket, 'initialResponse', 25000, () => socket.emit('initialRequest', {
      email: credentials.email, otp_token: credentials.otp, device: { ...deviceInfo(deviceId), mobile_type: 3 },
    }))
    const challenge = challengeSchema.parse(normalizeKeys(initial))
    const session = new library.srp.ClientSession()
    if (!session.configure({ identifier: challenge.identifier, password: credentials.password, salt: Buffer.from(challenge.salt, 'base64'), version: 1 }) ||
      !session.generateVerifier() || !session.agreeServerPublicValue(challenge.public_data)) {
      throw new Error('Termius 登录挑战校验失败。')
    }
    const response = await exchange(socket, 'finalResponse', 25000, () => socket.emit('finalRequest', {
      public_data: session.getPublicValue(), proof: session.generateProof(),
    }))
    const final = z.object({ proof: z.string().min(1).max(4096), session_salt: base64 }).parse(normalizeKeys(response))
    if (!session.validateServerProof(final.proof)) throw new Error('Termius 服务端证明校验失败。')
    const saltedKey = session.getSaltedSecretKey(Buffer.from(final.session_salt, 'base64'))
    if (!saltedKey || saltedKey.length !== 32) throw new Error('无法派生 Termius 登录会话密钥。')
    try {
      const reply = loginReply.parse(normalizeKeys(response))
      const token = decryptTermius(library.crypto.systems.FromEncryptionKey(saltedKey), reply.credentials.token).toString('utf8')
      reply.credentials.token = tokenSchema.parse(token)
      return reply
    } finally { saltedKey.fill(0) }
  } finally {
    socket.close()
  }
}

async function request(path: string, signal: AbortSignal, token?: string, body?: WireObject): Promise<unknown> {
  const response = await fetch(origin + path, {
    method: body ? 'POST' : 'GET', redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'x-device-app-version': version, 'x-device-platform': 'Desktop',
      ...(token ? { authorization: 'DeviceToken ' + token } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!response.ok) {
    await response.body?.cancel()
    if (response.status === 487) throw new LoginError(3)
    if (response.status === 490) throw new LoginError(6)
    if (response.status === 429) throw new LoginError(4)
    throw new TermiusHttpError(response.status)
  }
  if (response.status === 204 || response.status === 205) return null
  return response.json()
}

async function personalKeySet(library: TermiusLibrary, credentials: TermiusLogin, token: string, signal: AbortSignal,
  passwordKey: ReturnType<TermiusLibrary['crypto']['systems']['FromPassword']>, earlier: unknown) {
  const inline = readPersonalKeyRecord(normalizeKeys(earlier))
  if (inline.status === 'ready') return inline.key
  const read = () => request(personalKeysPath, signal, token).then(normalizeKeys).then(record => readPersonalKeyRecord(record)).catch(error => {
    if (error instanceof TermiusHttpError && error.status === 404) return null
    throw error
  })
  const existing = await read()
  if (existing?.status === 'ready') return existing.key
  if (existing?.status === 'unrecognized' || inline.status === 'unrecognized') {
    throw new Error('Termius 返回的个人 Vault 密钥不完整或格式无法识别。')
  }
  if (!credentials.initialize) throw new Error('Termius 个人 Vault 缺少加密密钥。可初始化个人 Vault 后继续。')
  const sync = jsonRecord.parse(await request(syncPath, signal, token))
  const existingPersonalEncryption = Object.entries(sync).some(([name, records]) => name.endsWith('_set') && Array.isArray(records) &&
    records.some(input => {
      const row = jsonRecord.safeParse(input)
      return row.success && row.data.is_shared !== true && row.data.encrypted_with == null && typeof row.data.content === 'string'
    }))
  if (existingPersonalEncryption) throw new Error('个人 Vault 已有加密数据，无法安全初始化新密钥。请在官方客户端确认原密钥。')
  const pair = library.crypto.utils.generateKeyPair()
  const secret = library.crypto.utils.generateEncryptionKey()
  try {
    const payload = {
      public_key: pair.publicKey.toString('base64'), encrypted_private_key: sealTermius(passwordKey, pair.privateKey),
      encrypted_personal_key: sealTermius(library.crypto.systems.FromKeyPair(pair), secret),
    }
    try {
      const result = readPersonalKeyRecord(normalizeKeys(await request(personalKeysPath, signal, token, payload)))
      if (result.status === 'ready') return result.key
    } catch (error) {
      if (!(error instanceof TermiusHttpError) || ![400, 409].includes(error.status)) throw error
    }
    const saved = await read()
    if (saved?.status !== 'ready') throw new Error('Termius 服务端没有返回完整的个人 Vault 密钥。')
    return saved.key
  } finally {
    pair.privateKey.fill(0)
    secret.fill(0)
  }
}

function pushWebSocket(token: string, value: WireObject, signal: AbortSignal): Promise<WireObject> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket('wss://api.termius.com/ws/v5/terminal/sync/')
    const id = randomUUID()
    const chunks = new Map<string, unknown[]>()
    let finished = false
    let sent = false
    const finish = (result?: WireObject) => {
      if (finished) return
      finished = true
      clearTimeout(timeout)
      signal.removeEventListener('abort', abort)
      socket.close()
      if (result) resolve(result)
      else reject(new Error('Termius 同步请求未确认。请刷新 Vault 后核对结果。'))
    }
    const abort = () => finish()
    const timeout = setTimeout(abort, 20000)
    signal.addEventListener('abort', abort, { once: true })
    socket.addEventListener('open', () => socket.send(JSON.stringify({
      action: 'login', request_id: id, payload: { device_token: token, device_version: version },
    })), { once: true })
    socket.addEventListener('error', abort, { once: true })
    socket.addEventListener('close', abort, { once: true })
    socket.addEventListener('message', event => {
      try {
        if (typeof event.data !== 'string') { finish(); return }
        const message = jsonRecord.parse(JSON.parse(event.data))
        if (typeof message.status === 'number' && message.status >= 400) { finish(); return }
        if (message.action === 'login' && !sent) {
          sent = true
          socket.send(JSON.stringify({ action: 'sync_diff', request_id: id, payload: value }))
        }
        if (message.action === 'sync.chunks' && typeof message.set_name === 'string' && Array.isArray(message.payload)) {
          chunks.set(message.set_name, (chunks.get(message.set_name) ?? []).concat(message.payload))
        }
        if (message.action === 'sync_diff') {
          const result = jsonRecord.parse(message.payload)
          for (const [name, items] of chunks) result[name] = items.concat(Array.isArray(result[name]) ? result[name] : [])
          finish(result)
        }
      } catch { finish() }
    })
    if (signal.aborted) finish()
  })
}

export async function openTermius(credentials: TermiusLogin, deviceId: string): Promise<TermiusConnection> {
  const library = termiusLibrary()
  const controller = new AbortController()
  let reply: z.infer<typeof loginReply>
  try {
    reply = await srpLogin(library, credentials, deviceId)
  } catch (error) {
    if (!(error instanceof LoginError) || error.code !== 7) throw error
    reply = loginReply.parse(await request('/api/v3.3/auth/device/login/', controller.signal, undefined, {
      email: credentials.email, password: createHash('sha256').update(credentials.password).digest('hex'),
      authy_token: credentials.otp, device: { ...deviceInfo(deviceId), mobile_type: 'Desktop' },
    }))
  }
  const token = tokenSchema.parse(reply.credentials.token)
  const { account } = reply.bulk_account
  const schema = account.feature_toggles.encryption_schema
  const salt = Buffer.from(reply.credentials.salt, 'base64')
  const hmacSalt = Buffer.from(reply.credentials.hmac_salt, 'base64')
  if (salt.length !== 8 || hmacSalt.length !== 8) throw new Error('Termius 返回了未知的 Vault 盐值长度。')
  const legacy = legacyTermius(credentials.password, salt, hmacSalt)
  let personal: string | undefined
  if (schema === 'v5') {
    const system = library.crypto.systems.FromPassword(Buffer.from(credentials.password), Buffer.concat([salt, hmacSalt]))
    const key = await personalKeySet(library, credentials, token, controller.signal, system, reply.credentials.personal_keyset ?? undefined)
    const privateKey = decryptTermius(system, key.encrypted_private_key)
    try {
      const pair = library.crypto.systems.FromKeyPair({ publicKey: Buffer.from(key.public_key, 'base64'), privateKey })
      const personalKey = decryptTermius(pair, key.encrypted_personal_key)
      try { personal = personalKey.toString('base64') }
      finally { personalKey.fill(0) }
    } finally { privateKey.fill(0) }
  }
  return resumeTermius(termiusResumeSchema.parse({ version: 1, accountId: String(account.user_id), email: credentials.email, schema,
    token, websocket: !!account.authorized_features?.websocket_sync, legacy: legacy.material, personal }))
}

export function resumeTermius(resume: TermiusResume): TermiusConnection {
  const { token, accountId, email, schema, websocket } = resume
  const controller = new AbortController()
  const [key, hmacKey, salt, hmacSalt] = resume.legacy.map(value => Buffer.from(value, 'base64'))
  const legacy = legacyTermiusKeys(key, hmacKey, salt, hmacSalt)
  const personalKey = resume.personal ? Buffer.from(resume.personal, 'base64') : undefined
  const personal = personalKey ? termiusLibrary().crypto.systems.FromEncryptionKey(personalKey) : undefined
  personalKey?.fill(0)
  return {
    accountId, email, schema, resume,
    pull: async since => jsonRecord.parse(await request(syncPath + (since ? '?last_synced__gte=' + encodeURIComponent(since) : ''), controller.signal, token)),
    push: async data => websocket
      ? pushWebSocket(token, data, controller.signal)
      : jsonRecord.parse(await request(syncPath, controller.signal, token, data)),
    encrypt: (text, old = schema === 'v3') => old ? legacy.encrypt(text) : encryptTermius(personal!, text),
    decrypt: (text, old = schema === 'v3') => old ? legacy.decrypt(text) : decryptTermius(personal!, text).toString('utf8'),
    close: () => { controller.abort(); key.fill(0); hmacKey.fill(0) },
  }
}

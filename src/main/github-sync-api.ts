import { z } from 'zod'
import { syncEnvelopeSchema, type SyncEnvelope } from './sync-vault'

const api = 'https://api.github.com'
const login = 'https://github.com/login'
export const repositoryName = 'ezshell-private-sync'
export const vaultFile = 'vault.ezshell.json'
const limit = 18 * 1024 * 1024
export class GitHubSyncHttpError extends Error {
  constructor(readonly status: number, message?: string) {
    super(message ?? (status === 401 ? 'GitHub 授权已失效，请重新登录。' : status === 403 ? 'GitHub 尚未授权访问同步仓库，请检查应用安装权限。' : `GitHub 请求失败（HTTP ${status}）。`))
  }
}
export class GitHubSyncSetupError extends Error {}
export type GitHubUser = { id: number; login: string }
export type GitHubDeviceCode = { device_code: string; user_code: string; verification_uri: string; expires_in: number; interval: number }
const tokenSchema = z.string().min(1).max(8192).regex(/^[!-~]+$/)
export const githubPersonalToken = z.string().trim().pipe(tokenSchema)
export const githubAuthSchema = z.object({ token: tokenSchema, expires: z.number().optional(),
  refreshToken: tokenSchema.optional(), refreshExpires: z.number().optional(), method: z.enum(['device', 'token']).optional() })
export type GitHubAuth = z.infer<typeof githubAuthSchema>
const userSchema = z.object({ id: z.number().int().positive(), login: z.string().regex(/^[a-z\d](?:[a-z\d-]{0,38})$/i) })
const repoSchema = z.object({ private: z.boolean(), name: z.literal(repositoryName), owner: userSchema, default_branch: z.string().min(1).max(255), archived: z.boolean().optional() })
async function readResponse(response: Response) {
  if (Number(response.headers.get('content-length')) > limit) throw new Error('GitHub 同步文件过大。')
  const reader = response.body?.getReader()
  if (!reader) throw new Error('GitHub 返回了空响应。')
  const chunks: Uint8Array[] = []; let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > limit) { await reader.cancel(); throw new Error('GitHub 同步文件过大。') }
      chunks.push(value)
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  } catch (error) { await reader.cancel().catch(() => {}); throw error }
}
export class GitHubSyncApi {
  constructor(private token: string, private readonly signal: AbortSignal, private readonly fetcher: typeof fetch = fetch,
    private readonly reauthorize?: (rejectedToken: string) => Promise<string>) {}
  private async request(route: string, method = 'GET', body?: unknown, raw = false, retry = true): Promise<unknown> {
    // Never follow API redirects with the bearer token or use a supplied raw_url.
    const token = this.token
    const response = await this.fetcher(api + route, { method, redirect: 'error',
      signal: AbortSignal.any([this.signal, AbortSignal.timeout(25000)]),
      headers: { Authorization: 'Bearer ' + token, Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'EzShell', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}) })
    if (!response.ok) {
      await response.body?.cancel()
      if (response.status === 401 && retry && this.reauthorize) {
        this.signal.throwIfAborted()
        this.token = await this.reauthorize(token)
        this.signal.throwIfAborted()
        return this.request(route, method, body, raw, false)
      }
      throw new GitHubSyncHttpError(response.status)
    }
    return readResponse(response)
  }
  async user() { return userSchema.parse(await this.request('/user')) }
  async ensureRepository(user: GitHubUser, create: boolean) {
    const route = `/repos/${user.login}/${repositoryName}`
    let result: unknown
    try { result = await this.request(route) }
    catch (error) {
      if (!(error instanceof GitHubSyncHttpError) || error.status !== 404 || !create) throw error
      try { result = await this.request('/user/repos', 'POST', { name: repositoryName, private: true,
        description: 'Encrypted EzShell personal synchronization vault', auto_init: false,
        has_issues: false, has_projects: false, has_wiki: false }) }
      catch (creationError) {
        if (creationError instanceof GitHubSyncHttpError && [403, 404, 422].includes(creationError.status)) {
          throw new GitHubSyncSetupError('无法自动访问或创建 ezshell-private-sync 私有仓库。若仓库已存在，请将 EzShell 应用安装并授权到该仓库；完成后重试同步。')
        }
        throw creationError
      }
    }
    const repo = repoSchema.parse(result)
    if (!repo.private || repo.owner.id !== user.id || repo.archived) throw new Error('同步只允许使用本人拥有、未归档的私有仓库。')
    return repo
  }
  private route(user: GitHubUser) { return `/repos/${user.login}/${repositoryName}/contents/${vaultFile}` }
  async readVault(user: GitHubUser): Promise<{ envelope: SyncEnvelope; sha: string } | undefined> {
    let result: unknown
    try { result = await this.request(this.route(user)) }
    catch (error) { if (error instanceof GitHubSyncHttpError && error.status === 404) return; throw error }
    const file = z.object({ sha: z.string().regex(/^[a-f\d]{40}$/), size: z.number().int().min(1).max(limit),
      encoding: z.string(), content: z.string().optional() }).parse(result)
    const content = file.encoding === 'base64' && file.content ? JSON.parse(Buffer.from(file.content, 'base64').toString('utf8'))
      : await this.request(this.route(user), 'GET', undefined, true)
    return { envelope: syncEnvelopeSchema.parse(content), sha: file.sha }
  }
  async writeVault(user: GitHubUser, envelope: SyncEnvelope, sha?: string) {
    return this.request(this.route(user), 'PUT', { message: 'Sync encrypted EzShell vault',
      content: Buffer.from(JSON.stringify(syncEnvelopeSchema.parse(envelope))).toString('base64'), ...(sha ? { sha } : {}) })
  }
}
export async function beginGitHubDeviceLogin(clientId: string, signal: AbortSignal, fetcher: typeof fetch = fetch): Promise<GitHubDeviceCode> {
  const result = await loginRequest('/device/code', { client_id: clientId }, signal, fetcher)
  if (result.error) throw new Error(result.error === 'device_flow_disabled' ? '请先在 EzShell 的 GitHub 应用设置中启用 Device Flow。' : '无法开始 GitHub 授权，请检查专用应用的 Client ID 后重试。')
  return z.object({ device_code: z.string().min(1).max(256), user_code: z.string().regex(/^[A-Z\d]{4}-[A-Z\d]{4}$/),
    verification_uri: z.literal('https://github.com/login/device'), expires_in: z.number().int().min(1).max(1800), interval: z.number().int().min(1).max(60) }).parse(result)
}
async function loginRequest(route: string, params: Record<string, string>, signal: AbortSignal, fetcher: typeof fetch) {
  const response = await fetcher(login + route, { method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(25000)]),
    headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'EzShell' }, body: new URLSearchParams(params).toString() })
  if (!response.ok) {
    // GitHub also returns OAuth protocol errors with HTTP 400. Preserve the
    // documented error code so callers can explain the missing app setting.
    const error = await readResponse(response).catch(() => undefined) as Record<string, unknown> | undefined
    if (error?.error === 'device_flow_disabled') throw new Error('请先在 EzShell 的 GitHub 应用设置中勾选 Enable Device Flow，并保存设置，然后重试登录。')
    if (error?.error === 'incorrect_client_credentials') throw new Error('GitHub 未识别此应用的 Client ID，请检查专用应用配置。')
    if (error?.error === 'bad_refresh_token' || error?.error === 'invalid_grant') throw new GitHubSyncHttpError(401, 'GitHub 续期授权已失效，请重新登录。')
    throw new GitHubSyncHttpError(response.status)
  }
  return await readResponse(response) as Record<string, unknown>
}
export async function finishGitHubDeviceLogin(clientId: string, device: GitHubDeviceCode, signal: AbortSignal, fetcher: typeof fetch = fetch,
  wait = (ms: number) => new Promise<void>((resolve, reject) => {
    const stop = () => { clearTimeout(timer); reject(new Error('GitHub 登录已取消。')) }
    const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve() }, ms)
    signal.addEventListener('abort', stop, { once: true }); if (signal.aborted) stop()
  })) {
  const expires = Date.now() + device.expires_in * 1000
  let interval = device.interval
  while (Date.now() < expires) {
    await wait(interval * 1000); signal.throwIfAborted()
    const result = await loginRequest('/oauth/access_token', { client_id: clientId, device_code: device.device_code,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }, signal, fetcher)
    if (typeof result.access_token === 'string') {
      return parseGitHubAuth(result)
    }
    if (result.error === 'authorization_pending') continue
    if (result.error === 'slow_down') {
      const supplied = result.interval === undefined ? 0 : z.number().int().min(1).max(900).parse(result.interval)
      interval = Math.min(900, Math.max(interval + 5, supplied)); continue
    }
    throw new Error(result.error === 'access_denied' ? 'GitHub 授权已取消。' : result.error === 'device_flow_disabled'
      ? '请先在 EzShell 的 GitHub 应用设置中启用 Device Flow。' : 'GitHub 授权未完成，请重新登录。')
  }
  throw new Error('GitHub 授权码已过期，请重新登录。')
}

function parseGitHubAuth(result: Record<string, unknown>): GitHubAuth {
  const lifetime = (value: unknown) => value == null ? undefined : Date.now() + z.number().int().positive().max(315360000).parse(value) * 1000
  return { method: 'device', token: tokenSchema.parse(result.access_token), expires: lifetime(result.expires_in),
    refreshToken: result.refresh_token == null ? undefined : tokenSchema.parse(result.refresh_token),
    refreshExpires: lifetime(result.refresh_token_expires_in) }
}

export async function refreshGitHubDeviceAuth(clientId: string, auth: GitHubAuth, signal: AbortSignal, fetcher: typeof fetch = fetch): Promise<GitHubAuth> {
  if (!auth.refreshToken || auth.refreshExpires !== undefined && Date.now() >= auth.refreshExpires) {
    throw new GitHubSyncHttpError(401, '此设备的 GitHub 续期凭据缺失或已过期，请重新登录一次。')
  }
  // Device-flow tokens can be refreshed with the public client ID; never ship a client secret.
  const result = await loginRequest('/oauth/access_token', { client_id: clientId, grant_type: 'refresh_token', refresh_token: auth.refreshToken }, signal, fetcher)
  if (result.error) {
    if (result.error === 'bad_refresh_token' || result.error === 'invalid_grant' || result.error === 'expired_token') {
      throw new GitHubSyncHttpError(401, 'GitHub 续期授权已失效，请重新登录。')
    }
    throw new Error('GitHub 授权暂时无法续期，请稍后重试；本机登录已保留。')
  }
  const next = parseGitHubAuth(result)
  if (next.expires !== undefined && !next.refreshToken) throw new Error('GitHub 续期响应不完整，请稍后重试；本机登录已保留。')
  return next
}

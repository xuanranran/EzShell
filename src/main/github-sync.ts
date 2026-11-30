import { randomUUID } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { githubSyncApp } from '../shared/github-app'
import type { GitHubSyncResolution, GitHubSyncView, SyncPreferences } from '../shared/github-sync'
import { beginGitHubDeviceLogin, finishGitHubDeviceLogin, refreshGitHubDeviceAuth, githubAuthSchema, githubPersonalToken, GitHubSyncApi, GitHubSyncHttpError, GitHubSyncSetupError, repositoryName, type GitHubAuth, type GitHubUser } from './github-sync-api'
import { canonical, captureSyncChanges, deriveSyncKey, emptySyncDocument, mergeSyncDocuments, newSyncSalt, openSyncDocument,
  hasMassDeletion, parseSyncDocument, replaceSyncDocument, sealSyncDocument, syncClockIncludes, syncValues, type SyncDocument } from './sync-vault'
import { SyncSnapshotAdapter, syncPreferencesSchema } from './sync-snapshot'
import { Store, writeAtomic } from './store'
import type { TermiusResume } from './termius-api'
import type { FinalShellSession } from './finalshell-account'

export const githubClientId = z.string().regex(/^Iv[\w.]{8,100}$/)
export const githubAppSlug = z.string().regex(/^[a-z\d][a-z\d-]{1,99}$/)
type Saved = { version: 1; safetyVersion: 1; device: string; automatic: boolean; clientId?: string; appSlug?: string;
  auth?: GitHubAuth; user?: GitHubUser; key?: string; salt?: string; document: SyncDocument; lastSync?: number }
type Options = { directory: string; store: Store; protect(value: string): Promise<string>; unprotect(value: string): Promise<string>;
  open(url: string): Promise<void>; copyDeviceCode(code: string): void | Promise<void>;
  changed(view: GitHubSyncView): void; applied(preferences: SyncPreferences, resume: TermiusResume | undefined, changed: boolean,
    finalShell?: FinalShellSession, finalShellChanged?: boolean): void;
  signal: AbortSignal; fetcher?: typeof fetch }
export class GitHubSync {
  private saved: Saved = { version: 1, safetyVersion: 1, device: randomUUID(), automatic: false, document: emptySyncDocument() }
  private key?: Buffer
  private phase: GitHubSyncView['phase'] = 'signedOut'
  private error?: string
  private device?: GitHubSyncView['device']
  private conflicts?: GitHubSyncView['conflicts']
  private review?: { sha?: string; local: string }
  private queue: Promise<unknown> = Promise.resolve()
  private saveQueue: Promise<unknown> = Promise.resolve()
  private timer?: ReturnType<typeof setTimeout>
  private poll?: ReturnType<typeof setInterval>
  private authorization?: AbortController
  private operations = new AbortController()
  private generation = 0
  private applying = false
  private activeSync?: Promise<GitHubSyncView>
  private activePreparation?: Promise<GitHubSyncView>
  private refreshing?: Promise<string>
  private authNeedsSave = false
  private stopObserver?: () => void
  private readonly adapter: SyncSnapshotAdapter
  constructor(private readonly options: Options) {
    this.adapter = new SyncSnapshotAdapter(options.store, options.directory, options.protect, options.unprotect, options.applied)
    options.signal.addEventListener('abort', () => this.dispose(), { once: true })
  }
  private file() { return path.join(this.options.directory, 'github-sync.json') }
  private config() { return { clientId: this.saved.clientId || githubSyncApp.clientId || '', slug: this.saved.appSlug || githubSyncApp.slug || '' } }
  view(): GitHubSyncView {
    const { clientId, slug } = this.config()
    return { configured: !!clientId && !!slug, clientId, appSlug: slug, phase: this.phase, login: this.saved.auth ? this.saved.user?.login : undefined,
      authMethod: this.saved.auth ? this.saved.auth.method ?? 'device' : undefined,
      avatarUrl: this.saved.auth && this.saved.user ? `https://avatars.githubusercontent.com/u/${this.saved.user.id}?s=80&v=4` : undefined,
      repository: this.saved.auth && this.saved.user ? repositoryName : undefined,
      repositoryUrl: this.saved.auth && this.saved.user ? `https://github.com/${this.saved.user.login}/${repositoryName}` : undefined,
      lastSync: this.saved.lastSync, automatic: this.saved.automatic, automaticPaused: this.saved.automatic && ['error', 'conflict', 'setup'].includes(this.phase),
      unlocked: !!this.key, device: this.device, error: this.error, conflicts: this.conflicts }
  }
  private notify() { this.options.changed(this.view()) }
  async initialize() {
    try {
      if ((await stat(this.file())).size > 32 * 1024 * 1024) throw new Error('同步登录文件过大。')
      const protectedValue = z.string().max(32 * 1024 * 1024).parse(JSON.parse(await readFile(this.file(), 'utf8')))
      const raw = z.object({ version: z.literal(1), safetyVersion: z.literal(1).optional(), device: z.string().uuid(), automatic: z.boolean(),
        clientId: githubClientId.optional(), appSlug: githubAppSlug.optional(),
        auth: githubAuthSchema.optional(),
        user: z.object({ id: z.number().int().positive(), login: z.string().regex(/^[a-z\d-]{1,39}$/i) }).optional(),
        key: z.string().optional(), salt: z.string().optional(), document: z.unknown(), lastSync: z.number().optional(),
      }).parse(JSON.parse(await this.options.unprotect(protectedValue)))
      this.saved = { ...raw, safetyVersion: 1, automatic: false, document: parseSyncDocument(raw.document) }
      if (raw.safetyVersion !== 1 || raw.automatic) await this.persist()
      if (this.saved.key && this.saved.salt) {
        const key = Buffer.from(this.saved.key, 'base64')
        if (key.length !== 32 || Buffer.from(this.saved.salt, 'base64').length !== 16) throw new Error('同步密钥无效。')
        this.key = key
      }
      this.phase = this.saved.auth ? this.key ? 'ready' : 'locked' : 'signedOut'
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { this.phase = 'error'; this.error = '无法读取本机同步登录，请重新登录；本机设备配置不会被清空。' }
    }
    this.stopObserver = this.options.store.onChange(() => this.changed())
    this.poll = setInterval(() => { if (this.canAutomaticallySync()) void this.sync(undefined, true).catch(() => {}) }, 60000)
    this.poll.unref(); this.notify(); this.changed()
  }
  private signal() { return AbortSignal.any([this.options.signal, this.operations.signal]) }
  private async accessToken(rejectedToken?: string): Promise<string> {
    const auth = this.saved.auth
    if (!auth) throw new Error('请先登录 GitHub。')
    if (this.authNeedsSave) { await this.persist(); this.authNeedsSave = false }
    if (rejectedToken && rejectedToken !== auth.token) return auth.token
    if (auth.method === 'token') {
      if (rejectedToken) throw new GitHubSyncHttpError(401, 'GitHub 令牌已失效或被撤销，请重新使用有效令牌登录。')
      return auth.token
    }
    if (!rejectedToken && (auth.expires === undefined || auth.expires > Date.now() + 60000)) return auth.token
    // Legacy non-refreshable tokens remain usable until they actually expire.
    if (!rejectedToken && !auth.refreshToken && auth.expires! > Date.now()) return auth.token
    if (!this.refreshing) {
      const signal = this.signal(), generation = this.generation
      this.refreshing = (async () => {
        const next = await refreshGitHubDeviceAuth(this.config().clientId, auth, signal, this.options.fetcher)
        signal.throwIfAborted()
        if (generation !== this.generation || this.saved.auth !== auth) throw new Error('GitHub 登录已改变，已取消续期。')
        this.saved.auth = next
        this.authNeedsSave = true
        await this.persist()
        this.authNeedsSave = false
        return next.token
      })().finally(() => { this.refreshing = undefined })
    }
    return this.refreshing
  }
  private async client() {
    return new GitHubSyncApi(await this.accessToken(), this.signal(), this.options.fetcher, token => this.accessToken(token))
  }
  private persist() {
    const value = JSON.stringify(this.saved)
    const save = this.saveQueue.then(async () => writeAtomic(this.file(), await this.options.protect(value)))
    this.saveQueue = save.catch(() => {}); return save
  }
  private run<T>(action: () => Promise<T>): Promise<T> {
    const result = this.queue.then(async () => {
      this.options.signal.throwIfAborted()
      try { return await action() }
      catch (error) {
        this.device = undefined
        this.phase = error instanceof GitHubSyncSetupError || error instanceof GitHubSyncHttpError && error.status === 403 ? 'setup' : 'error'
        this.error = error instanceof z.ZodError ? '同步文件的格式或版本无法识别，本机配置已保留。'
          : this.saved.auth?.method === 'token' && error instanceof GitHubSyncHttpError && error.status === 403 ? 'GitHub 令牌缺少同步仓库所需权限，请检查 ezshell-private-sync 的 Contents 读写授权。'
          : error instanceof GitHubSyncHttpError && error.status === 404 && this.saved.lastSync ? '同步仓库暂不可访问，已停止同步。请检查仓库是否被删除或授权是否被撤销。'
          : error instanceof Error ? error.message : 'GitHub 同步未完成。'
        if (error instanceof GitHubSyncHttpError && error.status === 401) {
          this.saved.auth = undefined; this.saved.automatic = false; this.saved.key = undefined; this.key?.fill(0); this.key = undefined
          this.phase = 'signedOut'; await this.persist().catch(() => {})
        }
        this.notify(); throw new Error(this.error)
      }
    })
    this.queue = result.catch(() => {}); return result
  }
  configure(clientId: string, slug: string) {
    return this.run(async () => {
      if (this.saved.auth || this.device) throw new Error('请先退出 GitHub 同步账号再修改应用配置。')
      this.saved.clientId = githubClientId.parse(clientId.trim()); this.saved.appSlug = githubAppSlug.parse(slug.trim())
      await this.persist(); this.phase = 'signedOut'; this.error = undefined; this.notify(); return this.view()
    })
  }
  login(prepareRepository = true) {
    return this.run(async () => {
      const config = this.config()
      if (!config.clientId || !config.slug) throw new Error('此版本尚未配置 EzShell 专用 GitHub 应用，请先完成应用注册。')
      this.authorization?.abort()
      const authorization = this.authorization = new AbortController(), generation = ++this.generation
      const signal = AbortSignal.any([authorization.signal, this.options.signal])
      const device = await beginGitHubDeviceLogin(config.clientId, signal, this.options.fetcher)
      this.device = { code: device.user_code, url: device.verification_uri, expires: Date.now() + device.expires_in * 1000 }
      await this.options.copyDeviceCode(device.user_code)
      this.phase = 'authorizing'; this.error = undefined; this.notify()
      await this.options.open(device.verification_uri)
      void finishGitHubDeviceLogin(config.clientId, device, signal, this.options.fetcher).then(auth => this.run(async () => {
        if (generation !== this.generation || signal.aborted) return
        const user = await new GitHubSyncApi(auth.token, signal, this.options.fetcher).user()
        if (generation !== this.generation || signal.aborted) return
        await this.acceptLogin(auth, user, prepareRepository, signal, generation)
      }).catch(() => {})).catch(error => {
        if (generation !== this.generation || signal.aborted) return
        this.device = undefined; this.phase = 'error'; this.error = error instanceof Error ? error.message : 'GitHub 授权未完成。'; this.notify()
      })
      return this.view()
    })
  }
  tokenLogin(value: string, prepareRepository = true) {
    return this.run(async () => {
      if (this.saved.auth) throw new Error('请先退出当前 GitHub 同步账号，再切换登录方式。')
      const parsed = githubPersonalToken.safeParse(value)
      if (!parsed.success) throw new Error('请输入有效的 GitHub 个人访问令牌。')
      this.authorization?.abort()
      const authorization = this.authorization = new AbortController(), generation = ++this.generation
      const signal = AbortSignal.any([authorization.signal, this.operations.signal, this.options.signal])
      this.device = undefined; this.error = undefined
      try {
        const user = await new GitHubSyncApi(parsed.data, signal, this.options.fetcher).user()
        if (generation !== this.generation || signal.aborted) return this.view()
        await this.acceptLogin({ token: parsed.data, method: 'token' }, user, prepareRepository, signal, generation)
        return this.view()
      } catch (error) {
        if (generation !== this.generation || signal.aborted) return this.view()
        if (error instanceof GitHubSyncHttpError && error.status === 401) throw new GitHubSyncHttpError(401, 'GitHub 令牌无效、已过期或已被撤销，请检查后重试。')
        throw error
      } finally { if (this.authorization === authorization) this.authorization = undefined }
    })
  }
  private async acceptLogin(auth: GitHubAuth, user: GitHubUser, prepareRepository: boolean, signal: AbortSignal, generation: number) {
    if (this.saved.user && this.saved.user.id !== user.id) throw new Error('登录了另一个 GitHub 账号，请先退出同步后再切换账号。')
    this.saved.auth = auth; this.saved.user = user; this.device = undefined
    this.saved.automatic = false; clearTimeout(this.timer)
    this.saved.key = undefined; this.key?.fill(0); this.key = undefined; this.authNeedsSave = false
    await this.persist()
    if (generation !== this.generation || signal.aborted) return
    this.authorization = undefined
    if (prepareRepository) await this.prepareRepository(true)
    else { this.phase = 'locked'; this.error = undefined; this.notify() }
  }
  cancelLogin() {
    this.generation++; this.authorization?.abort(); this.authorization = undefined; this.device = undefined
    this.phase = this.saved.auth ? this.key ? 'ready' : 'locked' : 'signedOut'; this.error = undefined; this.notify(); return this.view()
  }
  private async prepareRepository(openInstall = false) {
    if (!this.saved.user) throw new Error('请先登录 GitHub。')
    try { await this.ensureRepository(await this.client(), this.saved.user, true) }
    catch (error) {
      if (this.saved.auth?.method !== 'token' && openInstall && (error instanceof GitHubSyncSetupError || error instanceof GitHubSyncHttpError && error.status === 403)) await this.open('install')
      throw error
    }
    this.phase = this.key ? 'ready' : 'locked'; this.error = undefined; this.notify()
    return this.view()
  }
  prepare() {
    if (this.activePreparation) return this.activePreparation
    this.activePreparation = this.run(() => this.prepareRepository()).finally(() => { this.activePreparation = undefined })
    return this.activePreparation
  }
  resumeSetup() { if (this.phase === 'setup' && this.saved.auth) void this.prepare().catch(() => {}) }
  private async ensureRepository(api: GitHubSyncApi, user: GitHubUser, create: boolean) {
    const token = this.saved.auth?.method === 'token'
    try { return await api.ensureRepository(user, token ? false : create) }
    catch (error) {
      if (token && error instanceof GitHubSyncHttpError && [403, 404].includes(error.status)) {
        throw new GitHubSyncSetupError('令牌尚不能访问 ezshell-private-sync。请创建本人拥有的私有仓库，并为令牌授权该仓库的 Contents 读写权限，再重新检查。')
      }
      throw error
    }
  }
  unlock(password: string, remember: boolean) {
    return this.run(async () => {
      const signal = this.signal()
      const api = await this.client(), user = await api.user()
      if (user.id !== this.saved.user?.id) throw new Error('GitHub 登录账号已变化，请重新登录。')
      await this.ensureRepository(api, user, !this.saved.lastSync)
      const remote = await api.readVault(user), salt = remote?.envelope.salt ?? this.saved.salt ?? newSyncSalt()
      const key = await deriveSyncKey(password, salt)
      try { signal.throwIfAborted(); if (remote) openSyncDocument(remote.envelope, key) }
      catch (error) { key.fill(0); throw error }
      this.key?.fill(0); this.key = key; this.saved.salt = salt; this.saved.key = remember ? key.toString('base64') : undefined
      this.saved.automatic = false; clearTimeout(this.timer)
      await this.persist(); this.phase = 'ready'; this.error = undefined; this.notify()
      return this.view()
    })
  }
  sync(resolution?: GitHubSyncResolution, background = false) {
    if (background && !this.canAutomaticallySync()) return Promise.resolve(this.view())
    if (this.activeSync) return this.activeSync
    this.activeSync = this.run(() => background && !this.canAutomaticallySync() ? Promise.resolve(this.view()) : this.performSync(resolution)).finally(() => { this.activeSync = undefined })
    return this.activeSync
  }
  overwrite(direction: 'upload' | 'download', confirmed: boolean) {
    if (confirmed !== true) return Promise.reject(new Error('请先勾选覆盖确认选项。'))
    clearTimeout(this.timer)
    return this.run(async () => {
      if (!this.key || !this.saved.salt || !this.saved.user) throw new Error('请先登入并解锁 GitHub 同步保险库。')
      this.phase = 'syncing'; this.error = undefined; this.notify()
      const api = await this.client(), user = this.saved.user
      await this.ensureRepository(api, user, direction === 'upload')
      const remote = await api.readVault(user)
      if (direction === 'download' && !remote) throw new Error('云端尚无同步文件，本机配置已保留。')
      if (remote && remote.envelope.salt !== this.saved.salt) throw new Error('云端保险库密钥已改变，请重新解锁。')
      const cloud = remote ? openSyncDocument(remote.envelope, this.key) : emptySyncDocument()
      const capture = await this.adapter.capture()
      const document = direction === 'upload' ? replaceSyncDocument(this.saved.document, cloud, capture.values, this.saved.device) : cloud
      this.adapter.validate(document)
      if (direction === 'upload') {
        await this.adapter.assertUnchanged(capture)
        try { await api.writeVault(user, sealSyncDocument(document, this.key, this.saved.salt), remote?.sha) }
        catch (error) {
          if (error instanceof GitHubSyncHttpError && [409, 422].includes(error.status)) throw new Error('云端文件刚被其他设备修改，请重新勾选确认后上传。')
          throw error
        }
      } else {
        const latest = await api.readVault(user)
        if (latest?.sha !== remote?.sha) throw new Error('云端文件在下载期间已改变，请重新勾选确认后下载。本机配置尚未替换。')
        this.applying = true
        try { await this.adapter.apply(document, capture) } finally { this.applying = false }
      }
      this.saved.document = document; this.saved.lastSync = Date.now(); await this.persist()
      this.review = undefined; this.conflicts = undefined; this.phase = 'ready'; this.notify(); return this.view()
    })
  }
  private async performSync(resolution?: GitHubSyncResolution): Promise<GitHubSyncView> {
    if (!this.key || !this.saved.salt || !this.saved.user) throw new Error('请先登录并解锁同步保险库。')
    this.phase = 'syncing'; this.error = undefined; this.notify()
    const api = await this.client(), user = this.saved.user
    await this.ensureRepository(api, user, !this.saved.lastSync)
    for (let attempt = 0; attempt < 4; attempt++) {
      const remote = await api.readVault(user)
      if (!remote && this.saved.lastSync) throw new Error('云端同步文件已被移除，已停止同步。请检查后选择上传覆盖以重新建立，或恢复云端文件。')
      if (remote && remote.envelope.salt !== this.saved.salt) throw new Error('云端保险库密钥已改变，请锁定后使用同步密码重新解锁。')
      const remoteDoc = remote ? openSyncDocument(remote.envelope, this.key) : emptySyncDocument()
      if (remote && this.saved.lastSync && !syncClockIncludes(remoteDoc.clock, this.saved.document.clock)) throw new Error('云端文件的版本记录出现回退，已停止同步。请核对后选择上传覆盖或下载覆盖。')
      const capture = await this.adapter.capture()
      const local = captureSyncChanges(this.saved.document, capture.values, this.saved.device)
      // A choice only applies to the versions actually shown in the conflict dialog.
      if (resolution && (this.review?.sha !== remote?.sha || this.review?.local !== canonical(capture.values))) resolution = undefined
      const result = mergeSyncDocuments(local, remoteDoc, this.saved.device, resolution)
      if (hasMassDeletion(syncValues(this.saved.document), capture.values) || hasMassDeletion(capture.values, syncValues(result.document))) {
        throw new Error('检测到整组设备或大量配置被删除，已停止合并同步。请核对后在手动覆盖中选择方向并勾选确认。')
      }
      if (result.conflicts.length) {
        this.review = { sha: remote?.sha, local: canonical(capture.values) }
        this.conflicts = result.conflicts.map(key => ({ key, label: this.adapter.label(key, local.records[key]?.deleted ? remoteDoc : local) }))
        this.phase = 'conflict'; this.notify(); return this.view()
      }
      this.adapter.validate(result.document)
      if (!remote || canonical(result.document) !== canonical(remoteDoc)) {
        await this.adapter.assertUnchanged(capture)
        try { await api.writeVault(user, sealSyncDocument(result.document, this.key, this.saved.salt), remote?.sha) }
        catch (error) {
          if (error instanceof GitHubSyncHttpError && [409, 422].includes(error.status) && attempt < 3) continue
          throw error
        }
      }
      if (canonical(capture.values) !== canonical(syncValues(result.document))) {
        this.applying = true
        try { await this.adapter.apply(result.document, capture) } finally { this.applying = false }
      }
      this.saved.document = result.document; this.saved.lastSync = Date.now(); await this.persist()
      this.review = undefined; this.conflicts = undefined; this.phase = 'ready'; this.notify(); return this.view()
    }
    throw new Error('多台设备正在同时同步，请稍后重试。')
  }
  private canAutomaticallySync() { return !!this.saved.automatic && !!this.saved.lastSync && !!this.saved.auth && !!this.key && !this.device && this.phase === 'ready' && !this.options.signal.aborted }
  changed() {
    if (this.applying || !this.canAutomaticallySync()) return
    clearTimeout(this.timer)
    this.timer = setTimeout(() => { if (this.canAutomaticallySync()) void this.sync(undefined, true).catch(() => {}) }, 3000)
    this.timer.unref()
  }
  async preferences(value: SyncPreferences) { await this.options.store.setSyncPreferences(syncPreferencesSchema.parse(value)) }
  automatic(value: boolean) {
    if (!value) { this.saved.automatic = false; clearTimeout(this.timer) }
    return this.run(async () => {
      if (value && (!this.key || !this.saved.lastSync || this.phase !== 'ready')) throw new Error('请先解锁并完成一次手动同步，再启用自动同步。')
      this.saved.automatic = value; await this.persist(); this.notify(); this.changed(); return this.view()
    })
  }
  lock() {
    this.operations.abort(); this.operations = new AbortController()
    return this.run(async () => { this.key?.fill(0); this.key = undefined; this.saved.key = undefined; this.phase = this.saved.auth ? 'locked' : 'signedOut'; await this.persist(); this.notify(); return this.view() })
  }
  disconnect() {
    this.cancelLogin(); this.operations.abort(); this.operations = new AbortController()
    return this.run(async () => {
      this.key?.fill(0); this.key = undefined
      const config = this.config(); this.saved = { version: 1, safetyVersion: 1, device: randomUUID(), automatic: false, clientId: config.clientId || undefined, appSlug: config.slug || undefined, document: emptySyncDocument() }
      this.authNeedsSave = false
      this.phase = 'signedOut'; this.error = undefined; this.conflicts = undefined; this.review = undefined
      await this.persist(); this.notify(); return this.view()
    })
  }
  async open(target: 'repository' | 'install' | 'create' | 'device' | 'register' | 'tokens' | 'tokenSettings') {
    const config = this.config()
    const url = target === 'tokens' ? 'https://github.com/settings/personal-access-tokens/new' : target === 'tokenSettings' ? 'https://github.com/settings/personal-access-tokens' : target === 'register' ? 'https://github.com/settings/apps' : target === 'device' ? this.device?.url : target === 'install'
      ? config.slug && `https://github.com/apps/${githubAppSlug.parse(config.slug)}/installations/new` : target === 'create'
        ? `https://github.com/new?name=${repositoryName}&visibility=private` : this.view().repositoryUrl
    if (!url) throw new Error('请先完成 GitHub 应用配置或登录。')
    await this.options.open(url)
  }
  dispose() { this.generation++; this.authorization?.abort(); this.operations.abort(); this.key?.fill(0); this.key = undefined; clearTimeout(this.timer); clearInterval(this.poll); this.stopObserver?.() }
}

import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { opendir, readFile, rename, rm, stat } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import path from 'node:path'
import { homedir } from 'node:os'
import { pipeline } from 'node:stream/promises'
import { Client, type ClientChannel, type ConnectConfig, type FileEntryWithStats, type SFTPWrapper } from 'ssh2'
import { spawn, type IPty } from 'node-pty'
import type { Diagnostic, DiagnosticSection, Directory, FileEdit, Forward, Host, HostStats, LocalShell, PermissionScope, Secret, SessionEvent, SessionRequest, Transfer } from '../shared/api'
import { checksum, Store } from './store'
import { readPrivateKey } from './keys'
import { localProgram } from './local-shells'
import { downloadName, publishDownload } from './desktop-files'
import type { DragFile } from './native-file-drag'
import type { ServerResponse } from 'node:http'
import { proxySocket } from './proxy'
import { ConnectionRoute } from './connection-route'
import type { NetworkSamplingState } from './network-endpoints'
import { diagnosticReport, measureHost, readProcessDetails, readProcesses, traceRoute, type HostSamplingState, type ProcessSamplingState } from './diagnostics'
import { RemoteFileEdits } from './remote-file-edits'
import { topLevelRemotePaths, type RemotePathChange } from '../shared/remote-paths'

const maxText = 1024 * 1024
type ActiveForward = { info: Forward; server: Server; sockets: Set<Socket> }
type Session = {
  id: string; phase: 'opening' | 'ready' | 'closed'; stream?: ClientChannel; terminal?: IPty
  host?: Host; localShell?: LocalShell; abort: AbortController; trace?: Promise<DiagnosticSection[]>
  sampling: HostSamplingState; monitoring?: Promise<HostStats>
  connection: ConnectionRoute; responseMs?: number; responseAt?: number
  processSampling?: ProcessSamplingState; processList?: ReturnType<typeof readProcesses>
  networkSampling?: NetworkSamplingState; networkReport?: ReturnType<typeof diagnosticReport>
  cloud?: CloudSshSource
  clients: Client[]; forwarders: Map<string, ActiveForward>; sftp?: Promise<SFTPWrapper>
  dragMetadata?: Map<string, DragFile>
}
type TrustRequest = { host: Host; fingerprint: string; previous: string[]; algorithm?: string; cloud: boolean; signal: AbortSignal }
export type CloudSshSource = { host: Host; secret: Secret; privateKey?: string; fingerprints: string[]; accountId?: string }

class SshCredentialError extends Error {
  constructor(readonly hostId: string, message: string) { super(message) }
}

export class Sessions {
  private readonly running = new Map<string, Session>()
  private readonly fileEdits = new RemoteFileEdits()
  private readonly fileMoveListeners = new Set<(session: string) => void>()

  onFileMove(listener: (session: string) => void) {
    this.fileMoveListeners.add(listener)
    return () => { this.fileMoveListeners.delete(listener) }
  }

  releaseFile(id: string, file: FileEdit) { this.fileEdits.release(id, file) }

  private movedFile(id: string, changes: RemotePathChange[]) {
    for (const change of changes) this.fileEdits.relocate(id, change)
    this.running.get(id)?.dragMetadata?.clear()
    for (const notify of [...this.fileMoveListeners].map(listener => () => listener(id)).concat(() => this.publish({ id, kind: 'filesMoved', changes }))) {
      try { notify() } catch { /* A closed UI must not turn a completed rename into a failed file operation. */ }
    }
  }
  private readonly retries = new Map<string, { session: string; local: string; remote: string; mode: 'upload' | 'download' | 'archive'; replace: boolean }>()

  private rememberTransferFailure(id: string, session: string, local: string, remote: string, mode: 'upload' | 'download' | 'archive', replace = false) {
    if (!this.running.has(session)) return
    if (this.retries.size >= 100) {
      const oldest = this.retries.keys().next().value
      if (oldest) this.retries.delete(oldest)
    }
    this.retries.set(id, { session, local, remote, mode, replace })
  }

  canRetryTransfer(id: string) { return this.retries.has(id) }
  forgetTransfer(id: string) { this.retries.delete(id) }

  async retryTransfer(id: string, allowOverwrite: (name: string) => Promise<boolean>) {
    const retry = this.retries.get(id)
    if (!retry) throw new Error('原传输任务的会话已关闭，或该记录已失效。')
    this.retries.delete(id)
    const { session, local, remote, mode } = retry
    let overwrite = false
    if (mode === 'upload') {
      try {
        if (!(await stat(local)).isFile()) throw new Error('上传源文件已不可用。')
        const folder = await this.directory(session, path.posix.dirname(remote))
        const name = path.posix.basename(remote)
        overwrite = folder.entries.some(entry => entry.name === name)
        if (retry.replace && !overwrite) throw new Error('原来的覆盖目标已不存在。')
        if (overwrite && !(await allowOverwrite(name))) {
          this.retries.set(id, retry)
          return false
        }
      } catch (error) {
        if (this.running.has(session)) this.retries.set(id, retry)
        throw error
      }
    }
    if (mode === 'archive') await this.archive(session, remote, local)
    else await this.transfer(session, local, remote, mode === 'upload', overwrite)
    return true
  }

  constructor(
    private readonly store: Store,
    private readonly loadSecret: (id: string) => Promise<Secret>,
    private readonly confirm: (request: TrustRequest) => Promise<boolean>,
    private readonly publish: (event: SessionEvent) => void,
    private readonly progress: (event: Transfer) => void,
    private readonly loadProxySecret: (id: string) => Promise<string | undefined> = async () => undefined,
  ) {}

  async create(request: SessionRequest, cloud?: CloudSshSource) {
    if (this.running.has(request.id)) throw new Error('会话 ID 已被占用。')
    if (this.running.size >= 48) throw new Error('已达到会话数量上限。')
    const session: Session = { id: request.id, phase: 'opening', clients: [], forwarders: new Map(), abort: new AbortController(), sampling: {}, connection: new ConnectionRoute(), cloud }
    this.running.set(session.id, session)
    try {
      if (cloud || request.hostId) {
        session.host = { ...(cloud?.host ?? this.store.host(request.hostId!)) }
        await this.openSsh(session, session.host, request)
      } else await this.openLocal(session, request)
      session.cloud = undefined
      this.requireOpen(session)
      session.phase = 'ready'
      this.publish({ id: session.id, kind: 'status', status: 'ready' })
    } catch (error) {
      if (session.phase !== 'closed') this.finish(session, error instanceof Error ? error.message : '会话启动失败。',
        !cloud && error instanceof SshCredentialError && error.hostId === session.host?.id)
      throw error
    }
  }

  private async openLocal(session: Session, { cols, rows, localShell }: SessionRequest) {
    const { executable, args } = await localProgram(localShell)
    this.requireOpen(session)
    session.localShell = localShell
    const terminal = spawn(executable, args, {
      name: 'xterm-256color', cols, rows, cwd: homedir(), env: process.env,
    })
    session.terminal = terminal
    terminal.onData(data => this.publish({ id: session.id, kind: 'output', data }))
    terminal.onExit(() => this.finish(session))
  }

  private async openSsh(session: Session, host: Host, request: SessionRequest) {
    let proxy: ClientChannel | undefined
    if (host.jumpId) {
      const jump = { ...this.store.host(host.jumpId) }
      if (jump.jumpId) throw new Error('当前支持一层跳板机。请为跳板连接取消嵌套设置。')
      const jumpClient = await this.connect(session, jump)
      proxy = await new Promise<ClientChannel>((resolve, reject) => {
        jumpClient.forwardOut('127.0.0.1', 0, host.host, host.port, (error, channel) => error ? reject(error) : resolve(channel))
      })
    }
    const client = await this.connect(session, host, request.secret, proxy)
    const stream = await new Promise<ClientChannel>((resolve, reject) => {
      const pty = { term: 'xterm-256color', cols: request.cols, rows: request.rows }
      const complete = (error: Error | undefined, channel: ClientChannel) => {
        if (error) reject(error)
        else resolve(channel)
      }
      if (host.shell) client.exec(`exec ${host.shell} -l`, { pty }, complete)
      else client.shell(pty, complete)
    })
    this.requireOpen(session)
    session.stream = stream
    const output = (data: Buffer) => this.publish({ id: session.id, kind: 'output', data: new Uint8Array(data) })
    stream.on('data', output)
    stream.stderr.on('data', output)
    stream.on('error', (error: Error) => this.finish(session, error.message))
    stream.on('close', () => this.finish(session))
  }

  private async connect(session: Session, host: Host, override?: Secret, sock?: ClientChannel) {
    const secret = { ...(session.cloud?.secret ?? await this.loadSecret(host.id)), ...override }
    const config: ConnectConfig = {
      host: host.host, port: host.port, username: host.username, readyTimeout: 90000,
      keepaliveInterval: 15000, keepaliveCountMax: 3,
    }
    if (host.auth === 'password') {
      if (!secret.password) throw new SshCredentialError(host.id, '请输入该连接的 SSH 密码。')
      config.password = secret.password
      config.tryKeyboard = true
    } else if (host.auth === 'agent') {
      config.agent = process.env.SSH_AUTH_SOCK || (process.platform === 'win32' ? '\\\\.\\pipe\\openssh-ssh-agent' : undefined)
      if (!config.agent) throw new Error('没有找到 SSH Agent。')
    } else {
      const keyPath = host.keyId ? this.store.key(host.keyId).path : host.keyPath
      if (session.cloud?.privateKey) config.privateKey = session.cloud.privateKey
      else {
        if (!keyPath) throw new Error('请先为该连接选择 SSH 私钥文件。')
        config.privateKey = await readPrivateKey(keyPath)
      }
      config.passphrase = secret.passphrase
    }
    this.requireOpen(session)
    const proxy = host.proxyId && !sock ? { ...this.store.proxy(host.proxyId) } : undefined
    if (proxy) {
      config.sock = await proxySocket(proxy, await this.loadProxySecret(proxy.id), host.host, host.port)
      if (session.phase === 'closed') config.sock.destroy()
    } else config.sock = sock
    this.requireOpen(session)
    const endpoint = JSON.stringify([host.host.toLowerCase(), host.port])
    const cloud = session.cloud
    const trustId = cloud ? cloud.accountId && JSON.stringify(['termius', cloud.accountId, host.host.toLowerCase(), host.port]) : endpoint
    let verifyError: string | undefined
    config.hostVerifier = (key: Buffer, done: (trusted: boolean) => void) => {
      const fingerprint = 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, '')
      const keyType = key.length > 4 && key.readUInt32BE(0) < 200 ? key.toString('ascii', 4, 4 + key.readUInt32BE(0)) : ''
      const publicKey = /^[a-z0-9@._+-]+$/i.test(keyType) ? `${keyType} ${key.toString('base64')}` : undefined
      void (async () => {
        const local = trustId ? this.store.fingerprint(trustId) : undefined
        const known = local ? [local] : cloud?.fingerprints ?? []
        if (!known.includes(fingerprint)) {
          if (!await this.confirm({ host, fingerprint, previous: known, algorithm: publicKey ? keyType : undefined,
            cloud: !!cloud, signal: session.abort.signal })) {
            throw new Error(known.length ? 'SSH 主机指纹已变化。核对指纹后可重新连接。' : '你取消了主机指纹验证。')
          }
          this.requireOpen(session)
          if (trustId) await this.store.replaceFingerprint(trustId, local, fingerprint, cloud ? undefined : publicKey)
        } else if (!cloud && publicKey && !this.store.hostPublicKey(endpoint)) {
          await this.store.saveFingerprint(endpoint, fingerprint, publicKey)
        }
        this.requireOpen(session)
        done(true)
      })().catch(error => {
        verifyError = error instanceof Error ? error.message : '主机指纹验证失败。'
        done(false)
      })
    }
    const client = new Client()
    session.clients.push(client)
    if (config.tryKeyboard) {
      client.on('keyboard-interactive', (_name, _instructions, _language, prompts, finish) => {
        const singleHiddenPrompt = prompts.length === 1 && prompts[0] && !prompts[0].echo && /password|密码/i.test(prompts[0].prompt)
        finish(singleHiddenPrompt && config.password ? [config.password] : [])
      })
    }
    return new Promise<Client>((resolve, reject) => {
      let connected = false
      client.on('ready', () => {
        connected = true
        if (proxy) session.connection.add({ kind: 'proxy', name: proxy.name, host: proxy.host, port: proxy.port,
          protocol: proxy.kind === 'socks5' ? 'SOCKS5' : 'HTTP CONNECT' })
        session.connection.add({ kind: host.id === session.host?.id ? 'target' : 'jump', name: host.name, host: host.host, port: host.port })
        resolve(client)
      })
      client.on('error', error => {
        if (connected) this.finish(session, error.message)
        else if (!verifyError && host.auth !== 'agent' && error.level === 'client-authentication') {
          reject(new SshCredentialError(host.id, error.message))
        } else reject(new Error(verifyError || error.message))
      })
      client.on('close', () => {
        if (connected) this.finish(session)
        else reject(new Error(verifyError || 'SSH 连接已关闭。'))
      })
      try { client.connect(config) }
      catch (error) {
        if (host.auth === 'key' && error instanceof Error && /^Cannot parse privateKey: .*passphrase/i.test(error.message)) {
          reject(new SshCredentialError(host.id, '请核对 SSH 私钥口令。'))
        } else reject(error)
      }
    })
  }

  write(id: string, data: string) {
    const session = this.running.get(id)
    if (session?.phase !== 'ready') return
    session.terminal?.write(data)
    session.stream?.write(data)
  }

  resize(id: string, cols: number, rows: number) {
    const session = this.running.get(id)
    if (!session || session.phase === 'closed') return
    session.terminal?.resize(cols, rows)
    session.stream?.setWindow(rows, cols, 0, 0)
  }

  close(id: string) {
    const session = this.running.get(id)
    if (session) this.finish(session)
  }

  closeAll() {
    for (const session of this.running.values()) this.finish(session)
  }

  private requireOpen(session: Session) {
    if (session.phase === 'closed') throw new Error('会话已关闭。')
  }

  private finish(session: Session, error?: string, needsCredential = false) {
    this.fileEdits.clear(session.id)
    if (session.phase === 'closed') return
    session.phase = 'closed'
    session.abort.abort()
    this.running.delete(session.id)
    for (const [id, retry] of this.retries) if (retry.session === session.id) this.retries.delete(id)
    for (const forward of session.forwarders.values()) this.stopForward(forward)
    session.forwarders.clear()
    session.stream?.close()
    try { session.terminal?.kill() } catch { /* Already exited. */ }
    for (const client of [...session.clients].reverse()) client.destroy()
    this.publish({ id: session.id, kind: 'status', status: error ? 'error' : 'closed', message: error,
      ...(needsCredential && { needsCredential: true }) })
  }

  private ssh(id: string) {
    const session = this.running.get(id)
    if (!session || session.phase !== 'ready' || !session.clients.length) throw new Error('需要已连接的 SSH 会话。')
    return { session, client: session.clients.at(-1)! }
  }

  private sftp(id: string) {
    const { session, client } = this.ssh(id)
    session.sftp ??= new Promise<SFTPWrapper>((resolve, reject) => {
      client.sftp((error, sftp) => {
        if (error) return reject(new Error('无法启动 SFTP 子系统。请确认远端支持 SFTP。', { cause: error }))
        sftp.on('close', () => { session.sftp = undefined })
        sftp.on('error', () => { session.sftp = undefined })
        resolve(sftp)
      })
    }).catch(error => { session.sftp = undefined; throw error })
    return session.sftp
  }

  async directory(id: string, requested: string): Promise<Directory> {
    const sftp = await this.sftp(id)
    const directory = await sftpCall<string>(done => sftp.realpath(requested || '.', done))
    const list = await listDirectory(sftp, directory)
    const metadata = this.ssh(id).session.dragMetadata ??= new Map<string, DragFile>()
    // Reuse metadata already shown in the file list so drag startup needs no RTT.
    for (const file of list) {
      if ((!file.attrs.isFile() && !file.attrs.isDirectory()) || /[\/\0]/.test(file.filename)) continue
      const remote = path.posix.join(directory, file.filename)
      metadata.delete(remote)
      metadata.set(remote, { remote, name: downloadName(remote), size: file.attrs.isDirectory() ? 0 : file.attrs.size,
        modified: file.attrs.mtime, ...(file.attrs.isDirectory() && { directory: true }) })
      if (metadata.size > 5000) metadata.delete(metadata.keys().next().value!)
    }
    const entries = list.filter(file => file.filename !== '.' && file.filename !== '..' && !file.filename.includes('/'))
      .map(file => {
        const names = /^[bcdlps-][rwxstST-]{9}\+?\s+\d+\s+(\S+)\s+(\S+)/.exec(file.longname)
        return {
        name: file.filename, kind: file.attrs.isDirectory() ? 'directory' as const : file.attrs.isSymbolicLink() ? 'link' as const : 'file' as const,
        size: file.attrs.size, modified: file.attrs.mtime * 1000,
        mode: file.attrs.mode, user: names?.[1] ?? (file.attrs.uid === undefined ? undefined : String(file.attrs.uid)),
        group: names?.[2] ?? (file.attrs.gid === undefined ? undefined : String(file.attrs.gid)),
      } })
      .sort((a, b) => Number(b.kind === 'directory') - Number(a.kind === 'directory') || a.name.localeCompare(b.name, undefined, { numeric: true }))
    return { path: directory, entries }
  }

  async completePath(id: string, parent: string, prefix: string, cwd?: string, showHidden = false, fullPath = false) {
    const session = this.running.get(id)
    if (!session || session.phase !== 'ready') return []
    const visible = (name: string) => !/[\u0000-\u001f\u007f]/.test(name) && (showHidden || !name.startsWith('.') || prefix.startsWith('.'))
    try {
      if (session.host) {
        const requested = parent.startsWith('~/') ? parent.slice(2) || '.' :
          parent.startsWith('/') ? path.posix.resolve(parent) :
          cwd?.startsWith('~') ? path.posix.join(cwd.slice(2), parent || '.') || '.' :
          cwd ? path.posix.resolve(cwd, parent || '.') : parent || '.'
        const { path: resolved, entries } = await this.directory(id, requested)
        return entries.filter(({ name }) => visible(name) && name.startsWith(prefix)).slice(0, 30)
          .map(({ name, kind }) => ({ name, directory: kind === 'directory', ...(fullPath && { path: path.posix.join(resolved, name) }) }))
      }
      if (!session.terminal || session.localShell === 'wsl' || session.localShell === 'git-bash') return []
      const windows = process.platform === 'win32'
      const base = cwd && windows ? cwd.replace(/^\/([a-z]:\/)/i, '$1') : cwd
      const homeRelative = /^~[/\\]/.test(parent)
      const local = path.resolve(homeRelative ? homedir() : base || homedir(), homeRelative ? parent.slice(2) : parent || '.')
      const results = []
      const directory = await opendir(local)
      for await (const entry of directory) {
        const matches = windows ? entry.name.toLowerCase().startsWith(prefix.toLowerCase()) : entry.name.startsWith(prefix)
        if (!matches || !visible(entry.name)) continue
        results.push({ name: entry.name, directory: entry.isDirectory(), ...(fullPath && { path: path.join(local, entry.name) }) })
        if (results.length >= 30 || session.abort.signal.aborted) break
      }
      return results
    } catch { return [] }
  }

  async remoteKind(id: string, remote: string): Promise<'file' | 'directory'> {
    const sftp = await this.sftp(id)
    const info = await sftpCall<import('ssh2').Stats>(done => sftp.stat(remote, done))
      .catch(() => { throw new Error('无法访问该项目的目标，请检查符号链接和读取权限。') })
    if (info.isDirectory()) return 'directory'
    if (info.isFile()) return 'file'
    throw new Error('该项目不是可打开的文件或文件夹。')
  }

  private async editableTarget(sftp: SFTPWrapper, remote: string) {
    return sftpCall<string>(done => sftp.realpath(remote, done))
  }

  async readFile(id: string, remote: string): Promise<FileEdit> {
    return this.fileEdits.run(id, async () => {
      const sftp = await this.sftp(id)
      const target = await this.editableTarget(sftp, remote)
      const contents = await this.readText(sftp, target)
      return this.fileEdits.track(id, { path: remote, ...(target !== remote && { target }),
        text: new TextDecoder('utf-8', { fatal: true }).decode(contents), version: checksum(contents) })
    })
  }

  async verifyRegularFile(id: string, remote: string, limit: number) {
    const sftp = await this.sftp(id)
    const target = await this.editableTarget(sftp, remote)
    const info = await sftpCall<import('ssh2').Stats>(done => sftp.lstat(target, done))
    if (!info.isFile() || !Number.isFinite(info.size) || info.size > limit) throw new Error('请选择符合预览大小限制的常规文件。')
  }

  async writeFile(id: string, file: FileEdit) {
    return this.fileEdits.run(id, async () => {
      file = this.fileEdits.resolve(id, file)
      const sftp = await this.sftp(id)
      if (Buffer.byteLength(file.text) > maxText) throw new Error('文本编辑器仅支持 1 MB 以内的文件。')
      const target = await this.editableTarget(sftp, file.path)
      if (target !== (file.target ?? file.path)) throw new Error('文件或符号链接的目标已改变，请重新打开后再编辑。')
      const previous = await this.readText(sftp, target)
      if (checksum(previous) !== file.version) throw new Error('远程文件自打开后已变化。请重新打开后再编辑。')
      const meta = await sftpCall<import('ssh2').Stats>(done => sftp.lstat(target, done))
      const temp = path.posix.join(path.posix.dirname(target), '.shell-workbench-' + randomUUID())
      try {
        await sftpVoid(done => sftp.writeFile(temp, Buffer.from(file.text), { flag: 'wx', mode: meta.mode & 0o777 }, done))
        if (await this.editableTarget(sftp, file.path) !== target) throw new Error('文件或符号链接的目标已改变，请重新打开后再编辑。')
        await sftpVoid(done => sftp.ext_openssh_rename(temp, target, done))
      } finally {
        await sftpVoid(done => sftp.unlink(temp, done)).catch(() => {})
      }
      return this.fileEdits.saved(id, { ...file, version: checksum(Buffer.from(file.text)) })
    })
  }

  private async readText(sftp: SFTPWrapper, remote: string) {
    const info = await sftpCall<import('ssh2').Stats>(done => sftp.lstat(remote, done))
    if (!info.isFile() || !Number.isSafeInteger(info.size) || info.size < 0 || info.size > maxText) throw new Error('只能编辑 1 MB 以内的常规文本文件。')
    const stream = sftp.createReadStream(remote)
    const chunks: Buffer[] = []
    let count = 0
    for await (const chunk of stream) {
      const buffer: Buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      count += buffer.length
      if (count > maxText || buffer.includes(0)) throw new Error('文件超出文本编辑范围。')
      chunks.push(buffer)
    }
    return Buffer.concat(chunks)
  }

  async mkdir(id: string, parent: string, name: string) {
    const sftp = await this.sftp(id)
    await sftpVoid(done => sftp.mkdir(path.posix.join(parent, name), done))
  }

  async createFile(id: string, parent: string, name: string) {
    const sftp = await this.sftp(id)
    await sftpVoid(done => sftp.writeFile(path.posix.join(parent, name), Buffer.alloc(0), { flag: 'wx', mode: 0o644 }, done))
  }

  async chmod(id: string, remote: string, mode: number, scope?: PermissionScope, mask = 0o7777) {
    const sftp = await this.sftp(id)
    const signal = this.ssh(id).session.abort.signal
    const stat = (target: string) => sftpCall<import('ssh2').Stats>(done => sftp.lstat(target, done))
    const entry = await stat(remote)
    if (entry.isSymbolicLink()) throw new Error('请选择符号链接指向的真实文件或目录。')
    const apply = async (target: string, meta: import('ssh2').Stats) => {
      const current = Number.isInteger(meta.mode) ? meta.mode & 0o7777 : undefined
      if (current === undefined && mask !== 0o7777) throw new Error('无法读取当前权限，不能保留其中的权限位。')
      const next = ((current ?? 0) & ~mask) | (mode & mask)
      if (next === current) return false
      await sftpVoid(done => sftp.chmod(target, next, done))
      return true
    }
    if (!scope) {
      await apply(remote, entry)
      return
    }
    const root = path.posix.normalize(remote).replace(/\/+$/, '') || '/'
    if (!entry.isDirectory() || !root.startsWith('/') || root === '/') throw new Error('请选择根目录以外的远程文件夹。')

    const targets: string[] = []
    let visited = 1
    const scan = async (target: string, directory: boolean, depth = 0) => {
      signal.throwIfAborted()
      if (depth > 64) throw new Error('目录超过递归权限设置支持的范围。')
      if (directory) {
        for (const { filename } of await listDirectory(sftp, target)) {
          if (filename === '.' || filename === '..') continue
          if (++visited > 5000) throw new Error('目录超过递归权限设置支持的范围。')
          if (!filename || /[\/\0]/.test(filename)) throw new Error('远程目录包含无效文件名。')
          const child = path.posix.join(target, filename)
          const meta = await stat(child)
          if (meta.isDirectory() || meta.isFile()) await scan(child, meta.isDirectory(), depth + 1)
        }
      }
      if (scope === 'all' || (directory ? scope === 'directories' : scope === 'files')) targets.push(target)
    }
    await scan(root, true)
    let changed = 0
    for (const target of targets) {
      try {
        signal.throwIfAborted()
        const meta = await stat(target)
        if (meta.isSymbolicLink()) throw new Error('检测到符号链接。')
        if (await apply(target, meta)) changed++
      } catch {
        throw new Error(`递归权限修改中断，已更新 ${changed} 项。请刷新后检查结果。`)
      }
    }
  }

  async removeTree(id: string, remote: string | string[]) {
    const targets = [...new Set(Array.isArray(remote) ? remote : [remote])]
    if (!targets.length || targets.some(target =>
      !target.startsWith('/') || target.includes('\0') || target.split('/').some(part => part === '.' || part === '..') ||
      path.posix.normalize(target) === '/')) throw new Error('请选择有效的远程文件或文件夹。')

    const { client, session } = this.ssh(id)
    const batches: string[][] = [[]]
    let length = 0
    for (const target of targets) {
      const quoted = shArg(path.posix.normalize(target).replace(/\/+$/, ''))
      const bytes = Buffer.byteLength(quoted) + 1
      if (length + bytes > 64 * 1024 && length) { batches.push([]); length = 0 }
      batches.at(-1)!.push(quoted)
      length += bytes
    }
    for (const batch of batches) {
      session.abort.signal.throwIfAborted()
      const { channel, exited } = await remoteCommand(client, `exec rm -rf -- ${batch.join(' ')}`)
      channel.resume()
      if (await exited !== 0) throw new Error('远程删除未完成。请检查目标权限及剩余文件。')
    }
  }

  async archive(id: string, remote: string, local: string) {
    const target = path.posix.normalize(remote).replace(/\/+$/, '')
    if (!target.startsWith('/') || target === '/') throw new Error('请选择远程文件或目录。')
    const { session, client } = this.ssh(id)
    const transfer: Transfer = { id: randomUUID(), sessionId: id, direction: 'download', name: path.basename(local), status: 'running', bytes: 0, total: 0 }
    const temp = local + '.shell-workbench-' + transfer.id
    this.progress({ ...transfer })
    let channel: ClientChannel | undefined
    try {
      const command = `exec tar -czf - -C ${shArg(path.posix.dirname(target))} -- ${shArg(path.posix.basename(target))}`
      const opened = await remoteCommand(client, command)
      channel = opened.channel
      const [, code] = await Promise.all([pipeline(channel, createWriteStream(temp, { flags: 'wx' }), { signal: session.abort.signal }), opened.exited])
      if (code !== 0) throw new Error('远端打包失败。请检查 tar 和文件读取权限。')
      transfer.bytes = transfer.total = (await stat(temp)).size
      transfer.destination = await publishDownload(temp, local)
      transfer.name = path.basename(transfer.destination)
      transfer.status = 'done'
    } catch (error) {
      transfer.status = 'error'
      transfer.error = error instanceof Error ? error.message : String(error)
      throw error
    } finally {
      channel?.close()
      await rm(temp, { force: true }).catch(() => {})
      if (transfer.status === 'error') this.rememberTransferFailure(transfer.id, id, local, remote, 'archive')
      this.progress({ ...transfer })
    }
  }

  async rename(id: string, parent: string, oldName: string, newName: string) {
    return this.fileEdits.run(id, async () => {
      const sftp = await this.sftp(id)
      const from = path.posix.join(parent, oldName)
      const to = path.posix.join(parent, newName)
      if (from === to) return
      if (await remoteStat(sftp, to)) throw new Error(`目标目录已有同名项目：${newName}`)
      const canonicalParent = await sftpCall<string>(done => sftp.realpath(parent, done))
      await sftpVoid(done => sftp.rename(from, to, done))
      const canonicalFrom = path.posix.join(canonicalParent, oldName)
      this.movedFile(id, [{ from, to }, ...(canonicalFrom !== from ?
        [{ from: canonicalFrom, to: path.posix.join(canonicalParent, newName) }] : [])])
    })
  }

  async moveFiles(id: string, sources: string[], destination: string) {
    return this.fileEdits.run(id, async () => {
      const sftp = await this.sftp(id)
      const real = (target: string) => sftpCall<string>(done => sftp.realpath(target, done))
      const folder = path.posix.normalize(await real(destination))
      if (!(await sftpCall<import('ssh2').Stats>(done => sftp.stat(folder, done))).isDirectory()) throw new Error('移动目标必须是远程目录。')
      const plan = new Map<string, string>()
      const names = new Set<string>()
      const aliases = new Map<string, string>()
      for (const source of topLevelRemotePaths(sources.map(source => path.posix.normalize(source).replace(/\/$/, '')))) {
        const normalized = path.posix.normalize(source).replace(/\/$/, '')
        if (!normalized.startsWith('/') || normalized === '/') throw new Error('请选择远程目录内的项目。')
        const name = path.posix.basename(normalized)
        const from = path.posix.join(await real(path.posix.dirname(normalized)), name)
        const to = path.posix.join(folder, name)
        if (from === to || plan.has(from)) continue
        if (folder === from || folder.startsWith(from + '/')) throw new Error('不能将目录移动到自身或子目录。')
        if (names.has(name) || await remoteStat(sftp, to)) throw new Error(`目标目录已有同名项目：${name}`)
        if (!await remoteStat(sftp, from)) throw new Error(`源项目已不存在：${name}`)
        names.add(name)
        plan.set(from, to)
        aliases.set(from, normalized)
      }
      let moved = 0
      for (const [from, to] of plan) {
        try {
          await sftpVoid(done => sftp.rename(from, to, done))
          moved++
          const alias = aliases.get(from)!
          this.movedFile(id, [{ from, to }, ...(alias !== from ? [{ from: alias, to }] : [])])
        }
        catch (failure) {
          const detail = failure instanceof Error ? failure.message : String(failure)
          throw new Error(`已移动 ${moved} 项，移动 ${path.posix.basename(from)} 时中断。${detail}`)
        }
      }
      return moved
    })
  }

  async describeDragFiles(id: string, paths: string[]): Promise<DragFile[]> {
    if (!paths.length || paths.length > 50) throw new Error('一次最多可拖出 50 个文件或文件夹。')
    const sftp = await this.sftp(id)
    const { session } = this.ssh(id)
    const files = await Promise.all([...new Set(paths)].map(async remote => {
      const cached = session.dragMetadata?.get(remote)
      if (cached && Number.isSafeInteger(cached.size) && cached.size >= 0) return cached
      let info = await remoteStat(sftp, remote)
      const followLink = info?.isSymbolicLink()
      if (followLink) info = await sftpCall<import('ssh2').Stats>(done => sftp.stat(remote, done))
      if (!info || (!info.isFile() && !info.isDirectory()) || !Number.isSafeInteger(info.size) || info.size < 0) throw new Error('只可拖出普通文件或文件夹。')
      return { remote, name: downloadName(remote), size: info.isDirectory() ? 0 : info.size, modified: info.mtime,
        ...(info.isDirectory() && { directory: true }), ...(followLink && { followLink: true }) }
    }))
    const names = new Set<string>()
    for (const { name } of files) {
      if (names.has(name.toLowerCase())) throw new Error('选中文件的本机名称重复，请分开拖出。')
      names.add(name.toLowerCase())
    }
    return files
  }

  async describeDragTree(id: string, root: DragFile, signal: AbortSignal): Promise<DragFile[]> {
    const sftp = await this.sftp(id)
    let count = 0
    const walk = async (file: DragFile, ancestors: Set<string>, depth: number): Promise<DragFile[]> => {
      signal.throwIfAborted()
      if (++count > 10000 || depth > 32) throw new Error('拖出的目录过大或层级过深，请分批下载。')
      if (!file.directory) return [file]
      const canonical = await sftpCall<string>(done => sftp.realpath(file.remote, done))
      if (ancestors.has(canonical)) throw new Error('文件夹包含循环符号链接，无法拖出。')
      const parents = new Set([...ancestors, canonical])
      const children = (await listDirectory(sftp, file.remote)).filter(entry => entry.filename !== '.' && entry.filename !== '..')
      const names = new Set<string>()
      const output: DragFile[] = [file]
      for (let offset = 0; offset < children.length; offset += 8) {
        const batch = await Promise.all(children.slice(offset, offset + 8).map(async entry => {
          if (!entry.filename || /[\/\0]/.test(entry.filename)) throw new Error('目录包含无效文件名。')
          const name = downloadName(entry.filename)
          if (names.has(name.toLowerCase())) throw new Error('目录包含转换后同名的文件，请分开下载。')
          names.add(name.toLowerCase())
          const remote = path.posix.join(file.remote, entry.filename)
          const followLink = entry.attrs.isSymbolicLink()
          const info = followLink ? await sftpCall<import('ssh2').Stats>(done => sftp.stat(remote, done)) : entry.attrs
          if ((!info.isFile() && !info.isDirectory()) || !Number.isSafeInteger(info.size) || info.size < 0) {
            throw new Error('目录包含不可下载的特殊文件。')
          }
          return { remote, name: file.name + '/' + name, size: info.isDirectory() ? 0 : info.size,
            modified: info.mtime, ...(info.isDirectory() && { directory: true }), ...(followLink && { followLink: true }) }
        }))
        for (const child of batch) output.push(...await walk(child, parents, depth + 1))
      }
      return output
    }
    return walk(root, new Set(), 0)
  }

  async streamDragFile(id: string, file: DragFile, start: number, destination: ServerResponse, signal: AbortSignal) {
    const cancelled = new AbortController()
    const disconnected = () => { if (!destination.writableFinished) cancelled.abort() }
    destination.once('close', disconnected)
    const active = AbortSignal.any([signal, this.ssh(id).session.abort.signal, cancelled.signal])
    const transfer: Transfer = { id: randomUUID(), sessionId: id, direction: 'download', name: file.name,
      status: 'running', bytes: start, total: file.size }
    this.progress({ ...transfer })
    try {
      active.throwIfAborted()
      const sftp = await this.sftp(id)
      const info = file.followLink ? await sftpCall<import('ssh2').Stats>(done => sftp.stat(file.remote, done)) : await remoteStat(sftp, file.remote)
      if (!info?.isFile() || info.size !== file.size || info.mtime !== file.modified) throw new Error('远程文件已变化，请重新拖动。')
      active.throwIfAborted()
      // Finder/Explorer can close HTTP as soon as Content-Length is satisfied.
      // Bound SFTP reads so EOF does not need another remote round trip.
      const source = sftp.createReadStream(file.remote, { start, ...(file.size > start ? { end: file.size - 1 } : {}) })
      let last = 0
      source.on('data', (chunk: Buffer) => {
        transfer.bytes += chunk.length
        if (Date.now() - last >= 200) { last = Date.now(); this.progress({ ...transfer }) }
      })
      try { await pipeline(source, destination, { signal: active }) }
      catch (error) {
        // A delayed SFTP CLOSE failure cannot undo an exact, fully ended response.
        // Partial writes, missing EOF and receiver cancellation remain failures.
        if (!source.readableEnded || !destination.writableFinished || transfer.bytes !== file.size) throw error
      }
      if (transfer.bytes !== file.size) throw new Error('远程文件传输不完整。')
      transfer.status = 'done'
    } catch (error) {
      transfer.status = 'error'
      transfer.error = active.aborted ? '文件拖放已取消或连接已断开。' : error instanceof Error ? error.message : String(error)
      throw error
    } finally {
      destination.off('close', disconnected)
      this.progress({ ...transfer })
    }
  }

  async removeFile(id: string, file: string, directory: boolean) {
    const sftp = await this.sftp(id)
    await sftpVoid(done => directory ? sftp.rmdir(file, done) : sftp.unlink(file, done))
  }

  async transfer(id: string, local: string, remote: string, uploading: boolean, overwrite = false) {
    const sftp = await this.sftp(id)
    const transfer: Transfer = { id: randomUUID(), sessionId: id, direction: uploading ? 'upload' : 'download',
      name: uploading ? path.posix.basename(remote) : path.basename(local), status: 'running', bytes: 0, total: 0 }
    this.progress({ ...transfer })
    let last = 0
    const step = (bytes: number, _chunk: number, total: number) => {
      Object.assign(transfer, { bytes, total })
      if (Date.now() - last > 100 || bytes === total) { last = Date.now(); this.progress({ ...transfer }) }
    }
    const temporary = local + '.shell-workbench-' + transfer.id
    try {
      if (uploading) {
        const previous = await remoteStat(sftp, remote)
        if (overwrite && !previous?.isFile()) throw new Error('覆盖目标已不存在或不是普通文件。')
        if (!overwrite && previous) throw new Error('目标已存在，请刷新后再试。')
        if (previous && ![previous.uid, previous.gid, previous.mode].every(Number.isInteger)) {
          throw new Error('远端未提供完整的原有权限信息，文件未被替换。')
        }
        const temporary = path.posix.join(path.posix.dirname(remote), '.shell-workbench-' + transfer.id)
        const staging = previous ? path.posix.join(temporary, 'upload') : temporary
        if (previous) await sftpVoid(done => sftp.mkdir(temporary, { mode: 0o700 }, done))
        try {
          await sftpVoid(done => sftp.fastPut(local, staging, { step }, done))
          if (previous) await replaceUploadedFile(sftp, staging, remote, previous)
          else await sftpVoid(done => sftp.rename(staging, remote, done))
        } finally {
          await sftpVoid(done => sftp.unlink(staging, done)).catch(() => {})
          if (previous) await sftpVoid(done => sftp.rmdir(temporary, done)).catch(() => {})
        }
      } else {
        await sftpVoid(done => sftp.fastGet(remote, temporary, { step }, done))
        transfer.destination = await publishDownload(temporary, local)
        transfer.name = path.basename(transfer.destination)
      }
      transfer.status = 'done'
    } catch (error) {
      transfer.status = 'error'
      transfer.error = error instanceof Error ? error.message : String(error)
      throw error
    } finally {
      if (!uploading) await rm(temporary, { force: true }).catch(() => {})
      if (transfer.status === 'error') this.rememberTransferFailure(transfer.id, id, local, remote, uploading ? 'upload' : 'download', overwrite)
      this.progress({ ...transfer })
    }
  }

  async measureDownload(id: string) {
    const { session, client } = this.ssh(id)
    const size = 4 * 1024 * 1024
    const signal = AbortSignal.any([session.abort.signal, AbortSignal.timeout(18000)])
    return new Promise<{ bytes: number; milliseconds: number }>((resolve, reject) => {
      let channel: ClientChannel | undefined
      const start = performance.now()
      const abort = () => { channel?.close(); reject(new Error('SSH 下载测速超时或会话已关闭。')) }
      signal.addEventListener('abort', abort, { once: true })
      void remoteCommand(client, 'exec dd if=/dev/urandom bs=65536 count=64 2>/dev/null').then(async opened => {
        channel = opened.channel
        if (signal.aborted) { channel.close(); return }
        let bytes = 0
        for await (const chunk of channel) {
          bytes += (chunk as Buffer).length
          if (bytes > size) throw new Error('测速响应超出预期大小。')
        }
        if (await opened.exited !== 0 || bytes !== size) throw new Error('远端未能完成 SSH 下载测速。')
        resolve({ bytes, milliseconds: Math.max(1, performance.now() - start) })
      }).catch(reject).finally(() => { signal.removeEventListener('abort', abort); channel?.close() })
    })
  }

  async stats(id: string): Promise<HostStats> {
    const { session, client } = this.ssh(id)
    session.monitoring ??= measureHost(client, session.abort.signal, session.sampling).then(info => {
      session.responseMs = info.responseMs
      session.responseAt = Date.now()
      return info
    }).finally(() => { session.monitoring = undefined })
    return session.monitoring
  }

  sessionConnection(id: string) {
    const { session } = this.ssh(id)
    return session.connection.read(session.abort.signal, session.responseMs, session.responseAt)
  }

  processes(id: string) {
    const { session, client } = this.ssh(id)
    session.processSampling ??= {}
    session.processList ??= readProcesses(client, session.abort.signal, session.processSampling).finally(() => { session.processList = undefined })
    return session.processList
  }

  processDetails(id: string, pid: number, started?: string) {
    const { session, client } = this.ssh(id)
    return readProcessDetails(client, session.abort.signal, pid, started)
  }

  sshAddress(id: string) { return this.ssh(id).session.host!.host }
  sshSignal(id: string) { return this.ssh(id).session.abort.signal }

  diagnostic(id: string, kind: Diagnostic) {
    const { session, client } = this.ssh(id)
    if (kind === 'trace') {
      session.trace ??= traceRoute(session.host!.host, session.abort.signal).finally(() => { session.trace = undefined })
      return session.trace
    }
    if (kind === 'network') {
      session.networkSampling ??= {}
      return session.networkReport ??= diagnosticReport(client, kind, session.abort.signal, session.networkSampling)
        .finally(() => { session.networkReport = undefined })
    }
    return diagnosticReport(client, kind, session.abort.signal)
  }

  forwards(id: string) { return [...this.ssh(id).session.forwarders.values()].map(item => item.info) }

  async addForward(id: string, port: number, target: string, targetPort: number): Promise<Forward> {
    const { session, client } = this.ssh(id)
    const info = { id: randomUUID(), address: '127.0.0.1', port, target, targetPort }
    const sockets = new Set<Socket>()
    const server = createServer(socket => {
      sockets.add(socket)
      socket.on('error', () => socket.destroy())
      socket.on('close', () => sockets.delete(socket))
      client.forwardOut('127.0.0.1', socket.remotePort ?? 0, target, targetPort, (error, channel) => {
        if (error) { socket.destroy(); return }
        if (socket.destroyed) { channel.close(); return }
        channel.on('error', () => socket.destroy())
        socket.on('close', () => channel.close())
        socket.pipe(channel).pipe(socket)
      })
    })
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, '127.0.0.1', () => resolve())
      })
      this.requireOpen(session)
      const address = server.address()
      if (address && typeof address !== 'string') info.port = address.port
      session.forwarders.set(info.id, { info, server, sockets })
      return info
    } catch (error) {
      this.stopForward({ info, server, sockets })
      throw error
    }
  }

  removeForward(id: string, forwardId: string) {
    const { session } = this.ssh(id)
    const forward = session.forwarders.get(forwardId)
    if (forward) this.stopForward(forward)
    session.forwarders.delete(forwardId)
  }

  private stopForward({ server, sockets }: ActiveForward) {
    for (const socket of sockets) socket.destroy()
    server.close()
  }
}

function sftpCall<T>(run: (done: (error: Error | null | undefined, result: T) => void) => void): Promise<T> {
  return new Promise((resolve, reject) => run((error, result) => error ? reject(error) : resolve(result)))
}

async function remoteStat(sftp: SFTPWrapper, target: string) {
  try { return await sftpCall<import('ssh2').Stats>(done => sftp.lstat(target, done)) }
  catch (error) {
    if ((error as { code?: unknown }).code !== 2) throw error
    return undefined
  }
}

async function replaceUploadedFile(sftp: SFTPWrapper, staging: string, target: string, previous: import('ssh2').Stats) {
  const mode = previous.mode & 0o7777
  try {
    const uploaded = await remoteStat(sftp, staging)
    if (!uploaded?.isFile()) throw new Error('找不到待替换的上传文件。')
    const changeOwner = uploaded.uid !== previous.uid || uploaded.gid !== previous.gid
    if (changeOwner) await sftpVoid(done => sftp.chown(staging, previous.uid, previous.gid, done))
    // Ownership changes may clear special permission bits on Linux.
    if (changeOwner || (uploaded.mode & 0o7777) !== mode) await sftpVoid(done => sftp.chmod(staging, mode, done))
    const preserved = await remoteStat(sftp, staging)
    if (!preserved?.isFile() || preserved.uid !== previous.uid || preserved.gid !== previous.gid || (preserved.mode & 0o7777) !== mode) {
      throw new Error('远端返回的文件属性不一致。')
    }
  } catch (error) {
    throw new Error('无法保留原文件的权限、属主和属组，文件未被替换。', { cause: error })
  }

  const latest = await remoteStat(sftp, target)
  if (!latest?.isFile() || latest.uid !== previous.uid || latest.gid !== previous.gid || latest.mode !== previous.mode ||
    latest.size !== previous.size || latest.mtime !== previous.mtime) throw new Error('目标在上传期间已变化，文件未被替换。')
  await sftpVoid(done => sftp.ext_openssh_rename(staging, target, done))
}

function sftpVoid(run: (done: (error?: Error | null) => void) => void): Promise<void> {
  return new Promise((resolve, reject) => run(error => error ? reject(error) : resolve()))
}

function listDirectory(sftp: SFTPWrapper, directory: string) {
  return sftpCall<FileEntryWithStats[]>(done => sftp.readdir(directory, done))
}

const shArg = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'"

function remoteCommand(client: Client, command: string) {
  return new Promise<{ channel: ClientChannel; exited: Promise<number | undefined> }>((resolve, reject) => {
    client.exec(command, (error, channel) => {
      if (error) { reject(error); return }
      let code: number | undefined
      channel.stderr.resume()
      const exited = new Promise<number | undefined>(done => {
        channel.once('exit', (status: number) => { code = status })
        channel.once('error', () => done(undefined))
        channel.once('close', () => done(code))
      })
      resolve({ channel, exited })
    })
  })
}

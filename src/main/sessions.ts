import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { opendir, readFile, rename, rm, stat } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import path from 'node:path'
import { homedir } from 'node:os'
import { pipeline } from 'node:stream/promises'
import { Client, type ClientChannel, type ConnectConfig, type FileEntryWithStats, type SFTPWrapper } from 'ssh2'
import { spawn, type IPty } from 'node-pty'
import type { Diagnostic, DiagnosticSection, Directory, FileEdit, Forward, Host, HostStats, LocalShell, Secret, SessionEvent, SessionRequest, Transfer } from '../shared/api'
import { checksum, Store } from './store'
import { readPrivateKey } from './keys'
import { localProgram } from './local-shells'
import { publishDownload } from './desktop-files'
import { proxySocket } from './proxy'
import { diagnosticReport, measureHost, readProcessDetails, readProcesses, traceRoute, type HostSamplingState } from './diagnostics'

const maxText = 1024 * 1024
type ActiveForward = { info: Forward; server: Server; sockets: Set<Socket> }
type Session = {
  id: string; phase: 'opening' | 'ready' | 'closed'; stream?: ClientChannel; terminal?: IPty
  host?: Host; localShell?: LocalShell; abort: AbortController; trace?: Promise<DiagnosticSection[]>
  sampling: HostSamplingState; monitoring?: Promise<HostStats>
  cloud?: CloudSshSource
  clients: Client[]; forwarders: Map<string, ActiveForward>; sftp?: Promise<SFTPWrapper>
}
type TrustRequest = { host: Host; fingerprint: string; previous: string[]; algorithm?: string; cloud: boolean; signal: AbortSignal }
export type CloudSshSource = { host: Host; secret: Secret; privateKey?: string; fingerprints: string[]; accountId?: string }

export class Sessions {
  private readonly running = new Map<string, Session>()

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
    const session: Session = { id: request.id, phase: 'opening', clients: [], forwarders: new Map(), abort: new AbortController(), sampling: {}, cloud }
    this.running.set(session.id, session)
    try {
      if (cloud || request.hostId) {
        session.host = cloud?.host ?? this.store.host(request.hostId!)
        await this.openSsh(session, session.host, request)
      } else await this.openLocal(session, request)
      session.cloud = undefined
      this.requireOpen(session)
      session.phase = 'ready'
      this.publish({ id: session.id, kind: 'status', status: 'ready' })
    } catch (error) {
      if (session.phase !== 'closed') this.finish(session, error instanceof Error ? error.message : '会话启动失败。')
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
      const jump = this.store.host(host.jumpId)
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
      if (!secret.password) throw new Error('请输入该连接的 SSH 密码。')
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
    if (host.proxyId && !sock) {
      config.sock = await proxySocket(this.store.proxy(host.proxyId), await this.loadProxySecret(host.proxyId), host.host, host.port)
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
      client.on('ready', () => { connected = true; resolve(client) })
      client.on('error', error => connected ? this.finish(session, error.message) : reject(new Error(verifyError || error.message)))
      client.on('close', () => {
        if (connected) this.finish(session)
        else reject(new Error(verifyError || 'SSH 连接已关闭。'))
      })
      client.connect(config)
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

  private finish(session: Session, error?: string) {
    if (session.phase === 'closed') return
    session.phase = 'closed'
    session.abort.abort()
    this.running.delete(session.id)
    for (const forward of session.forwarders.values()) this.stopForward(forward)
    session.forwarders.clear()
    session.stream?.close()
    try { session.terminal?.kill() } catch { /* Already exited. */ }
    for (const client of [...session.clients].reverse()) client.destroy()
    this.publish({ id: session.id, kind: 'status', status: error ? 'error' : 'closed', message: error })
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

  async completePath(id: string, parent: string, prefix: string, cwd?: string) {
    const session = this.running.get(id)
    if (!session || session.phase !== 'ready') return []
    const visible = (name: string) => !/[\u0000-\u001f\u007f]/.test(name) && (!name.startsWith('.') || prefix.startsWith('.'))
    try {
      if (session.host) {
        const remote = parent.startsWith('~/') ? parent.slice(2) : path.posix.resolve(cwd ?? '/', parent || '.')
        const requested = parent.startsWith('~/') || cwd || parent.startsWith('/') ? remote : parent || '.'
        const { entries } = await this.directory(id, requested)
        return entries.filter(({ name }) => visible(name) && name.startsWith(prefix)).slice(0, 30)
          .map(({ name, kind }) => ({ name, directory: kind === 'directory' }))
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
        results.push({ name: entry.name, directory: entry.isDirectory() })
        if (results.length >= 30 || session.abort.signal.aborted) break
      }
      return results
    } catch { return [] }
  }

  async readFile(id: string, remote: string): Promise<FileEdit> {
    const sftp = await this.sftp(id)
    const contents = await this.readText(sftp, remote)
    return { path: remote, text: new TextDecoder('utf-8', { fatal: true }).decode(contents), version: checksum(contents) }
  }

  async verifyRegularFile(id: string, remote: string, limit: number) {
    const sftp = await this.sftp(id)
    const info = await sftpCall<import('ssh2').Stats>(done => sftp.lstat(remote, done))
    if (!info.isFile() || !Number.isFinite(info.size) || info.size > limit) throw new Error('请选择符合预览大小限制的常规文件。')
  }

  async writeFile(id: string, file: FileEdit) {
    const sftp = await this.sftp(id)
    if (Buffer.byteLength(file.text) > maxText) throw new Error('文本编辑器仅支持 1 MB 以内的文件。')
    const previous = await this.readText(sftp, file.path)
    if (checksum(previous) !== file.version) throw new Error('远程文件自打开后已变化。请重新打开后再编辑。')
    const meta = await sftpCall<import('ssh2').Stats>(done => sftp.lstat(file.path, done))
    const temp = path.posix.join(path.posix.dirname(file.path), '.shell-workbench-' + randomUUID())
    try {
      await sftpVoid(done => sftp.writeFile(temp, Buffer.from(file.text), { flag: 'wx', mode: meta.mode & 0o777 }, done))
      await sftpVoid(done => sftp.ext_openssh_rename(temp, file.path, done))
    } finally {
      await sftpVoid(done => sftp.unlink(temp, done)).catch(() => {})
    }
  }

  private async readText(sftp: SFTPWrapper, remote: string) {
    const info = await sftpCall<import('ssh2').Stats>(done => sftp.lstat(remote, done))
    if (!info.isFile() || info.size > maxText) throw new Error('只能编辑 1 MB 以内的常规文本文件。')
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

  async chmod(id: string, remote: string, mode: number) {
    const sftp = await this.sftp(id)
    const entry = await sftpCall<import('ssh2').Stats>(done => sftp.lstat(remote, done))
    if (entry.isSymbolicLink()) throw new Error('请选择符号链接指向的真实文件或目录。')
    await sftpVoid(done => sftp.chmod(remote, mode, done))
  }

  async removeTree(id: string, remote: string) {
    const target = path.posix.normalize(remote).replace(/\/+$/, '')
    if (!target.startsWith('/') || target === '/') throw new Error('请选择可删除的远程文件夹。')
    const { channel, exited } = await remoteCommand(this.ssh(id).client, `exec rm -rf -- ${shArg(target)}`)
    channel.resume()
    if (await exited !== 0) throw new Error('远程删除未完成。请刷新目录检查剩余文件。')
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
      this.progress({ ...transfer })
    }
  }

  async rename(id: string, parent: string, oldName: string, newName: string) {
    const sftp = await this.sftp(id)
    await sftpVoid(done => sftp.rename(path.posix.join(parent, oldName), path.posix.join(parent, newName), done))
  }

  async removeFile(id: string, file: string, directory: boolean) {
    const sftp = await this.sftp(id)
    await sftpVoid(done => directory ? sftp.rmdir(file, done) : sftp.unlink(file, done))
  }

  async transfer(id: string, local: string, remote: string, uploading: boolean) {
    const sftp = await this.sftp(id)
    const transfer: Transfer = { id: randomUUID(), sessionId: id, direction: uploading ? 'upload' : 'download',
      name: path.basename(local), status: 'running', bytes: 0, total: 0 }
    this.progress({ ...transfer })
    let last = 0
    const step = (bytes: number, _chunk: number, total: number) => {
      Object.assign(transfer, { bytes, total })
      if (Date.now() - last > 100 || bytes === total) { last = Date.now(); this.progress({ ...transfer }) }
    }
    const temporary = local + '.shell-workbench-' + transfer.id
    try {
      if (uploading) {
        const staging = path.posix.join(path.posix.dirname(remote), '.shell-workbench-' + transfer.id)
        try {
          await sftpVoid(done => sftp.fastPut(local, staging, { step }, done))
          await sftpVoid(done => sftp.ext_openssh_rename(staging, remote, done))
        } finally {
          await sftpVoid(done => sftp.unlink(staging, done)).catch(() => {})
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
    session.monitoring ??= measureHost(client, session.abort.signal, session.sampling).finally(() => { session.monitoring = undefined })
    return session.monitoring
  }

  processes(id: string) {
    const { session, client } = this.ssh(id)
    return readProcesses(client, session.abort.signal)
  }

  processDetails(id: string, pid: number, started?: string) {
    const { session, client } = this.ssh(id)
    return readProcessDetails(client, session.abort.signal, pid, started)
  }

  sshAddress(id: string) { return this.ssh(id).session.host!.host }

  diagnostic(id: string, kind: Diagnostic) {
    const { session, client } = this.ssh(id)
    if (kind === 'trace') {
      session.trace ??= traceRoute(session.host!.host, session.abort.signal).finally(() => { session.trace = undefined })
      return session.trace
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

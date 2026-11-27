import { createHash, randomUUID } from 'node:crypto'
import { readFile, rename, rm, stat } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import path from 'node:path'
import { homedir } from 'node:os'
import { Client, type ClientChannel, type ConnectConfig, type FileEntryWithStats, type SFTPWrapper } from 'ssh2'
import { spawn, type IPty } from 'node-pty'
import type { Directory, FileEdit, Forward, Host, HostStats, Secret, SessionEvent, SessionRequest, Transfer } from '../shared/api'
import { checksum, Store } from './store'

const maxText = 1024 * 1024
type ActiveForward = { info: Forward; server: Server; sockets: Set<Socket> }
type Session = {
  id: string; phase: 'opening' | 'ready' | 'closed'; stream?: ClientChannel; terminal?: IPty
  clients: Client[]; forwarders: Map<string, ActiveForward>; sftp?: Promise<SFTPWrapper>
}
type TrustRequest = { host: Host; fingerprint: string }

export class Sessions {
  private readonly running = new Map<string, Session>()

  constructor(
    private readonly store: Store,
    private readonly loadSecret: (id: string) => Promise<Secret>,
    private readonly confirm: (request: TrustRequest) => Promise<boolean>,
    private readonly publish: (event: SessionEvent) => void,
    private readonly progress: (event: Transfer) => void,
  ) {}

  async create(request: SessionRequest) {
    if (this.running.has(request.id)) throw new Error('会话 ID 已被占用。')
    if (this.running.size >= 48) throw new Error('已达到会话数量上限。')
    const session: Session = { id: request.id, phase: 'opening', clients: [], forwarders: new Map() }
    this.running.set(session.id, session)
    try {
      if (request.hostId) await this.openSsh(session, this.store.host(request.hostId), request)
      else this.openLocal(session, request)
      this.requireOpen(session)
      session.phase = 'ready'
      this.publish({ id: session.id, kind: 'status', status: 'ready' })
    } catch (error) {
      if (session.phase !== 'closed') this.finish(session, error instanceof Error ? error.message : '会话启动失败。')
      throw error
    }
  }

  private openLocal(session: Session, { cols, rows }: SessionRequest) {
    const executable = process.platform === 'win32'
      ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
      : process.env.SHELL || '/bin/sh'
    const terminal = spawn(executable, process.platform === 'win32' ? ['-NoLogo'] : [], {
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
      client.shell({ term: 'xterm-256color', cols: request.cols, rows: request.rows }, (error, channel) => {
        if (error) reject(error)
        else resolve(channel)
      })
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
    const secret = { ...await this.loadSecret(host.id), ...override }
    const config: ConnectConfig = {
      host: host.host, port: host.port, username: host.username, sock, readyTimeout: 20000,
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
      if (!host.keyPath) throw new Error('请先为该连接选择 SSH 私钥文件。')
      if ((await stat(host.keyPath)).size > 1024 * 1024) throw new Error('私钥文件过大。')
      config.privateKey = await readFile(host.keyPath)
      config.passphrase = secret.passphrase
    }
    this.requireOpen(session)
    const endpoint = JSON.stringify([host.host.toLowerCase(), host.port])
    let verifyError: string | undefined
    config.hostVerifier = (key: Buffer, done: (trusted: boolean) => void) => {
      const fingerprint = 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, '')
      void (async () => {
        const known = this.store.fingerprint(endpoint)
        if (known && known !== fingerprint) {
          throw new Error('SSH 主机密钥与此前信任的指纹不同。请先核实服务器身份。')
        }
        if (!known) {
          if (!await this.confirm({ host, fingerprint })) throw new Error('你取消了主机指纹验证。')
          this.requireOpen(session)
          await this.store.saveFingerprint(endpoint, fingerprint)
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
        if (error) return reject(error)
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
    const entries = list.filter(file => file.filename !== '.' && file.filename !== '..')
      .map(file => ({
        name: file.filename, kind: file.attrs.isDirectory() ? 'directory' as const : file.attrs.isSymbolicLink() ? 'link' as const : 'file' as const,
        size: file.attrs.size, modified: file.attrs.mtime * 1000,
      }))
      .sort((a, b) => Number(b.kind === 'directory') - Number(a.kind === 'directory') || a.name.localeCompare(b.name, undefined, { numeric: true }))
    return { path: directory, entries }
  }

  async readFile(id: string, remote: string): Promise<FileEdit> {
    const sftp = await this.sftp(id)
    const contents = await this.readText(sftp, remote)
    return { path: remote, text: new TextDecoder('utf-8', { fatal: true }).decode(contents), version: checksum(contents) }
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
    const transfer: Transfer = { id: randomUUID(), name: path.basename(local), status: 'running', bytes: 0, total: 0 }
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
        await rename(temporary, local)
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

  async stats(id: string): Promise<HostStats> {
    const { client } = this.ssh(id)
    const command = 'LC_ALL=C; export LC_ALL; printf "UP "; uptime 2>/dev/null; printf "MEM "; free -m 2>/dev/null | sed -n "2p"; printf "DISK "; df -Ph / 2>/dev/null | sed -n "2p"; printf "CPU "; head -n 1 /proc/loadavg 2>/dev/null'
    const text = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => { stream?.close(); reject(new Error('远程指标请求超时。')) }, 10000)
      let stream: ClientChannel | undefined
      client.exec(command, (error, channel) => {
        if (error) { clearTimeout(timer); reject(error); return }
        stream = channel
        let result = ''
        channel.on('data', (chunk: Buffer) => {
          if (result.length < 65536) result += chunk.toString().slice(0, 65536 - result.length)
        })
        channel.once('close', () => { clearTimeout(timer); resolve(result) })
        channel.once('error', (error: Error) => { clearTimeout(timer); reject(error) })
      })
    })
    const entry = (key: string) => text.split('\n').find(line => line.startsWith(key + ' '))?.slice(key.length + 1).trim()
    const mem = entry('MEM')?.split(/\s+/)
    const disk = entry('DISK')?.split(/\s+/)
    return { uptime: entry('UP'), memory: mem?.[2] && mem?.[1] ? mem[2] + ' / ' + mem[1] + ' MiB' : undefined,
      disk: disk?.[4], load: entry('CPU')?.split(/\s+/).slice(0, 3).join(' ') }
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

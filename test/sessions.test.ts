import assert from 'node:assert/strict'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer as httpServer } from 'node:http'
import { connect as tcpConnect, createServer as tcpServer, type AddressInfo, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Server, utils } from 'ssh2'
import { Store } from '../src/main/store'
import { Sessions } from '../src/main/sessions'
import type { SessionEvent } from '../src/shared/api'

const fakeSecret = 'workbench-fixture-password'
const fileMode = 0o100644
const diskSample = '/dev/root 100 75 25 75% /\n/dev/test 1000 1 999 1% /mnt/test disk\n'
const hostSample = [
  '---uptime---\n16:51:28 up 3 days, 4:45, load average: 0.82, 0.50, 0.57', '---clock---\n276300.25',
  '---mem---\nMemTotal: 1000 kB\nMemAvailable: 750 kB\nSwapTotal: 100 kB\nSwapFree: 50 kB',
  '---load---\n0.20 0.30 0.40',
  '---cpu---\ncpu 10 0 10 80 0 0 0 0', '---cpuend---\ncpu 15 0 15 90 0 0 0 0', '---cores---\n2',
  '---ticks---\n42\t700\t10\n43\t500\t50', '---process---\n42\t700\t12\troot\t2048\tsample proc\n43\t501\t1\tuser\t\tnew process',
  '---netstart---\neth0: 100 0 0 0 0 0 0 0 100 0 0 0 0 0 0 0',
  '---netend---\neth0: 204 0 0 0 0 0 0 0 308 0 0 0 0 0 0 0', '---start---\n100.00', '---end---\n101.00',
].join('\n') + '\n'

function fixture(key: string | Buffer, mountGate = Promise.resolve()) {
  const server = new Server({ hostKeys: [key] }, client => {
    client.on('error', () => {})
    client.on('authentication', ctx => {
      if (ctx.method === 'password' && ctx.username === 'test-user' && ctx.password === fakeSecret) ctx.accept()
      else ctx.reject(['password'])
    })
    client.on('ready', () => {
      client.on('session', accept => {
        const session = accept()
        session.on('pty', accept => { accept?.() })
        session.on('shell', accept => {
          const channel = accept()
          channel.on('data', (chunk: Buffer) => channel.write(chunk))
        })
        session.on('exec', (accept, reject, request) => {
          if (request.command.startsWith('exec bash')) {
            const channel = accept()
            channel.on('data', (chunk: Buffer) => channel.write(chunk))
            return
          }
          if (request.command.includes('df -Pk')) {
            const channel = accept()
            void mountGate.then(() => channel.end(diskSample))
            return
          }
          const sections = request.command.includes('---listen---')
            ? '---interfaces---\nlo UP 127.0.0.1/8\n---traffic---\nlo: 0\n---listen---\ntcp LISTEN 0 128 127.0.0.1:22 0.0.0.0:* users:(("sshd",pid=1,fd=3))\n'
            : request.command.includes('---ipv4---')
              ? '---ipv4---\nlocal 127.0.0.0/8 dev lo\n---ipv6---\nlocal ::1 dev lo\n'
            : request.command.includes('---cpu---')
              ? hostSample + (request.command.includes('---args---') ? '---args---\n 42 /bin/sample --flag\n---exes---\n42\t/bin/sample\n' : '')
              : undefined
          if (!sections) { reject(); return }
          const channel = accept()
          channel.end(sections)
        })
        session.on('sftp', accept => {
          const sftp = accept()
          const status = utils.sftp.STATUS_CODE
          let listed = false
          sftp.on('REALPATH', id => sftp.name(id, [{ filename: '/fixture', longname: '/fixture', attrs: { mode: 0o040755, uid: 0, gid: 0, size: 0, atime: 1, mtime: 1 } }]))
          sftp.on('OPENDIR', id => sftp.handle(id, Buffer.from('dir')))
          sftp.on('READDIR', id => {
            if (listed) { sftp.status(id, status.EOF); return }
            listed = true
            sftp.name(id, [{ filename: 'hello.txt', longname: '-rw-r--r-- 1 fixture staff 12 Jan 01 2026 hello.txt', attrs: { mode: fileMode, uid: 0, gid: 0, size: 12, mtime: 1, atime: 1 } }])
          })
          sftp.on('CLOSE', id => sftp.status(id, status.OK))
        })
      })
    })
  })
  return server
}

test('opens SSH, lists SFTP files and samples live health while file system stats are pending', { timeout: 25000 }, async t => {
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' })
  let finishDiskRead!: () => void
  const diskRead = new Promise<void>(resolve => { finishDiskRead = resolve })
  const server = fixture(key, diskRead)
  t.after(() => server.close())
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const root = await mkdtemp(path.join(tmpdir(), 'workbench-ssh-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = new Store(path.join(root, 'data.json'))
  const host = await store.saveHost({ name: 'Loopback fixture', host: '127.0.0.1', port: address.port, username: 'test-user', auth: 'password', group: '' })
  let trusted = 0
  let receive: ((data: string) => void) | undefined
  const events: SessionEvent[] = []
  const service = new Sessions(store, async () => ({}), async ({ fingerprint }) => {
    assert.match(fingerprint, /^SHA256:/)
    trusted++
    return true
  }, event => {
    events.push(event)
    if (event.kind === 'output') receive?.(typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString())
  }, () => {})
  t.after(() => service.closeAll())
  const id = randomUUID()
  await service.create({ id, hostId: host.id, secret: { password: fakeSecret }, cols: 80, rows: 24 })
  const reply = new Promise<string>(resolve => { receive = resolve })
  service.write(id, 'workbench-echo')
  assert.equal(await reply, 'workbench-echo')
  assert.deepEqual(await service.directory(id, '.'), {
    path: '/fixture', entries: [{ name: 'hello.txt', size: 12, kind: 'file', modified: 1000, mode: fileMode, user: 'fixture', group: 'staff' }],
  })
  assert.equal(trusted, 1)
  const stats = await service.stats(id)
  assert.equal(stats.uptime, '3 天')
  assert.equal(stats.load, '0.20, 0.30, 0.40')
  assert.equal(stats.cpu, 50)
  assert.equal(stats.memoryPercent, 25)
  assert.equal(stats.swapPercent, 50)
  assert.equal(stats.disk, undefined)
  assert.equal(stats.processes[0].cpu, 20)
  assert.ok(stats.responseMs !== undefined)
  assert.deepEqual(stats.interfaces, [{ name: 'eth0', receive: 104, transmit: 208, receivedBytes: 204, sentBytes: 308 }])
  assert.equal((await service.stats(id)).memoryPercent, 25)
  finishDiskRead()
  let disk = await service.stats(id)
  for (let retry = 0; retry < 20 && !disk.mounts.length; retry++) {
    await delay(25)
    disk = await service.stats(id)
  }
  assert.equal(disk.disk, '75%')
  assert.equal(disk.mounts[1].path, '/mnt/test disk')
  const processes = await service.processes(id)
  assert.equal(processes[0].command, '/bin/sample --flag')
  assert.equal(processes[0].executable, '/bin/sample')
  assert.equal(processes[1].cpu, undefined)
  assert.equal(processes[1].memoryKiB, undefined)
  const report = await service.diagnostic(id, 'network')
  assert.deepEqual(report[2].rows?.[0].slice(0, 3), ['tcp', '127.0.0.1', '22'])
  const routes = await service.diagnostic(id, 'routes')
  assert.equal(routes[0].text, 'local 127.0.0.0/8 dev lo')
  assert.ok(events.some(e => e.kind === 'status' && e.status === 'ready'))
  service.close(id)
})

test('opens an SSH session through HTTP CONNECT and SOCKS5 relays', { timeout: 25000 }, async t => {
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' })
  const server = fixture(key)
  t.after(() => server.close())
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  const relay = (client: Socket, onReady: () => void) => {
    const target = tcpConnect(port, '127.0.0.1')
    target.on('error', () => client.destroy())
    client.on('error', () => target.destroy())
    client.once('close', () => target.destroy())
    target.once('connect', () => { onReady(); client.pipe(target).pipe(client) })
  }
  const http = httpServer()
  http.on('connect', (req, stream) => {
    assert.equal(req.url, `127.0.0.1:${port}`)
    assert.equal(req.headers['proxy-authorization'], 'Basic dGVzdDpwcm94eQ==')
    relay(stream as Socket, () => stream.write('HTTP/1.1 200 Connection Established\r\n\r\n'))
  })
  const socks = tcpServer(client => {
    t.after(() => client.destroy())
    client.once('data', greeting => {
      assert.deepEqual([...greeting], [5, 1, 0])
      client.write(Buffer.from([5, 0]))
      client.once('data', packet => {
        assert.deepEqual([...packet.subarray(0, 8)], [5, 1, 0, 1, 127, 0, 0, 1])
        assert.equal(packet.readUInt16BE(8), port)
        relay(client, () => client.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0])))
      })
    })
  })
  t.after(() => { http.close(); socks.close() })
  await Promise.all([http, socks].map(relay => new Promise<void>(resolve => relay.listen(0, '127.0.0.1', resolve))))
  const root = await mkdtemp(path.join(tmpdir(), 'workbench-proxy-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = new Store(path.join(root, 'data.json'))
  const sessions = new Sessions(store, async () => ({}), async () => true, () => {}, () => {}, async () => 'proxy')
  t.after(() => sessions.closeAll())
  for (const [kind, server] of [['http', http], ['socks5', socks]] as const) {
    const proxyId = randomUUID()
    await store.saveProxy({ id: proxyId, kind, name: kind, host: '127.0.0.1', port: (server.address() as AddressInfo).port,
      username: kind === 'http' ? 'test' : undefined })
    const host = await store.saveHost({ name: kind, host: '127.0.0.1', port, username: 'test-user', auth: 'password', group: '', proxyId, shell: 'bash' })
    const id = randomUUID()
    await sessions.create({ id, hostId: host.id, secret: { password: fakeSecret }, cols: 80, rows: 24 })
    assert.equal((await sessions.directory(id, '.')).path, '/fixture')
    sessions.close(id)
  }
})

test('runs a local shell through a PTY', { timeout: 15000 }, async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'workbench-pty-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = new Store(path.join(root, 'data.json'))
  let text = ''
  let ready!: () => void
  const result = new Promise<void>(resolve => { ready = resolve })
  const service = new Sessions(store, async () => ({}), async () => false, event => {
    if (event.kind === 'output') {
      text += typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString()
      if (text.includes('WORKBENCH-PTY-OK')) ready()

    }
  }, () => {})
  t.after(() => service.closeAll())
  const id = randomUUID()
  await service.create({ id, cols: 100, rows: 25 })
  service.write(id, (process.platform === 'win32'
    ? "Write-Output ('WORKBENCH' + '-PTY-OK')"
    : "printf 'WORKBENCH%s\\n' '-PTY-OK'") + '\r')
  await result
  assert.match(text, /WORKBENCH-PTY-OK/)
  service.close(id)
})

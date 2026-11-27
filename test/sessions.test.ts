import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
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
  '---ticks---\n42\t700\t10\n43\t500\t50\n44\t490\t6', '---process---\n42\t700\t12\troot\t2048\tsample proc\n43\t501\t1\tuser\t\tnew process\n44\t490\t6\troot\t4096\tmemory proc',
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
          if (request.command.includes('start_time()')) {
            accept().end(['700', '/bin/sample', '/fixture', 'readable', 'PATH=/bin', 'DEMO=a=b', '', '700'].join('\0'))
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
          sftp.on('OPENDIR', id => { listed = false; sftp.handle(id, Buffer.from('dir')) })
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
  assert.deepEqual(await service.completePath(id, './', 'hel', '/fixture'), [{ name: 'hello.txt', directory: false }])
  assert.deepEqual(await service.completePath(id, '', 'absent'), [])
  assert.equal(trusted, 1)
  const stats = await service.stats(id)
  assert.equal(stats.uptime, '3 天')
  assert.equal(stats.load, '0.20, 0.30, 0.40')
  assert.equal(stats.cpu, 50)
  assert.equal(stats.memoryPercent, 25)
  assert.equal(stats.swapPercent, 50)
  assert.equal(stats.disk, undefined)
  assert.equal(stats.processes[0].cpu, 20)
  assert.equal(stats.memoryProcesses[0].pid, 44)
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
  assert.deepEqual(await service.processDetails(id, 42, processes[0].started), {
    executable: '/bin/sample', cwd: '/fixture', environment: [{ name: 'PATH', value: '/bin' }, { name: 'DEMO', value: 'a=b' }], truncated: false,
  })
  await assert.rejects(service.processDetails(id, 42, '699'), /PID/)
  const report = await service.diagnostic(id, 'network')
  assert.deepEqual(report[2].rows?.[0].slice(0, 3), ['tcp', '127.0.0.1', '22'])
  const routes = await service.diagnostic(id, 'routes')
  assert.equal(routes[0].text, 'local 127.0.0.0/8 dev lo')
  assert.ok(events.some(e => e.kind === 'status' && e.status === 'ready'))
  service.close(id)
  assert.deepEqual(await service.completePath(id, '', 'hel'), [])
})

test('verifies a changed SSH host key before replacing the saved fingerprint', { timeout: 25000 }, async t => {
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' })
  const parsed = utils.parseKey(key)
  if (parsed instanceof Error || Array.isArray(parsed)) throw new Error('Invalid fixture key')
  const observed = 'SHA256:' + createHash('sha256').update(parsed.getPublicSSH()).digest('base64').replace(/=+$/, '')
  const server = fixture(key)
  t.after(() => server.close())
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  const root = await mkdtemp(path.join(tmpdir(), 'workbench-ssh-rotation-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = path.join(root, 'data.json')
  const store = new Store(file)
  const host = await store.saveHost({ name: 'Rotated key fixture', host: '127.0.0.1', port, username: 'test-user', auth: 'password', group: '' })
  const endpoint = JSON.stringify([host.host, port])
  const previous = 'SHA256:' + 'a'.repeat(43)
  await store.saveFingerprint(endpoint, previous)
  let approve = false
  let prompts = 0
  const service = new Sessions(store, async () => ({}), async request => {
    assert.deepEqual(request.previous, [previous])
    assert.equal(request.fingerprint, observed)
    assert.equal(request.algorithm, 'ssh-rsa')
    prompts++
    return approve
  }, () => {}, () => {})
  t.after(() => service.closeAll())
  const request = () => ({ id: randomUUID(), hostId: host.id, secret: { password: fakeSecret }, cols: 80, rows: 24 })
  await assert.rejects(service.create(request()), /指纹已变化/)
  assert.equal(store.fingerprint(endpoint), previous)
  approve = true
  for (let attempt = 0; attempt < 2; attempt++) {
    const next = request()
    await service.create(next)
    service.close(next.id)
  }
  assert.equal(prompts, 2)
  const loaded = new Store(file)
  await loaded.load()
  assert.equal(loaded.fingerprint(endpoint), observed)
  assert.equal(loaded.hostPublicKey(endpoint), `ssh-rsa ${parsed.getPublicSSH().toString('base64')}`)

  const cloud = { host, secret: { password: fakeSecret }, accountId: 'fixture-vault', fingerprints: [previous] }
  for (let attempt = 0; attempt < 2; attempt++) {
    const next = request()
    await service.create(next, cloud)
    service.close(next.id)
  }
  assert.equal(prompts, 3)
  assert.deepEqual(cloud.fingerprints, [previous])
  approve = false
  await assert.rejects(service.create(request(), { ...cloud, accountId: 'other-fixture-vault' }), /指纹已变化/)
  assert.equal(prompts, 4)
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
  await mkdir(path.join(root, 'Completion Folder'))
  assert.deepEqual(await service.completePath(id, '', 'Comp', root), [{ name: 'Completion Folder', directory: true }])
  service.write(id, (process.platform === 'win32'
    ? "Write-Output ('WORKBENCH' + '-PTY-OK')"
    : "printf 'WORKBENCH%s\\n' '-PTY-OK'") + '\r')
  await result
  assert.match(text, /WORKBENCH-PTY-OK/)
  service.close(id)
})

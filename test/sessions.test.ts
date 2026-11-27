import assert from 'node:assert/strict'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { Server, utils } from 'ssh2'
import { Store } from '../src/main/store'
import { Sessions } from '../src/main/sessions'
import type { SessionEvent } from '../src/shared/api'

const fakeSecret = 'workbench-fixture-password'
const fileMode = 0o100644

function fixture(key: string | Buffer) {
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
        session.on('sftp', accept => {
          const sftp = accept()
          const status = utils.sftp.STATUS_CODE
          let listed = false
          sftp.on('REALPATH', id => sftp.name(id, [{ filename: '/fixture', longname: '/fixture', attrs: { mode: 0o040755, uid: 0, gid: 0, size: 0, atime: 1, mtime: 1 } }]))
          sftp.on('OPENDIR', id => sftp.handle(id, Buffer.from('dir')))
          sftp.on('READDIR', id => {
            if (listed) { sftp.status(id, status.EOF); return }
            listed = true
            sftp.name(id, [{ filename: 'hello.txt', longname: 'hello.txt', attrs: { mode: fileMode, uid: 0, gid: 0, size: 12, mtime: 1, atime: 1 } }])
          })
          sftp.on('CLOSE', id => sftp.status(id, status.OK))
        })
      })
    })
  })
  return server
}

test('opens an SSH PTY, forwards terminal bytes and lists SFTP files on loopback', { timeout: 25000 }, async t => {
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' })
  const server = fixture(key)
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
    path: '/fixture', entries: [{ name: 'hello.txt', size: 12, kind: 'file', modified: 1000 }],
  })
  assert.equal(trusted, 1)
  assert.ok(events.some(e => e.kind === 'status' && e.status === 'ready'))
  service.close(id)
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

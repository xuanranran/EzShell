import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { detectFinalShell, readFinalShell, Store } from '../src/main/store'

test('imports local FinalShell SSH records without storing their credentials', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'workbench-import-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(path.join(root, 'conn', 'QA'), { recursive: true })
  await writeFile(path.join(root, 'conn', 'QA', 'one.json'), JSON.stringify({
    name: 'QA host', host: 'localhost', user_name: 'synthetic-user', port: 2222,
    conection_type: 1, password: 'sensitive-field-must-not-survive', secret_key_id: '',
  }))
  await writeFile(path.join(root, 'conn', 'wrong.json'), '{broken json')
  const sources = await detectFinalShell([root, path.join(root, 'missing'), root])
  assert.equal(sources.length, 1)
  assert.equal(sources[0].hosts, 1)
  assert.equal(sources[0].invalid, 1)
  const { backup, invalid } = await readFinalShell(root)
  assert.equal(invalid, 1)
  assert.equal(backup.hosts.length, 1)
  assert.equal(backup.hosts[0].group, 'QA')
  assert.equal(backup.hosts[0].port, 2222)
  assert.ok(!JSON.stringify(backup).includes('sensitive-field-must-not-survive'))
  const store = new Store(path.join(root, 'data.json'))
  assert.deepEqual(await store.merge(backup, true), { added: 1, skipped: 0, commandsAdded: 0 })
  assert.deepEqual(await store.merge(backup, true), { added: 0, skipped: 1, commandsAdded: 0 })
  const loaded = new Store(path.join(root, 'data.json'))
  await loaded.load()
  assert.equal(loaded.workspace.hosts.length, 1)
  assert.equal(loaded.workspace.hosts[0].group, '')
})

test('writes concurrent updates in order and remaps imported jump hosts', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'workbench-store-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const first = new Store(path.join(root, 'data.json'))
  const jump = await first.saveHost({ name: 'Bastion', host: 'localhost', port: 20022, username: 'root', auth: 'agent', group: '' }, 'encrypted-placeholder')
  await Promise.all([
    first.saveHost({ name: 'Target', host: 'localhost', port: 22, username: 'root', auth: 'agent', group: '', jumpId: jump.id }),
    first.saveCommand({ name: 'Home', command: 'pwd' }),
    first.record('pwd'),
  ])
  const second = new Store(path.join(root, 'second.json'))
  await second.merge({ format: 'shell-workbench', version: 1, ...first.workspace })
  const hosts = second.workspace.hosts
  assert.notEqual(hosts[0].id, jump.id)
  assert.equal(hosts[1].jumpId, hosts[0].id)
  assert.equal(second.secret(hosts[0].id), undefined)
  assert.deepEqual(second.workspace.history, ['pwd'])
  await first.removeHost(jump.id)
  assert.equal(first.workspace.hosts[0].jumpId, undefined)
  assert.equal(first.secret(jump.id), undefined)
})

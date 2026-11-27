import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { detectFinalShell, readFinalShell, Store } from '../src/main/store'
import { downloadName, localDirectory, publishDownload } from '../src/main/desktop-files'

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
  assert.equal(loaded.missingFinalShellCredentials(backup.hosts), 1)
  await loaded.rememberHostSecret(loaded.workspace.hosts[0], undefined, 'encrypted-placeholder')
  assert.equal(loaded.missingFinalShellCredentials(backup.hosts), 0)
})

test('copies device folders and restores deleted encrypted credentials', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'workbench-library-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const disk = path.join(root, 'data.json')
  const store = new Store(disk)
  await store.changeLibrary({ action: 'folder', parent: '', name: '设备' })
  await store.changeLibrary({ action: 'folder', parent: '设备', name: '过渡' })
  const host = await store.saveHost({ name: 'Fixture', host: 'localhost', port: 2222, username: 'fixture', auth: 'password', group: '设备 / 过渡' }, 'sealed-by-os')
  await store.changeLibrary({ action: 'rename', item: { kind: 'folder', group: '设备 / 过渡' }, name: '服务器' })
  assert.equal(store.host(host.id).group, '设备 / 服务器')
  await store.changeLibrary({ action: 'paste', item: { kind: 'folder', group: '设备 / 服务器' }, parent: '', move: false })
  const copy = store.workspace.hosts.find(item => item.group === '服务器')!
  assert.notEqual(copy.id, host.id)
  assert.equal(store.secret(copy.id), 'sealed-by-os')
  assert.ok(!JSON.stringify(store.exportConnections({ kind: 'folder', group: '设备' })).includes('sealed-by-os'))
  await assert.rejects(store.changeLibrary({ action: 'paste', item: { kind: 'folder', group: '设备' }, parent: '设备 / 服务器', move: true }), /之外/)
  await store.changeLibrary({ action: 'delete', item: { kind: 'folder', group: '设备' } })
  assert.equal(store.secret(host.id), undefined)
  const restarted = new Store(disk)
  await restarted.load()
  assert.equal(restarted.library.trash[0].count, 1)
  await restarted.changeLibrary({ action: 'restore', id: restarted.library.trash[0].id })
  assert.equal(restarted.secret(host.id), 'sealed-by-os')
  assert.deepEqual(new Set(restarted.library.groups), new Set(['设备', '设备 / 服务器', '服务器']))
})

test('publishes concurrent downloads without overwriting an existing local file', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'workbench-download-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const existing = path.join(root, 'report.txt')
  const first = path.join(root, 'stage-a')
  const second = path.join(root, 'stage-b')
  await Promise.all([writeFile(existing, 'previous'), writeFile(first, 'first'), writeFile(second, 'second')])
  const paths = await Promise.all([publishDownload(first, existing), publishDownload(second, existing)])
  assert.equal(await readFile(existing, 'utf8'), 'previous')
  assert.deepEqual(new Set(paths.map(file => path.basename(file))), new Set(['report (1).txt', 'report (2).txt']))
  assert.deepEqual(await Promise.all(paths.map(file => readFile(file, 'utf8'))), ['first', 'second'])
  assert.ok((await localDirectory(root)).entries.some(entry => entry.name === path.basename(paths[0])))
  assert.equal(downloadName('/tmp/CON.txt'), '_CON.txt')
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

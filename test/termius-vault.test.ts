import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import test from 'node:test'
import { utils } from 'ssh2'
import type { TermiusConnection, WireObject } from '../src/main/termius-api'
import { resumeTermius, termiusResumeSchema } from '../src/main/termius-api'
import { legacyTermius } from '../src/main/termius-crypto'
import { readPersonalKeyRecord } from '../src/main/termius-key-record'
import { TermiusVault } from '../src/main/termius-vault'

test('reads an existing wrapped Termius keyset without confusing it with an empty Vault', () => {
  const key = { public_key: 'AQID+g==', encrypted_private_key: 'CwwN/g==', encrypted_personal_key: 'FRYX' }
  const wrapped = { data: { objects: [{ ...key, public_key: 'AQID-g\n', encrypted_private_key: ' CwwN_g== ' }] } }
  assert.deepEqual(readPersonalKeyRecord(wrapped), { status: 'ready', key })
  assert.deepEqual(readPersonalKeyRecord({ objects: [] }), { status: 'missing' })
  assert.deepEqual(readPersonalKeyRecord({ id: 12, public_key: key.public_key }), { status: 'unrecognized' })
  assert.deepEqual(readPersonalKeyRecord({ id: null, public_key: null, unknown: { object: {} } }), { status: 'unrecognized' })
  assert.deepEqual(readPersonalKeyRecord({ objects: [key, key] }), { status: 'unrecognized' })
})

test('legacy Termius encryption authenticates its ciphertext', () => {
  const crypto = legacyTermius('fixture-only', randomBytes(8), randomBytes(8))
  const ciphertext = crypto.encrypt('中文 fixture')
  assert.equal(crypto.decrypt(ciphertext), '中文 fixture')
  const corrupt = Buffer.from(ciphertext, 'base64')
  corrupt[34] ^= 1
  assert.throws(() => crypto.decrypt(corrupt.toString('base64')), /校验失败/)
})

test('resumes Termius from token and Vault key material without a login password', async t => {
  const codec = legacyTermius('fixture-session-password', randomBytes(8), randomBytes(8))
  const packed = JSON.stringify({ version: 1, schema: 'v3', email: 'fixture@example.test', accountId: 'local-fixture',
    websocket: false, token: 'synthetic-device-token', legacy: codec.material })
  assert.ok(!packed.includes('fixture-session-password'))
  const session = resumeTermius(termiusResumeSchema.parse(JSON.parse(packed)))
  assert.equal(session.decrypt(codec.encrypt('existing-record')), 'existing-record')
  const vault = new TermiusVault(async () => randomUUID(), () => {}, async () => { throw new Error('Unexpected login') })
  t.after(() => vault.dispose())
  let forgotten = 0
  const fake: TermiusConnection = { ...session, pull: async () => ({
    host_set: [{ id: 1, address: codec.encrypt('localhost'), ssh_config: 2 }],
    sshconfig_set: [{ id: 2, port: 2222 }],
  }) }
  await vault.restore(async () => fake, async () => { forgotten++ })
  assert.equal(vault.view().email, 'fixture@example.test')
  assert.equal(vault.view().hosts[0].host, 'localhost')
  assert.ok(!JSON.stringify(vault.view()).includes('synthetic-device-token'))
  await vault.logout()
  assert.equal(forgotten, 1)
  assert.equal(vault.view().email, undefined)
})

test('isolates a personal Termius Vault, encrypts writes and detects concurrent deletes', async t => {
  const sealed = legacyTermius('synthetic', randomBytes(8), randomBytes(8))
  const syncSets = new Map<string, WireObject[]>()
  const stamp = '2026-11-27T16:00:00'
  const outbound: WireObject[] = []
  let nextId = 90
  let closed = false
  const cloud: TermiusConnection = {
    accountId: 'test-vault', email: 'fixture@example.test', schema: 'v5',
    encrypt: sealed.encrypt, decrypt: sealed.decrypt,
    pull: async () => ({ now: stamp, ...Object.fromEntries(syncSets) }),
    push: async draft => {
      outbound.push(draft)
      const created = new Map<string, WireObject>()
      for (const [set, records] of Object.entries(draft)) {
        if (Array.isArray(records)) for (const record of records) {
          const row: WireObject = { ...record, id: nextId++ }
          created.set(set + '/' + row.local_id, row)
        }
      }
      const ack: WireObject = { now: stamp }
      for (const [ref, record] of created) {
        const [set] = ref.split('/')
        const remapped = Object.fromEntries(Object.entries(record).map(([key, value]) => {
          const target = typeof value === 'string' ? created.get(value) : undefined
          return [key, target ? { id: target.id } : value]
        }))
        syncSets.set(set, [...syncSets.get(set) ?? [], remapped])
        const list = ack[set] as WireObject[] | undefined
        ack[set] = [...list ?? [], remapped]
      }
      for (const [set, ids] of Object.entries(draft.delete_sets as Record<string, number[]>)) {
        syncSets.set(set, (syncSets.get(set) ?? []).filter(row => !ids.includes(row.id as number)))
      }
      return ack
    },
    close: () => { closed = true },
  }
  syncSets.set('host_set', [{ id: 1, is_shared: true, encrypted_with: 42, content: 'not-this-vault' }])
  const vault = new TermiusVault(async () => randomUUID(), () => {}, async () => cloud)
  t.after(() => vault.dispose())
  await vault.login({ email: 'fixture@example.test', password: 'fixture-only' })
  assert.deepEqual(vault.view().hosts, [])
  const result = await vault.saveHost({ name: 'Synthetic origin', host: 'localhost', port: 2022,
    username: 'fixture', group: 'Test group', password: 'synthetic-password' })
  assert.equal(result.hosts[0].group, 'Test group')
  assert.equal(result.hosts[0].port, 2022)
  assert.equal(JSON.stringify(result).includes('synthetic-password'), false)
  assert.equal(JSON.stringify(outbound).includes('synthetic-password'), false)
  const original = result.hosts[0]
  const remote = syncSets.get('host_set')!.find(row => String(row.id) === original.id)!
  remote.content = sealed.encrypt(JSON.stringify({ version: 1, label: 'Changed outside Workbench', address: 'localhost' }))
  await assert.rejects(vault.remove('host', original.id, original.revision), /已被别处修改/)
  const edited = vault.view().hosts[0]
  assert.equal(edited.name, 'Changed outside Workbench')
  const after = await vault.remove('host', edited.id, edited.revision)
  assert.deepEqual(after.hosts, [])
  assert.deepEqual(syncSets.get('host_set')?.map(row => row.id), [1])
  const key = utils.generateKeyPairSync('ed25519')
  const withKey = await vault.saveKey({ name: 'Fixture key', privateKey: key.private, publicKey: key.public })
  assert.equal(withKey.keys[0].name, 'Fixture key')
  assert.equal(vault.localKey(withKey.keys[0].id).privateKey, key.private)
  assert.equal(JSON.stringify(withKey).includes('PRIVATE KEY'), false)
  const withFingerprint = await vault.saveFingerprint('[localhost]:2022', key.public)
  assert.deepEqual(vault.fingerprintsFor('LOCALHOST', 2022), [withFingerprint.fingerprints[0].fingerprint])
  assert.deepEqual(vault.fingerprintsFor('localhost', 22), [])
  await vault.logout()
  assert.equal(closed, true)
  assert.equal(vault.view().email, undefined)
})

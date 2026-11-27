import assert from 'node:assert/strict'
import test from 'node:test'
import { decodeEnvelope, encodeEnvelope, finalShellDigest, pullFinalShell } from '../src/main/finalshell-cloud'

// Synthetic responses produced by the FinalShell 4.6.5 codecs for this test.
const originalTransport = Buffer.concat([
  Buffer.from('1432402E37511E35', 'hex'), Buffer.alloc(1102 - 8),
  Buffer.from('4FE6C0CAB44262CC9A9E14665CD2359DC1C2BEB2C187C611DBBFABA3AD401F55', 'hex'),
])
const archive = 'BVAacgVO8pRH7+nVhMziJ4m/J6uKoQc4RBnFX5DKNQtqRcAm1pRABwM1jmOexYea5BZE1qc65rD30CSfq+tbod4VPuJ9C1SYZZqa61SHcyumZ59utaVOepAalsM0gf92OdmeAWX4ufoFnNJDDXP9eFfy2Ngkwic3IVY4Su7TiShARzAb0otSZ/xRW5uKqQI9bCGyUmPzEV8SJ7nHSUZd69AYpsOg7OXLkeDqPHiYzL+3m5dd5DRdDJBbpBMQmZhnY1Qgvr0VqS2UqW3n8DwiDEpSdN3chWwl4MM8mnAnudunEDcOV9A/ZEJNpH2zqgApEISg/oRoV7l7tczkXnYe6Ix8+rTyBkoqjGRjjy223511m0NjAaM1Go3wPtATmpYB7XJT1BwT3yKR6iHFNtPFJ/7W6jT6LJ51vS5hrGa9OzXCAN4a5VVKNjCxmSCkY3HyuUrB6RdmElJS202PqnQqJosyg39CpwDE0ejLkEqFeY8='
const account = { email: ' Demo@example.test ', password: 'fixture-account', syncPassword: 'fixture-sync' }
const older = 'fs_sync_device_407e07ea_20260111110000000.zip'
const latest = 'fs_sync_device_407e07ea_20260112110000000.zip'
const response = (value: Record<string, unknown>) => new Response(new Uint8Array(encodeEnvelope(value)))

test('decodes the FinalShell transport and login digest fixture', () => {
  assert.deepEqual(decodeEnvelope(originalTransport), { code: 1, msg: 'fixture' })
  assert.equal(finalShellDigest(account.password), '066add4e4843fb7255cdc27bb2ccc057')
})

test('signs in, pulls the latest encrypted snapshot and extracts supported data', async () => {
  const seen: unknown[] = []
  const fetcher: typeof fetch = async (url, config) => {
    assert.equal(url, 'https://www.hostbuf.com/fs.service')
    assert.equal(config?.redirect, 'error')
    const request = decodeEnvelope(Buffer.from(config?.body as Uint8Array))
    assert.equal(request.ver_num, 295)
    assert.equal(request.username, 'demo@example.test')
    assert.equal(request.password, finalShellDigest(account.password))
    assert.ok(!JSON.stringify(request).includes(account.syncPassword))
    seen.push(request.command)
    if (request.command === 'login') { assert.equal(request.mac_id, 'test-device'); return response({ code: 1 }) }
    if (request.command === 'get_sync_file_list') return response({ code: 1, files: [older, latest] })
    assert.equal(request.command, 'download_sync_file')
    assert.equal(request.file_name, latest)
    return response({ code: 1, file_data: archive })
  }
  const result = await pullFinalShell(account, 'test-device', fetcher)
  assert.deepEqual(seen, ['login', 'get_sync_file_list', 'download_sync_file'])
  assert.equal(result.snapshots, 1)
  assert.equal(result.backup.hosts[0].group, 'Cloud group')
  assert.equal(result.backup.hosts[0].host, 'example.test')
  assert.deepEqual(result.backup.commands, [{ name: 'Directory', command: 'pwd' }])
  assert.deepEqual(result.backup.history, ['ls'])
})

test('stops when the vendor rejects login or the sync password does not match', async () => {
  let requests = 0
  await assert.rejects(pullFinalShell(account, 'test-device', async () => {
    requests++
    return response({ code: 403 })
  }), /登录未成功/)
  assert.equal(requests, 1)
  await assert.rejects(pullFinalShell({ ...account, syncPassword: 'wrong-fixture' }, 'test-device', async () => {
    requests++
    return response({ code: 1, files: [latest] })
  }), /同步密码与云备份不匹配/)
  assert.equal(requests, 3)
})

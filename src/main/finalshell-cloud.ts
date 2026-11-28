import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto'
import { fromBufferPromise } from 'yauzl'
import { quickSchema, type FinalShellCredentials } from '../shared/api'
import { finalShellProfile, type Backup } from './store'

const endpoint = 'https://www.hostbuf.com/fs.service'
const version = 295
const prefixLength = 1102
const maxJson = 16 * 1024 * 1024
const maxWire = 24 * 1024 * 1024
const success = 1
type Data = Record<string, unknown>
type Command = 'login' | 'get_sync_file_list' | 'download_sync_file'

function object(input: unknown): Data | undefined {
  return input && typeof input === 'object' && !Array.isArray(input) ? input as Data : undefined
}

function items(input: unknown): unknown[] {
  return Array.isArray(input) ? input : []
}

export function finalShellDigest(password: string) {
  return createHash('md5').update(password + 'cwX5*ZKc$xCpz6dS').digest('hex')
}

function transportKey(prefix: Buffer) {
  // Repeating the key makes 3DES equivalent to the client's single DES.
  const key = prefix.subarray(0, 8)
  return Buffer.concat([key, key, key])
}

export function encodeEnvelope(input: Data) {
  const prefix = randomBytes(prefixLength)
  for (let i = 0; i < prefix.length; i++) prefix[i] = 5 + prefix[i] % 108
  const cipher = createCipheriv('des-ede3', transportKey(prefix), null)
  return Buffer.concat([prefix, cipher.update(JSON.stringify(input), 'utf8'), cipher.final()])
}

export function decodeEnvelope(input: Buffer): Data {
  if (input.length <= prefixLength || (input.length - prefixLength) % 8) throw new Error('FinalShell 返回了无法识别的响应。')
  const prefix = input.subarray(0, prefixLength)
  const decipher = createDecipheriv('des-ede3', transportKey(prefix), null)
  const data = object(JSON.parse(Buffer.concat([decipher.update(input.subarray(prefixLength)), decipher.final()]).toString('utf8')))
  if (!data) throw new Error('FinalShell 返回了无法识别的响应。')
  return data
}

async function readResponse(response: Response) {
  if (!response.body) throw new Error('Missing response body')
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let length = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > maxWire) throw new Error('Response too large')
      chunks.push(Buffer.from(value))
    }
  } finally {
    void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  return decodeEnvelope(Buffer.concat(chunks, length))
}

async function service(command: Command, data: Data, fetcher: typeof fetch) {
  let result: Data
  try {
    const response = await fetcher(endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(25000),
      headers: { 'content-type': 'application/octet-stream' },
      body: new Uint8Array(encodeEnvelope({ ver_num: version, command, ...data })),
    })
    if (!response.ok) throw new Error('Service request failed')
    result = await readResponse(response)
  } catch {
    throw new Error('无法读取 FinalShell 云服务响应。请检查网络连接后重试。')
  }
  if (result.sync_expired === true || result.sync_expired === 'true' || result.sync_expired === 1) {
    throw new Error('FinalShell 云同步权限已过期。')
  }
  if (result.code !== success && result.code !== String(success)) {
    const stage = { login: '登录', get_sync_file_list: '读取云备份列表', download_sync_file: '下载云备份' }[command]
    const code = String(result.code)
    throw new Error(`FinalShell ${stage}未成功${/^-?\d{1,8}$/.test(code) ? `（状态 ${code}）` : ''}。`)
  }
  return result
}

function syncKey(password: string) {
  return createHmac('sha256', password + 'd3frt*x7jbosScyU%$').update(password).digest()
}

function latestSnapshots(files: unknown[], key: Buffer) {
  const tag = createHash('md5').update(key).digest('hex').slice(0, 8)
  const names = files.flatMap(file => {
    const parsed = typeof file === 'string' && file.length <= 512 && /^fs_sync_([^_\\/]+)_([\da-f]{8})_(\d{17})\.zip$/i.exec(file)
    return parsed ? [{ name: parsed[0], device: parsed[1], tag: parsed[2].toLowerCase(), time: parsed[3] }] : []
  })
  if (!names.length && files.length) throw new Error('无法识别此账号的云备份格式。')
  const matching = names.filter(name => name.tag === tag).sort((a, b) => b.time.localeCompare(a.time))
  if (!matching.length && names.length) throw new Error('同步密码与云备份不匹配。')
  const latest = new Map<string, string>()
  for (const item of matching) if (!latest.has(item.device)) latest.set(item.device, item.name)
  if (latest.size > 24) throw new Error('此账号的云备份来源过多。')
  return [...latest.values()]
}

export async function decodeSyncSnapshot(data: unknown, key: Buffer): Promise<Data> {
  try {
    if (typeof data !== 'string') throw new Error('Invalid archive')
    const cipher = createDecipheriv('aes-256-ecb', key, null)
    const archive = Buffer.concat([cipher.update(Buffer.from(data, 'base64')), cipher.final()])
    const zip = await fromBufferPromise(archive, { lazyEntries: true, validateEntrySizes: true, strictFileNames: true })
    try {
      if (zip.entryCount > 64) throw new Error('Invalid archive')
      for await (const entry of zip.eachEntry()) {
        if (entry.fileName !== 'sync_data.json') continue
        if (entry.uncompressedSize > maxJson) throw new Error('Snapshot too large')
        const stream = await zip.openReadStreamPromise(entry)
        const parts: Buffer[] = []
        let length = 0
        for await (const chunk of stream as AsyncIterable<Buffer>) {
          length += chunk.length
          if (length > maxJson) throw new Error('Snapshot too large')
          parts.push(chunk)
        }
        const result = object(JSON.parse(Buffer.concat(parts, length).toString('utf8').replace(/^\uFEFF/, '')))
        if (result && result.sync_protocal_version === 103) return result
        throw new Error('Invalid snapshot version')
      }
    } finally { zip.close() }
  } catch {
    throw new Error('无法解密或读取云备份。请核对同步密码和备份版本。')
  }
  throw new Error('云备份缺少同步数据。')
}

function addSnapshot(backup: Backup, snapshot: Data, knownHosts: Set<string>) {
  const connections = object(snapshot.connections)
  if (!connections || !Array.isArray(connections.files)) throw new Error('云备份缺少连接列表。')
  const groups = new Map(items(connections.dirs).flatMap(input => {
    const dir = object(input)
    return typeof dir?.id === 'string' ? [[dir.id, dir] as const] : []
  }))
  function group(parent: unknown) {
    const names = []
    while (typeof parent === 'string' && parent !== 'root' && names.length < 12) {
      const directory = groups.get(parent)
      if (typeof directory?.name !== 'string') break
      names.unshift(directory.name)
      parent = directory.parent_id
    }
    return names.join(' / ')
  }
  let skipped = 0
  for (const item of connections.files) {
    const input = object(item)
    if (typeof input?.id === 'string') {
      if (knownHosts.has(input.id)) continue
      knownHosts.add(input.id)
    }
    const profile = input && finalShellProfile(input, group(input.parent_id))
    if (profile) backup.hosts.push(profile)
    else skipped++
    if (backup.hosts.length > 10000) throw new Error('云备份包含过多连接。')
  }
  for (const section of items(snapshot.quick_commands)) {
    for (const input of items(object(section)?.commands)) {
      const command = quickSchema.safeParse(input)
      if (command.success && backup.commands.length < 2000) backup.commands.push(command.data)
    }
  }
  const history = new Set(backup.history)
  for (const item of items(snapshot.cmd_history)) {
    const command = object(item)?.cmd
    if (typeof command === 'string' && command.trim() && command.length <= 8192 && history.size < 500) history.add(command)
  }
  backup.history = [...history]
  return skipped
}

export async function pullFinalShell(credentials: FinalShellCredentials, device: string, fetcher = fetch) {
  const account = { username: credentials.username.trim().toLowerCase(), password: finalShellDigest(credentials.password) }
  await service('login', { ...account, mac_id: device }, fetcher)
  const list = await service('get_sync_file_list', account, fetcher)
  if (!Array.isArray(list.files) || list.files.length > 10000) throw new Error('FinalShell 返回的云备份列表无法读取。')
  const key = syncKey(credentials.syncPassword)
  try {
    const files = latestSnapshots(list.files, key)
    const backup: Backup = { format: 'shell-workbench', version: 1, hosts: [], commands: [], history: [] }
    const knownHosts = new Set<string>()
    let skipped = 0
    for (const file of files) {
      const response = await service('download_sync_file', { ...account, file_name: file }, fetcher)
      skipped += addSnapshot(backup, await decodeSyncSnapshot(response.file_data, key), knownHosts)
    }
    return { backup, skipped, snapshots: files.length }
  } finally { key.fill(0) }
}

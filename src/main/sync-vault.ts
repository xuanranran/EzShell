import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto'
import { z } from 'zod'

export type SyncValue = string | number | boolean | null | SyncValue[] | { [key: string]: SyncValue }
export type Clock = Record<string, number>
export type SyncRecord = { clock: Clock; updated: number; deleted: boolean; value?: SyncValue }
export type SyncDocument = { version: 1; clock: Clock; records: Record<string, SyncRecord> }
export const emptySyncDocument = (): SyncDocument => ({ version: 1, clock: {}, records: {} })
const clockSchema = z.record(z.string().uuid(), z.number().int().min(1).max(Number.MAX_SAFE_INTEGER - 1))
  .refine(value => Object.keys(value).length <= 100, '同步设备超过限制')
const recordKey = z.string().regex(/^(host|key|proxy|command|group|history|recent|preference|termius|finalshell|trust):[\w.-]{1,256}$/)
const documentSchema = z.object({ version: z.literal(1), clock: clockSchema,
  records: z.record(recordKey, z.object({ clock: clockSchema, updated: z.number().int().nonnegative(), deleted: z.boolean(), value: z.json().optional() }).strict())
    .refine(value => Object.keys(value).length <= 40000, '同步记录超过限制'),
}).strict()
const maximum = 12 * 1024 * 1024
const b64 = (length: number) => z.string().refine(value => /^[A-Za-z0-9+/]+={0,2}$/.test(value) && Buffer.from(value, 'base64').length === length)
export const syncEnvelopeSchema = z.object({ format: z.literal('ezshell-encrypted-sync'), version: z.literal(1),
  kdf: z.literal('scrypt-32768-8-1'), salt: b64(16), iv: b64(12), tag: b64(16),
  ciphertext: z.string().max(Math.ceil(maximum * 4 / 3)).regex(/^[A-Za-z0-9+/]+={0,2}$/),
}).strict()
export type SyncEnvelope = z.infer<typeof syncEnvelopeSchema>
export const newSyncSalt = () => randomBytes(16).toString('base64')
export function deriveSyncKey(password: string, salt: string): Promise<Buffer> {
  if (password.length < 12 || password.length > 1024 || !b64(16).safeParse(salt).success) throw new Error('同步密码需要 12 至 1024 个字符。')
  return new Promise((resolve, reject) => scrypt(password, Buffer.from(salt, 'base64'), 32,
    { N: 32768, r: 8, p: 1, maxmem: 128 * 1024 * 1024 }, (error, key) => error ? reject(error) : resolve(key)))
}
const aad = (salt: string) => Buffer.from('ezshell-encrypted-sync:1:scrypt-32768-8-1:' + salt)
export function parseSyncDocument(input: unknown): SyncDocument {
  const doc = documentSchema.parse(input) as SyncDocument
  for (const record of Object.values(doc.records)) {
    if ((!record.deleted && record.value === undefined) || Object.entries(record.clock).some(([device, counter]) => counter > (doc.clock[device] ?? 0))) {
      throw new Error('同步记录的版本信息无效。')
    }
  }
  return doc
}
export function sealSyncDocument(doc: SyncDocument, key: Buffer, salt: string): SyncEnvelope {
  const plaintext = Buffer.from(JSON.stringify(parseSyncDocument(doc)))
  if (plaintext.length > maximum) throw new Error('同步保险库超过 12 MB，请清理历史记录后重试。')
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(aad(salt))
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]); plaintext.fill(0)
  return { format: 'ezshell-encrypted-sync', version: 1, kdf: 'scrypt-32768-8-1', salt,
    iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), ciphertext: ciphertext.toString('base64') }
}
export function openSyncDocument(input: unknown, key: Buffer): SyncDocument {
  const envelope = syncEnvelopeSchema.parse(input)
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.iv, 'base64'))
    decipher.setAAD(aad(envelope.salt)); decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'))
    const plaintext = Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, 'base64')), decipher.final()])
    try { return parseSyncDocument(JSON.parse(plaintext.toString('utf8'))) } finally { plaintext.fill(0) }
  } catch { throw new Error('无法解锁同步保险库：密码不正确或云端文件已损坏。') }
}
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value && typeof value === 'object') return '{' + Object.keys(value).filter(key => (value as Record<string, unknown>)[key] !== undefined).sort().map(key => JSON.stringify(key) + ':' + canonical((value as Record<string, unknown>)[key])).join(',') + '}'
  return JSON.stringify(value) ?? 'null'
}
const sameValue = (a: SyncRecord, b: SyncRecord) => a.deleted === b.deleted && (a.deleted || canonical(a.value) === canonical(b.value))
const combineClocks = (a: Clock, b: Clock): Clock => Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map(device => [device, Math.max(a[device] ?? 0, b[device] ?? 0)]))
const dominates = (a: Clock, b: Clock) => Object.entries(b).every(([device, counter]) => (a[device] ?? 0) >= counter)
export const syncClockIncludes = (current: Clock, previous: Clock) => dominates(current, previous)
export function hasMassDeletion(before: Record<string, SyncValue>, after: Record<string, SyncValue>) {
  const records = Object.keys(before).filter(key => /^(host|key|command|group|preference):/.test(key))
  const removed = records.filter(key => !Object.hasOwn(after, key)).length
  const hosts = records.filter(key => key.startsWith('host:'))
  const clearedHistory = ['history:'].some(prefix => {
    const keys = Object.keys(before).filter(key => key.startsWith(prefix))
    return keys.length >= 10 && keys.every(key => !Object.hasOwn(after, key))
  })
  return clearedHistory || (hosts.length > 0 && hosts.every(key => !Object.hasOwn(after, key))) || (removed >= 10 && removed >= records.length / 2)
}
export function captureSyncChanges(previous: SyncDocument, values: Record<string, SyncValue>, device: string): SyncDocument {
  const doc = structuredClone(previous)
  const changed = [...new Set([...Object.keys(values), ...Object.keys(doc.records)])].filter(key => {
    const record = doc.records[key]
    return Object.hasOwn(values, key) ? !record || record.deleted || canonical(record.value) !== canonical(values[key]) : record && !record.deleted
  })
  if (!changed.length) return doc
  doc.clock[device] = (doc.clock[device] ?? 0) + 1
  for (const key of changed) doc.records[key] = { clock: { ...doc.clock }, updated: Date.now(), deleted: !Object.hasOwn(values, key), ...(Object.hasOwn(values, key) ? { value: values[key] } : {}) }
  return parseSyncDocument(doc)
}
export function mergeSyncDocuments(local: SyncDocument, remote: SyncDocument, device: string, resolution?: 'local' | 'remote') {
  const doc: SyncDocument = { version: 1, clock: combineClocks(local.clock, remote.clock), records: {} }
  const conflicts: string[] = []
  for (const key of new Set([...Object.keys(local.records), ...Object.keys(remote.records)])) {
    const a = local.records[key], b = remote.records[key]
    if (!a || !b) doc.records[key] = structuredClone(a ?? b)
    else if (sameValue(a, b)) doc.records[key] = { ...structuredClone(a), clock: combineClocks(a.clock, b.clock), updated: Math.max(a.updated, b.updated) }
    else if (dominates(a.clock, b.clock) && !dominates(b.clock, a.clock)) doc.records[key] = structuredClone(a)
    else if (dominates(b.clock, a.clock) && !dominates(a.clock, b.clock)) doc.records[key] = structuredClone(b)
    else { conflicts.push(key); doc.records[key] = structuredClone(resolution === 'remote' ? b : a) }
  }
  if (conflicts.length && resolution) {
    doc.clock[device] = (doc.clock[device] ?? 0) + 1
    for (const key of conflicts) doc.records[key] = { ...doc.records[key], clock: { ...doc.clock }, updated: Date.now() }
  }
  return { document: parseSyncDocument(doc), conflicts: resolution ? [] : conflicts }
}
export function syncValues(doc: SyncDocument): Record<string, SyncValue> {
  return Object.fromEntries(Object.entries(doc.records).filter(([, record]) => !record.deleted).map(([key, record]) => [key, record.value!]))
}
export function replaceSyncDocument(local: SyncDocument, remote: SyncDocument, values: Record<string, SyncValue>, device: string) {
  const clock = combineClocks(local.clock, remote.clock)
  clock[device] = (clock[device] ?? 0) + 1
  const records: SyncDocument['records'] = {}
  for (const key of new Set([...Object.keys(local.records), ...Object.keys(remote.records), ...Object.keys(values)])) {
    records[key] = { clock: { ...clock }, updated: Date.now(), deleted: !Object.hasOwn(values, key),
      ...(Object.hasOwn(values, key) ? { value: values[key] } : {}) }
  }
  return parseSyncDocument({ version: 1, clock, records })
}

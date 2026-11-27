const fields = ['public_key', 'encrypted_private_key', 'encrypted_personal_key'] as const
type KeyField = typeof fields[number]
export type PersonalKeySet = Record<KeyField, string>
export type PersonalKeyRecord = { status: 'ready'; key: PersonalKeySet } | { status: 'missing' } | { status: 'unrecognized' }

const wrappers = ['personal_keyset', 'keyset', 'key_pair', 'data', 'result', 'objects'] as const

function base64(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 32768) return undefined
  const clean = value.replace(/\s/g, '').replace(/-/g, '+').replace(/_/g, '/')
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(clean) || clean.length % 4 === 1) return undefined
  const canonical = Buffer.from(clean, 'base64').toString('base64')
  if (canonical.replace(/=+$/, '') === clean.replace(/=+$/, '')) return canonical
}

export function readPersonalKeyRecord(record: unknown, layers = 0): PersonalKeyRecord {
  if (record == null) return { status: 'missing' }
  if (layers >= 5 || typeof record !== 'object') return { status: 'unrecognized' }
  if (Array.isArray(record)) {
    if (record.length === 0) return { status: 'missing' }
    if (record.length === 1) return readPersonalKeyRecord(record[0], layers + 1)
    return { status: 'unrecognized' }
  }
  const object = record as Record<string, unknown>
  const key = Object.fromEntries(fields.map(field => [field, base64(object[field])])) as Record<KeyField, string | undefined>
  if (key.public_key && key.encrypted_private_key && key.encrypted_personal_key) {
    return { status: 'ready', key: key as PersonalKeySet }
  }
  const empty = (value: unknown) => value == null || value === ''
  if (fields.some(field => !empty(object[field]))) return { status: 'unrecognized' }
  const wrapped = wrappers.filter(field => Object.hasOwn(object, field))
  const inner = wrapped.length === 1 ? readPersonalKeyRecord(object[wrapped[0]], layers + 1) : undefined
  if (inner?.status === 'ready') return inner
  const additionalObjects = Object.entries(object).some(([field, value]) => field !== wrapped[0] && value !== null && typeof value === 'object')
  if (!empty(object.id) || additionalObjects || wrapped.length > 1) return { status: 'unrecognized' }
  if (inner) return inner
  const emptyKeyRow = Object.hasOwn(object, 'id') && fields.some(field => Object.hasOwn(object, field))
  if (!Object.keys(object).length || emptyKeyRow) {
    return { status: 'missing' }
  }
  return { status: 'unrecognized' }
}

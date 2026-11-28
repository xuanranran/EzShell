import { argon2, createCipheriv, createDecipheriv, createHmac, pbkdf2Sync, randomBytes, timingSafeEqual } from 'node:crypto'
import nacl from 'tweetnacl'

export type Cryptor = { encrypt(input: Buffer): Buffer; decrypt(input: Buffer): Buffer | null; close(): void }
type KeyPair = { publicKey: Buffer; privateKey: Buffer }

export function termiusSecretBox(key: Uint8Array, mode: 1 | 2 = 1): Cryptor {
  if (key.length !== nacl.secretbox.keyLength) throw new Error('Termius 密钥长度无效。')
  const secret = Uint8Array.from(key)
  const header = Buffer.from([4, mode])
  const start = header.length + nacl.secretbox.nonceLength
  let closed = false
  return {
    encrypt(input) {
      if (closed) throw new Error('Termius 加密会话已关闭。')
      const nonce = randomBytes(nacl.secretbox.nonceLength)
      return Buffer.concat([header, nonce, nacl.secretbox(input, nonce, secret)])
    },
    decrypt(input) {
      if (closed || input.length < start + nacl.secretbox.overheadLength || input[0] !== 4 || input[1] !== mode) return null
      const result = nacl.secretbox.open(input.subarray(start), input.subarray(header.length, start), secret)
      return result && Buffer.from(result)
    },
    close: () => { closed = true; secret.fill(0) },
  }
}

export function termiusKeyPair(): KeyPair {
  const { publicKey, secretKey } = nacl.box.keyPair()
  const privateKey = Buffer.from(secretKey)
  secretKey.fill(0)
  return { publicKey: Buffer.from(publicKey), privateKey }
}

export function termiusKeyPairBox({ publicKey, privateKey }: KeyPair): Cryptor {
  const shared = nacl.box.before(publicKey, privateKey)
  try { return termiusSecretBox(shared, 2) } finally { shared.fill(0) }
}

export async function deriveTermiusKey(input: Buffer, salt: Buffer): Promise<Buffer> {
  try {
    if (salt.length !== 16) throw new Error('Termius 密钥盐值长度无效。')
    return await new Promise<Buffer>((resolve, reject) => {
      argon2('argon2id', { message: input, nonce: salt, parallelism: 1, tagLength: 32, memory: 65536, passes: 2 },
        (error, result) => error ? reject(error) : resolve(result))
    })
  } finally { input.fill(0) }
}

export async function termiusPasswordBox(password: Buffer, salt: Buffer): Promise<Cryptor> {
  const key = await deriveTermiusKey(password, salt)
  try { return termiusSecretBox(key) } finally { key.fill(0) }
}

export function decryptTermius(system: Cryptor, encoded: string): Buffer {
  const result = system.decrypt(Buffer.from(encoded, 'base64'))
  if (!result) throw new Error('Termius 加密数据校验失败。')
  return result
}

export function encryptTermius(system: Cryptor, text: string) {
  return sealTermius(system, Buffer.from(text))
}

export function sealTermius(system: Cryptor, message: Buffer) {
  return system.encrypt(message).toString('base64')
}

export function legacyTermius(password: string, salt: Buffer, hmacSalt: Buffer) {
  const key = pbkdf2Sync(password, salt, 10000, 32, 'sha1')
  const hmacKey = pbkdf2Sync(password, hmacSalt, 10000, 32, 'sha1')
  return legacyTermiusKeys(key, hmacKey, salt, hmacSalt)
}

export function legacyTermiusKeys(key: Buffer, hmacKey: Buffer, salt: Buffer, hmacSalt: Buffer) {
  const digest = (payload: Buffer) => createHmac('sha256', hmacKey).update(payload).digest()
  return {
    material: [key, hmacKey, salt, hmacSalt].map(value => value.toString('base64')) as [string, string, string, string],
    encrypt(text: string) {
      const iv = randomBytes(16)
      const cipher = createCipheriv('aes-256-cbc', key, iv)
      const body = Buffer.concat([Buffer.from([2, 1]), salt, hmacSalt, iv, cipher.update(text, 'utf8'), cipher.final()])
      return Buffer.concat([body, digest(body)]).toString('base64')
    },
    decrypt(encoded: string) {
      const data = Buffer.from(encoded, 'base64')
      const body = data.subarray(0, -32)
      if (body.length < 50 || ![2, 3].includes(body[0]) || body[1] !== 1 ||
        !timingSafeEqual(digest(body), data.subarray(-32))) throw new Error('Termius 旧格式加密数据校验失败。')
      const decipher = createDecipheriv('aes-256-cbc', key, body.subarray(18, 34))
      return Buffer.concat([decipher.update(body.subarray(34)), decipher.final()]).toString('utf8')
    },
  }
}

import { createCipheriv, createDecipheriv, createHash, createHmac, pbkdf2Sync, randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

type Cryptor = { encrypt(input: Buffer): Buffer | null; decrypt(input: Buffer): Buffer | null }
type KeyPair = { publicKey: Buffer; privateKey: Buffer }
type SrpSession = {
  configure(options: { identifier: string; password: string; salt: Buffer; version: number }): boolean
  generateVerifier(): string
  agreeServerPublicValue(publicData: string): boolean
  getPublicValue(): string
  generateProof(): string
  validateServerProof(proof: string): boolean
  getSaltedSecretKey(salt: Buffer): Buffer | null
}
export type TermiusLibrary = {
  srp: { ClientSession: new () => SrpSession }
  crypto: {
    init(): void
    utils: { generateKeyPair(): KeyPair; generateEncryptionKey(): Buffer }
    systems: {
      FromEncryptionKey(key: Buffer): Cryptor
      FromKeyPair(pair: KeyPair): Cryptor
      FromPassword(password: Buffer, salt: Buffer): Cryptor
    }
  }
}
let cached: TermiusLibrary | undefined
const supportedFiles = {
  'termius.node': '203714d97b6b2a0d130529bfd5cc0aafed807291c7d38c374c1c289e0ffa3820',
  'libssh2.dll': '84cd58330ba5ba58026e101dab2b92b7d0bfede0dc40d98c36e75e5ebb67ae51',
}

export function termiusLibrary(): TermiusLibrary {
  if (cached) return cached
  if (process.platform !== 'win32' || process.arch !== 'x64' || !process.env.LOCALAPPDATA) {
    throw new Error('Termius 同步需要本机安装 Windows x64 版 Termius。')
  }
  const directory = join(process.env.LOCALAPPDATA, 'Programs', 'Termius', 'resources', 'app.asar.unpacked',
    'node_modules', '@termius', 'libtermius', 'win-x64')
  try {
    for (const [name, expected] of Object.entries(supportedFiles)) {
      const digest = createHash('sha256').update(readFileSync(join(directory, name))).digest('hex')
      if (digest !== expected) throw new Error('Unexpected native module version')
    }
    const library = require(join(directory, 'termius.node')) as TermiusLibrary
    library.crypto.init()
    cached = library
    return library
  } catch {
    throw new Error('无法加载兼容的 Termius 加密模块。此版本适配本机安装的 Termius 10.4.1 Windows x64。')
  }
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
  const result = system.encrypt(message)
  if (!result) throw new Error('无法加密 Termius Vault 数据。')
  return result.toString('base64')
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

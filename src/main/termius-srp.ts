import { createHash, createPrivateKey, createPublicKey, diffieHellman, getDiffieHellman, randomBytes, timingSafeEqual } from 'node:crypto'
import { deriveTermiusKey } from './termius-crypto'

// RFC 5054's 8192-bit group has the MODP18 prime and generator 19.
const prime = getDiffieHellman('modp18').getPrime()
const generator = Buffer.from([19])
const modulus = integer(prime)

function integer(bytes: Buffer) { return BigInt('0x' + bytes.toString('hex')) }

function bytes(value: bigint) {
  const hex = value.toString(16)
  return Buffer.from(hex.length % 2 ? '0' + hex : hex, 'hex')
}

function padded(value: Buffer) { return Buffer.concat([Buffer.alloc(prime.length - value.length), value]) }

function hash(...values: Array<string | Buffer>) {
  const digest = createHash('blake2b512')
  for (const value of values) digest.update(value)
  return digest.digest()
}

function der(tag: number, value: Buffer) {
  const size = value.length
  const header = size < 128 ? [tag, size] : size < 256 ? [tag, 0x81, size] : [tag, 0x82, size >> 8, size & 255]
  return Buffer.concat([Buffer.from(header), value])
}

function sequence(...values: Buffer[]) { return der(0x30, Buffer.concat(values)) }

function derInteger(value: Buffer) {
  return der(2, value[0] & 0x80 ? Buffer.concat([Buffer.from([0]), value]) : value)
}

// Use OpenSSL's DH exponentiation with fixed, known parameters for the secret exponents.
const dhAlgorithm = sequence(Buffer.from('06092a864886f70d010301', 'hex'), sequence(derInteger(prime), derInteger(generator)))
function power(base: Buffer, exponent: Buffer) {
  const privateDer = sequence(derInteger(Buffer.from([0])), dhAlgorithm, der(4, derInteger(exponent)))
  try {
    const privateKey = createPrivateKey({ key: privateDer, format: 'der', type: 'pkcs8' })
    const publicDer = sequence(dhAlgorithm, der(3, Buffer.concat([Buffer.from([0]), derInteger(base)])))
    const publicKey = createPublicKey({ key: publicDer, format: 'der', type: 'spki' })
    const result = diffieHellman({ privateKey, publicKey })
    const first = result.findIndex(byte => byte !== 0)
    return first < 0 ? result.subarray(-1) : result.subarray(first)
  } finally {
    privateDer.fill(0)
    exponent.fill(0)
  }
}

const multiplier = integer(hash(prime, padded(generator)))
const generatorDigest = hash(generator)
const groupProof = Buffer.from(hash(prime).map((byte, index) => byte ^ generatorDigest[index]))

function serverValue(hex: string) {
  if (hex.length < 2 || hex.length > prime.length * 2 || hex.length % 2 || !/^[0-9a-f]+$/i.test(hex)) {
    throw new Error('Termius 登录挑战校验失败。')
  }
  const value = integer(Buffer.from(hex, 'hex'))
  if (value <= 1n || value >= modulus - 1n) throw new Error('Termius 登录挑战校验失败。')
  return value
}

export async function prepareTermiusSrp(identifier: string, password: string, salt: Buffer, serverPublic: string) {
  const server = serverValue(serverPublic)
  const B = bytes(server)
  const passwordKey = await deriveTermiusKey(Buffer.from(password), salt)
  const x = integer(hash(salt, hash(identifier, ':', passwordKey.toString('base64'))))
  passwordKey.fill(0)
  const privateBytes = randomBytes(64)
  const a = integer(privateBytes)
  const A = power(generator, privateBytes)
  const u = integer(hash(padded(A), padded(B)))
  const verifier = integer(power(generator, bytes(x)))
  const base = (server - multiplier * verifier % modulus + modulus) % modulus
  if (u === 0n || base <= 1n || base >= modulus - 1n) throw new Error('Termius 登录挑战校验失败。')
  const secret = power(bytes(base), bytes(a + u * x))
  const digest = hash(secret)
  const clientProof = hash(groupProof, hash(identifier), salt, A, B, digest)
  const expected = hash(A, clientProof, digest)
  digest.fill(0)
  let closed = false
  return {
    publicValue: A.toString('hex').toUpperCase(),
    proof: clientProof.toString('hex').toUpperCase(),
    async sessionKey(proof: string, sessionSalt: Buffer) {
      if (closed || !/^[0-9a-f]{128}$/i.test(proof) || !timingSafeEqual(expected, Buffer.from(proof, 'hex'))) {
        throw new Error('Termius 服务端证明校验失败。')
      }
      return deriveTermiusKey(Buffer.from(secret.toString('base64')), sessionSalt)
    },
    close: () => { closed = true; secret.fill(0); expected.fill(0) },
  }
}

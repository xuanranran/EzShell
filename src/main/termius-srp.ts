import { createDiffieHellman, randomBytes, timingSafeEqual, type DiffieHellman } from 'node:crypto'
import { once } from 'node:events'
import { parentPort, Worker } from 'node:worker_threads'
import { blake2b } from '@noble/hashes/blake2b'
import { deriveTermiusKey } from './termius-crypto'

// RFC 5054 Appendix A specifies the MODP18 prime with generator 19.
const prime = Buffer.from([
  'ffffffffffffffffc90fdaa22168c234c4c6628b80dc1cd129024e088a67cc74',
  '020bbea63b139b22514a08798e3404ddef9519b3cd3a431b302b0a6df25f1437',
  '4fe1356d6d51c245e485b576625e7ec6f44c42e9a637ed6b0bff5cb6f406b7ed',
  'ee386bfb5a899fa5ae9f24117c4b1fe649286651ece45b3dc2007cb8a163bf05',
  '98da48361c55d39a69163fa8fd24cf5f83655d23dca3ad961c62f356208552bb',
  '9ed529077096966d670c354e4abc9804f1746c08ca18217c32905e462e36ce3b',
  'e39e772c180e86039b2783a2ec07a28fb5c55df06f4c52c9de2bcbf695581718',
  '3995497cea956ae515d2261898fa051015728e5a8aaac42dad33170d04507a33',
  'a85521abdf1cba64ecfb850458dbef0a8aea71575d060c7db3970f85a6e1e4c7',
  'abf5ae8cdb0933d71e8c94e04a25619dcee3d2261ad2ee6bf12ffa06d98a0864',
  'd87602733ec86a64521f2b18177b200cbbe117577a615d6c770988c0bad946e2',
  '08e24fa074e5ab3143db5bfce0fd108e4b82d120a92108011a723c12a787e6d7',
  '88719a10bdba5b2699c327186af4e23c1a946834b6150bda2583e9ca2ad44ce8',
  'dbbbc2db04de8ef92e8efc141fbecaa6287c59474e6bc05d99b2964fa090c3a2',
  '233ba186515be7ed1f612970cee2d7afb81bdd762170481cd0069127d5b05aa9',
  '93b4ea988d8fddc186ffb7dc90a6c08f4df435c93402849236c3fab4d27c7026',
  'c1d4dcb2602646dec9751e763dba37bdf8ff9406ad9e530ee5db382f413001ae',
  'b06a53ed9027d831179727b0865a8918da3edbebcf9b14ed44ce6cbaced4bb1b',
  'db7f1447e6cc254b332051512bd7af426fb8f401378cd2bf5983ca01c64b92ec',
  'f032ea15d1721d03f482d7ce6e74fef6d55e702f46980c82b5a84031900b1c9e',
  '59e7c97fbec7e8f323a97a7e36cc88be0f1d45b7ff585ac54bd407b22b4154aa',
  'cc8f6d7ebf48e1d814cc5ed20f8037e0a79715eef29be32806a1d58bb7c5da76',
  'f550aa3d8a1fbff0eb19ccb1a313d55cda56c9ec2ef29632387fe8d76e3c0468',
  '043e8f663f4860ee12bf2d5b0b7474d6e694f91e6dbe115974a3926f12fee5e4',
  '38777cb6a932df8cd8bec4d073b931ba3bc832b68d9dd300741fa7bf8afc47ed',
  '2576f6936ba424663aab639c5ae4f5683423b4742bf1c978238f16cbe39d652d',
  'e3fdb8befc848ad922222e04a4037c0713eb57a81a23f0c73473fc646cea306b',
  '4bcbc8862f8385ddfa9d4b7fa2c087e879683303ed5bdd3a062b3cf5b3a278a6',
  '6d2a13f83f44f82ddf310ee074ab6a364597e899a0255dc164f31cc50846851d',
  'f9ab48195ded7ea1b1d510bd7ee74d73faf36bc31ecfa268359046f4eb879f92',
  '4009438b481c6cd7889a002ed5ee382bc9190da6fc026e479558e4475677e9aa',
  '9e3050e2765694dfc81f56e880b96e7160c980dd98edd3dfffffffffffffffff',
].join(''), 'hex')
const generator = Buffer.from([19])
const modulus = integer(prime)

function integer(bytes: Buffer) { return BigInt('0x' + bytes.toString('hex')) }

function bytes(value: bigint) {
  const hex = value.toString(16)
  return Buffer.from(hex.length % 2 ? '0' + hex : hex, 'hex')
}

function padded(value: Buffer) { return Buffer.concat([Buffer.alloc(prime.length - value.length), value]) }

function hash(...values: Array<string | Buffer>) {
  const digest = blake2b.create({ dkLen: 64 })
  for (const value of values) digest.update(typeof value === 'string' ? Buffer.from(value) : value)
  return Buffer.from(digest.digest())
}

function power(group: DiffieHellman, base: Buffer, exponent: Buffer) {
  try {
    group.setPrivateKey(exponent)
    const result = group.computeSecret(base)
    const first = result.findIndex(byte => byte !== 0)
    return first < 0 ? result.subarray(-1) : result.subarray(first)
  } finally {
    exponent.fill(0)
    group.setPrivateKey(generator)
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

async function prepare(group: DiffieHellman, identifier: string, password: string, salt: Buffer, serverPublic: string) {
  const server = serverValue(serverPublic)
  const B = bytes(server)
  const passwordKey = await deriveTermiusKey(Buffer.from(password), salt)
  const x = integer(hash(salt, hash(identifier, ':', passwordKey.toString('base64'))))
  passwordKey.fill(0)
  const privateBytes = randomBytes(64)
  const a = integer(privateBytes)
  const A = power(group, generator, privateBytes)
  const u = integer(hash(padded(A), padded(B)))
  const verifier = integer(power(group, generator, bytes(x)))
  const base = (server - multiplier * verifier % modulus + modulus) % modulus
  if (u === 0n || base <= 1n || base >= modulus - 1n) throw new Error('Termius 登录挑战校验失败。')
  const secret = power(group, bytes(base), bytes(a + u * x))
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

type SrpRequest =
  | { kind: 'prepare'; identifier: string; password: string; salt: Uint8Array; serverPublic: string }
  | { kind: 'finish'; proof: string; salt: Uint8Array }
type ClientProof = { publicValue: string; proof: string }
type SrpReply<T> = { value: T } | { error: string }

if (parentPort) {
  const port = parentPort
  // Electron validates the fixed group before use. Keep that work off the UI thread.
  const group = createDiffieHellman(prime, generator)
  let session: Awaited<ReturnType<typeof prepare>> | undefined
  port.on('message', async (request: SrpRequest) => {
    try {
      if (request.kind === 'prepare') {
        session = await prepare(group, request.identifier, request.password, Buffer.from(request.salt), request.serverPublic)
        port.postMessage({ value: { publicValue: session.publicValue, proof: session.proof } })
      } else {
        if (!session) throw new Error('Termius 登录会话已关闭。')
        try {
          const key = await session.sessionKey(request.proof, Buffer.from(request.salt))
          try { port.postMessage({ value: key }) } finally { key.fill(0) }
        } finally { session.close(); session = undefined }
      }
    } catch (error) {
      port.postMessage({ error: error instanceof Error ? error.message : 'Termius 登录计算失败。' })
    }
  })
  port.postMessage({ value: undefined })
}

export function startTermiusSrp() {
  const worker = new Worker(__filename)
  const closed = new AbortController()
  worker.on('error', error => closed.abort(error))
  worker.once('exit', () => closed.abort(new Error('Termius 登录会话已关闭。')))
  async function exchange<T>(request?: SrpRequest): Promise<T> {
    const message = once(worker, 'message', { signal: closed.signal })
    if (request) worker.postMessage(request)
    const [reply] = await message as [SrpReply<T>]
    if ('error' in reply) throw new Error(reply.error)
    return reply.value
  }
  return {
    ready: exchange<void>(),
    prepare: (identifier: string, password: string, salt: Buffer, serverPublic: string) =>
      exchange<ClientProof>({ kind: 'prepare', identifier, password, salt, serverPublic }),
    async sessionKey(proof: string, salt: Buffer) {
      const key = await exchange<Uint8Array>({ kind: 'finish', proof, salt })
      return Buffer.from(key.buffer, key.byteOffset, key.byteLength)
    },
    close: () => { void worker.terminate() },
  }
}

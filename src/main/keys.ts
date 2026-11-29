import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { utils } from 'ssh2'

export async function readPrivateKey(path: string) {
  const info = await stat(path)
  if (!info.isFile() || info.size > 1024 * 1024) throw new Error('请选择大小不超过 1 MB 的私钥文件。')
  return readFile(path)
}

export function publicIdentity(privateKey: Buffer | string, passphrase: string) {
  const key = utils.parseKey(privateKey, passphrase || undefined)
  if (key instanceof Error || Array.isArray(key) || !key.isPrivateKey()) throw new Error('无法读取此私钥。请检查格式和私钥口令。')
  const data = key.getPublicSSH()
  const publicKey = `${key.type} ${data.toString('base64')}`
  const fingerprint = 'SHA256:' + createHash('sha256').update(data).digest('base64').replace(/=+$/, '')
  return { publicKey, fingerprint }
}

export async function generatePrivateKey(passphrase: string) {
  const options: utils.KeyPairOptions = passphrase ? { passphrase, cipher: 'aes256-ctr', rounds: 24 } : {}
  for (let attempt = 0; attempt < 4; attempt++) {
    const key = await new Promise<utils.KeyPairReturn>((resolve, reject) => {
      utils.generateKeyPair('ed25519', options, (error, key) => error ? reject(error) : resolve(key))
    })
    const privateKey = utils.parseKey(key.private, passphrase || undefined), publicKey = utils.parseKey(key.public)
    if (!(privateKey instanceof Error) && !Array.isArray(privateKey) && privateKey.isPrivateKey() &&
      !(publicKey instanceof Error) && !Array.isArray(publicKey) && privateKey.getPublicSSH().equals(publicKey.getPublicSSH())) return key
  }
  throw new Error('无法生成可验证的 SSH 密钥，请重试。')
}

import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scrypt,
} from 'node:crypto'
import { promisify } from 'node:util'
import { existsSync } from 'node:fs'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const derive = promisify(scrypt)
const options = { N: 1 << 17, r: 8, p: 1, maxmem: 160 * 1024 * 1024 }
const aad = (mode) => Buffer.from('Pulse/Bitget/v1/' + mode)

export class CredentialStore {
  constructor(directory) {
    this.directory = directory
  }
  file(mode) {
    if (mode !== 'demo' && mode !== 'live') throw Error('无效交易环境')
    return join(this.directory, 'bitget-' + mode + '.enc')
  }
  status() {
    return {
      demo: existsSync(this.file('demo')),
      live: existsSync(this.file('live')),
    }
  }
  async forget(mode) {
    await rm(this.file(mode), { force: true })
  }
  // Only called for credentials already validated by Bitget.
  async save(mode, { key, secret, passphrase }) {
    const file = this.file(mode)
    const salt = randomBytes(16)
    const iv = randomBytes(12)
    const derived = await derive(passphrase, salt, 32, options)
    const temp = file + '.' + randomBytes(12).toString('hex')
    try {
      const cipher = createCipheriv('aes-256-gcm', derived, iv)
      cipher.setAAD(aad(mode))
      const body = Buffer.concat([
        cipher.update(JSON.stringify({ key, secret }), 'utf8'),
        cipher.final(),
      ])
      await writeFile(
        temp,
        Buffer.concat([salt, iv, cipher.getAuthTag(), body]),
        { mode: 0o600, flag: 'wx' },
      )
      await rename(temp, file)
    } finally {
      derived.fill(0)
      await rm(temp, { force: true }).catch(() => {})
    }
  }
  async unlock(mode, passphrase) {
    const file = this.file(mode)
    if (
      typeof passphrase !== 'string' ||
      !passphrase.trim() ||
      passphrase.length > 256
    )
      throw Error('请输入 Bitget Passphrase')
    let derived, clear
    try {
      const sealed = await readFile(file)
      if (sealed.length <= 44 || sealed.length > 4096) throw Error()
      derived = await derive(passphrase, sealed.subarray(0, 16), 32, options)
      const decipher = createDecipheriv(
        'aes-256-gcm',
        derived,
        sealed.subarray(16, 28),
      )
      decipher.setAAD(aad(mode))
      decipher.setAuthTag(sealed.subarray(28, 44))
      clear = decipher.update(sealed.subarray(44))
      decipher.final()
      const { key, secret } = JSON.parse(clear.toString('utf8'))
      return { key, secret, mode, passphrase }
    } catch {
      throw Error('Passphrase 不正确或本机密钥无法读取，请重试或重新填写密钥')
    } finally {
      derived?.fill(0)
      clear?.fill(0)
    }
  }
}

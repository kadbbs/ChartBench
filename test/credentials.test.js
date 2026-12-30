import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CredentialStore } from '../desktop/credentials.js'

test('local Bitget keys are authenticated, bound to the environment, and removable', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'pulse-keys-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = new CredentialStore(dir)
  const keys = {
    key: 'test-public-key',
    secret: 'fixture-secret',
    passphrase: 'test-passphrase',
  }
  assert.deepEqual(store.status(), { demo: false, live: false })
  await store.save('demo', keys)
  const sealed = await readFile(store.file('demo'))
  for (const val of Object.values(keys))
    assert.equal(sealed.includes(val), false)
  if (process.platform !== 'win32')
    assert.equal((await stat(store.file('demo'))).mode & 0o777, 0o600)
  await assert.rejects(store.unlock('demo', 'wrong'), /Passphrase/)
  assert.deepEqual(
    await new CredentialStore(dir).unlock('demo', keys.passphrase),
    { ...keys, mode: 'demo' },
  )
  await writeFile(store.file('live'), sealed)
  await assert.rejects(store.unlock('live', keys.passphrase), /Passphrase/)
  sealed[sealed.length - 1] ^= 1
  await writeFile(store.file('demo'), sealed)
  await assert.rejects(store.unlock('demo', keys.passphrase), /Passphrase/)
  await store.save('demo', { ...keys, key: 'replacement' })
  assert.equal((await store.unlock('demo', keys.passphrase)).key, 'replacement')
  await store.forget('demo')
  assert.deepEqual(store.status(), { demo: false, live: true })
  await assert.rejects(store.forget('../other'))
})

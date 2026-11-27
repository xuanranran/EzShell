import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { rendererSource } from '../src/main/renderer-source'

test('allows the same renderer file through a Windows path alias and rejects other URLs', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'workbench-source-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const actual = path.join(root, 'Shell Workbench')
  const alias = path.join(root, 'alias')
  await mkdir(actual)
  const trusted = path.join(actual, 'index.html')
  const other = path.join(actual, 'other.html')
  await Promise.all([writeFile(trusted, ''), writeFile(other, ''), symlink(actual, alias, 'junction')])
  const check = rendererSource(path.join(alias, 'index.html'))
  assert.equal(check(pathToFileURL(trusted).href), true)
  assert.equal(check(pathToFileURL(other).href), false)
  assert.equal(check(pathToFileURL(trusted).href + '?x=1'), false)
  assert.equal(check('https://example.test/index.html'), false)
})

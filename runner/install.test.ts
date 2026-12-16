import { test } from 'node:test'
import { service } from './install.ts'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync, mkdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { environment } from './process.ts'

test('runner enrollment from owner-issued single-use secret; user unit quotes paths and excludes credentials', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'install-')),
    home = join(dir, 'my home'),
    root = join(dir, 'repo')
  mkdirSync(root)
  let calls = 0
  const secret = randomUUID(),
    token = randomUUID()
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const part of req) raw += part
    assert.equal(req.url, '/api/v1/runner-enrollments/redeem')
    assert.equal(JSON.parse(raw).secret, secret)
    calls++
    res.end(JSON.stringify({ target_id: 'a', workspace_id: 'b', token }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const env = {
    ...environment(),
    RUNNER_HOME: home,
    RUNNER_ROOT: root,
    ENROLLMENT_SECRET: secret,
    TEAM_URL: 'http://127.0.0.1:' + (server.address() as any).port,
  }
  for (let i = 0; i < 2; i++) {
    const runner = spawn(process.execPath, ['runner/install.ts', 'enroll'], {
      env,
      stdio: 'inherit',
    })
    assert.equal((await once(runner, 'exit'))[0], 0)
  }
  assert.equal(calls, 1)
  assert.equal(
    JSON.parse(readFileSync(join(home, 'identity.json'), 'utf8')).token,
    token,
  )
  assert.ok(
    !service(home).unit.includes(secret) && !service(home).unit.includes(token),
  )
  assert.throws(() => service(home + '\nExecStart=other'))
})

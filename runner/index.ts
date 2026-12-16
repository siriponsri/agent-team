import { WebSocket } from 'ws'
import fs from 'node:fs'
import { join, isAbsolute } from 'node:path'
import { randomUUID } from 'node:crypto'
import { release } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import { semanticActions, browserActions } from './tools.ts'
import { check, inside, integrationCapabilities } from './files.ts'
import { Runner } from './engine.ts'
import { validId } from './journal.ts'
const env = process.env
const api = (
  env.API_URL ?? (env.TEAM_URL ?? 'http://127.0.0.1:4310') + '/api/v1'
).replace(/\/$/, '')
const u = new URL(api)
check(
  (u.protocol === 'https:' ||
    (u.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))) &&
    !u.username &&
    !u.password &&
    u.pathname === '/api/v1' &&
    !u.search &&
    !u.hash,
  'invalid_endpoint',
)
check(
  env.RUNNER_ROOT &&
    env.RUNNER_HOME &&
    isAbsolute(env.RUNNER_HOME) &&
    isAbsolute(env.RUNNER_ROOT),
  'missing_paths',
)
const root = fs.realpathSync.native(env.RUNNER_ROOT)
check(
  !root.startsWith('\\\\') && !inside(root, env.RUNNER_HOME),
  'invalid_root',
)
fs.mkdirSync(env.RUNNER_HOME, { recursive: true, mode: 0o700 })
const home = fs.realpathSync.native(env.RUNNER_HOME)
check(!inside(root, home) && !inside(home, root), 'invalid_home')
if (process.platform !== 'win32')
  check((fs.statSync(home).mode & 0o077) === 0, 'private_home_required')
const file = join(home, 'identity.json')
type Credentials = {
  api: string
  target_id: string
  workspace_id: string
  token: string
  pending?: string
}
function save(c: Credentials) {
  fs.writeFileSync(file + '.new', JSON.stringify(c), {
    flush: true,
    mode: 0o600,
  })
  fs.renameSync(file + '.new', file)
}
async function credentials(): Promise<Credentials> {
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'))
  let c: any = {
    target_id: env.TARGET_ID,
    workspace_id: env.WORKSPACE_ID,
    token: env.RUNNER_TOKEN,
  }
  if (env.ENROLLMENT_SECRET) {
    const r = await fetch(api + '/runner-enrollments/redeem', {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: env.ENROLLMENT_SECRET }),
      signal: AbortSignal.timeout(10000),
    })
    check(r.ok, 'enrollment_failed')
    c = await r.json()
  }
  check(
    c.token && validId(c.target_id) && validId(c.workspace_id),
    'invalid_credentials',
  )
  const result = {
    api,
    target_id: c.target_id,
    workspace_id: c.workspace_id,
    token: c.token,
  }
  save(result)
  return result
}
const c = await credentials()
if (fs.existsSync(join(home, 'journal.bound')))
  check(fs.existsSync(join(home, 'journal.db')), 'journal_missing')
check(c.api === api, 'endpoint_changed')
const { target_id, workspace_id } = c,
  profile = env.RUNNER_PROFILE ?? 'read-only'
check(
  ['trusted-native', 'read-only', 'restricted'].includes(profile),
  'invalid_profile',
)
const runner = new Runner({
  target_id,
  workspace_id,
  root,
  home,
  profile,
  enrolled: true,
})
const pin = join(home, 'journal.bound')
if (fs.existsSync(pin))
  check(fs.readFileSync(pin, 'utf8') === runner.journal_id, 'journal_mismatch')
else
  fs.writeFileSync(pin, runner.journal_id, {
    mode: 0o600,
    flag: 'wx',
    flush: true,
  })
let failures = 0
function connect() {
  const token = c.pending && failures % 2 === 0 ? c.pending : c.token
  env.RUNNER_TOKEN = token
  const ws = new WebSocket(api.replace(/^http/, 'ws') + '/runner/connect', {
    headers: { Authorization: 'Bearer ' + token },
    handshakeTimeout: 10000,
    maxPayload: 4 * 1024 * 1024,
    perMessageDeflate: false,
  })
  let ready = false,
    last = Date.now()
  function send(msg: any) {
    if (ws.readyState === 1)
      ws.send(
        JSON.stringify({
          schema: 'agent-team.runner-message.v1',
          message_id: randomUUID(),
          ...msg,
        }),
      )
  }
  const pulse = setInterval(() => {
    if (Date.now() - last > 40000) return ws.terminate()
    if (ready) {
      runner.refresh()
      send({
        type: 'runner.heartbeat',
        boot_id: runner.boot_id,
        journal_id: runner.journal_id,
        last_receipt_seq: runner.seq,
      })
    }
  }, 10000)
  ws.on('pong', () => {
    last = Date.now()
  })
  const ping = setInterval(() => {
    if (ws.readyState === 1) ws.ping()
  }, 10000)
  ws.on('open', () =>
    send({
      type: 'runner.hello',
      protocol_version: 1,
      runner_version: '1.0.0',
      target_id,
      workspace_id,
      grant_id: workspace_id,
      policy_revision: 1,
      boot_id: runner.boot_id,
      os: {
        family:
          process.platform === 'win32'
            ? 'windows'
            : /microsoft/i.test(release())
              ? 'wsl'
              : process.platform,
        architecture: process.arch,
      },
      capabilities: runner.tools,
      matrix: {
        languages: runner.tools.includes('semantic.hover')
          ? ['ts', 'tsx', 'js', 'jsx']
          : [],
        semantic: runner.tools.includes('semantic.hover')
          ? semanticActions
          : [],
        browser: runner.tools.includes('browser.inspect') ? browserActions : [],
        argv: runner.tools.includes('terminal.start'),
        artifacts: runner.tools.includes('artifact.read'),
        integration: runner.tools.includes('git.integrate')
          ? integrationCapabilities()
          : null,
        sandbox: profile,
        files: runner.tools.includes('workspace.apply_patch')
          ? [
              'create',
              'modify',
              'delete',
              'rename',
              ...(process.platform === 'win32' ? [] : ['mode']),
              'asset-1MiB',
            ]
          : [],
      },

      versions: Object.fromEntries(runner.tools.map((k) => [k, '1'])),
      isolation_profiles:
        profile === 'restricted' && !runner.tools.includes('terminal.start')
          ? []
          : [profile],
      journal: { instance_id: runner.journal_id, last_receipt_seq: runner.seq },
    }),
  )
  ws.on('message', (buf) => {
    try {
      const m = JSON.parse(buf.toString())
      last = Date.now()
      check(m.schema === 'agent-team.runner-message.v1', 'protocol_error')
      if (!ready) {
        check(
          m.type === 'runner.welcome' &&
            m.protocol_version === 1 &&
            m.policy_revision === 1 &&
            m.connection_id,
          'protocol_error',
        )
        check(
          Number.isSafeInteger(m.last_receipt_seq) &&
            m.last_receipt_seq >= 0 &&
            m.last_receipt_seq <= runner.seq,
          'journal_mismatch',
        )
        if (c.pending === token) {
          c.token = token
          delete c.pending
          save(c)
        }
        if (Array.isArray(m.capabilities))
          runner.tools = runner.tools.filter((t) => m.capabilities.includes(t))
        for (const row of runner.db
          .prepare('select * from receipts where seq>? order by seq')
          .iterate(m.last_receipt_seq))
          send(runner.receipt(row))
        runner.emit = send
        ready = true
        failures = 0
        console.log('Runner connected', target_id, workspace_id, profile)
      } else if (
        m.type === 'operation.dispatch' &&
        validId(m.operation?.operation_id)
      ) {
        void runner.dispatch(m.operation).catch(() => {
          console.error('Journal error. Reconcile before resuming.')
          process.exit(2)
        })
      } else if (
        m.type === 'operation.withdraw' &&
        validId(m.operation?.operation_id)
      ) {
        // Existing receipts win. An absent operation acquires a durable refusal,
        // so late dispatch of the same immutable input cannot start it.
        runner.withdraw(m.operation)
      } else if (m.type === 'operation.query' && validId(m.operation_id))
        send(runner.query(m.operation_id))
      else if (
        m.type === 'receipt.ack' &&
        Number.isSafeInteger(m.receipt_seq) &&
        m.receipt_seq <= runner.seq
      )
        runner.run('update identity set ack=max(ack,?)', m.receipt_seq)
      else if (
        m.type === 'credential.rotate' &&
        typeof m.token === 'string' &&
        m.token.length >= 16
      ) {
        c.pending = m.token
        save(c)
        failures = -1
        ws.close()
      }
    } catch {
      ws.terminate()
    }
  })
  ws.on('error', () => ws.terminate())
  ws.on('close', () => {
    clearInterval(ping)
    clearInterval(pulse)
    failures++
    console.error('Runner disconnected. Reconnecting.')
    void sleep(Math.min(10000, 300 * Math.pow(2, failures))).then(connect)
  })
}
if (process.argv[2] === '--enroll-only') {
  runner.close()
  console.log('Enrolled', target_id, workspace_id)
} else connect()

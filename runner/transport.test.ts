import { test } from 'node:test'
import { once } from 'node:events'
import fs from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { WebSocketServer, type WebSocket } from 'ws'
import { digest } from './wire.ts'
import { hash } from './files.ts'
import { environment } from './process.ts'

test(
  'C01 C02 C03 outbound runner reconnects, replays receipts, rotates credentials, and suppresses duplicate command delivery',
  { timeout: 20000 },
  async (t) => {
    const dir = fs.mkdtempSync(join(tmpdir(), 'runner-ws-'))
    const root = join(dir, 'workspace'),
      home = join(dir, 'private')
    fs.mkdirSync(root)
    const server = new WebSocketServer({
      host: '127.0.0.1',
      port: 0,
      path: '/api/v1/runner/connect',
    })
    await once(server, 'listening')
    const port = (server.address() as any).port
    const token = randomUUID(),
      nextToken = randomUUID()
    const operation: any = {
      operation_id: randomUUID(),
      job_id: 'job',
      task_id: 'task',
      target_id: 'target',
      workspace_id: 'project',
      worktree_id: 'main',
      grant_id: 'project',
      policy_revision: 1,
      writer_generation: 1,
      catalog_digest: hash('test'),
      tool: 'terminal.start',
      tool_version: '1',
      arguments: {
        argv: [
          process.execPath,
          '-e',
          "require('fs').appendFileSync('marker','x');setTimeout(()=>{},700)",
        ],
      },
      timeout_seconds: 10,
      lease_expires_at: new Date(Date.now() + 60000).toISOString(),
    }
    operation.input_digest = digest(operation)
    function send(ws: WebSocket, type: string, payload: any) {
      ws.send(
        JSON.stringify({
          type,
          message_id: randomUUID(),
          schema: 'agent-team.runner-message.v1',
          ...payload,
        }),
      )
    }
    const welcome = {
      protocol_version: 1,
      connection_id: 'dev',
      last_receipt_seq: 0,
      policy_revision: 1,
    }
    let boot = '',
      journal = '',
      turn = 0,
      replayed = false
    const proof = new Promise<void>((resolve, reject) => {
      server.on('connection', (ws, req) => {
        const phase = ++turn
        ws.on('message', (data) => {
          try {
            const m = JSON.parse(data.toString())
            assert.equal(
              req.headers.authorization,
              'Bearer ' + (phase === 3 ? nextToken : token),
            )
            if (m.type === 'runner.hello') {
              boot ||= m.boot_id
              journal ||= m.journal.instance_id
              assert.equal(m.boot_id, boot)
              assert.equal(m.journal.instance_id, journal)
              assert.equal(m.journal.last_receipt_seq, phase === 1 ? 0 : 3)
              send(ws, 'runner.welcome', {
                ...welcome,
                last_receipt_seq: phase === 3 ? 3 : 0,
              })
              if (phase === 1) send(ws, 'operation.dispatch', { operation })
              if (phase === 3)
                send(ws, 'operation.query', {
                  operation_id: operation.operation_id,
                })
            } else if (m.type === 'operation.receipt') {
              if (phase === 1) {
                ws.terminate()
                return
              }
              if (m.state !== 'completed') return
              assert.equal(m.receipt_seq, 3)
              if (phase === 2 && !replayed) {
                replayed = true
                send(ws, 'operation.dispatch', { operation })
              } else if (phase === 2) {
                send(ws, 'receipt.ack', { receipt_seq: 3 })
                send(ws, 'credential.rotate', {
                  rotation_id: randomUUID(),
                  token: nextToken,
                })
              } else if (phase === 3) resolve()
            }
          } catch (e) {
            reject(e)
          }
        })
      })
    })
    const child = spawn(
      process.execPath,
      [fileURLToPath(new URL('./index.ts', import.meta.url))],
      {
        env: {
          ...environment(),
          RUNNER_ROOT: root,
          RUNNER_HOME: home,
          RUNNER_PROFILE: 'trusted-native',
          TEAM_URL: 'http://127.0.0.1:' + port,
          TARGET_ID: 'target',
          WORKSPACE_ID: 'project',
          RUNNER_TOKEN: token,
        },
        stdio: ['ignore', 'ignore', 'inherit'],
      },
    )
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill()
        await once(child, 'close')
      }
      server.close()
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
    })
    await proof
    assert.ok(replayed)
    assert.equal(fs.readFileSync(join(root, 'marker'), 'utf8'), 'x')
    assert.equal(
      JSON.parse(fs.readFileSync(join(home, 'identity.json'), 'utf8')).token,
      nextToken,
    )
  },
)

import { sealQualification } from '../catalog/qualification.ts'
import { test } from 'node:test'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import EmbeddedPostgres from 'embedded-postgres'
import { hash, digest, pack } from '../catalog/schema.ts'
import { binding } from '../catalog/qualification.ts'
import { brief } from '../catalog/index.ts'
import assert from 'node:assert/strict'

test('SC06 durable connector intent, MCP drop, cancel, restart reconciliation and owner closure', async (t) => {
  const dir = fs.mkdtempSync(join(tmpdir(), 'effect-'))
  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const port = (socket.address() as any).port
  socket.close()
  const password = randomUUID()
  const pg = new EmbeddedPostgres({
    databaseDir: join(dir, 'pg'),
    port,
    user: 'postgres',
    password,
    authMethod: 'scram-sha-256',
    autoRehydrateSymlinks: true,
    postgresFlags: ['-c', 'unix_socket_directories=', '-h', '127.0.0.1'],
    onLog() {},
    onError() {},
  })
  await pg.initialise()
  await pg.start()
  const disconnected: Promise<void>[] = []
  t.after(async () => {
    await store.pool.end()
    // Pool.end can resolve before the native client finishes its socket teardown.
    // Never issue a fast PostgreSQL shutdown while the service still owns sockets.
    await Promise.all(disconnected)
    // EmbeddedPostgres resolves stop on exit, before inherited pipes close.
    // On Windows use pg_ctl for this fixture only and wait for full teardown.
    if (process.platform === 'win32') {
      const cluster = pg as unknown as {process?: import('node:child_process').ChildProcess}
      const child = cluster.process
      assert.ok(child?.pid && child.spawnfile && child.exitCode === null)
      const data = join(dir, 'pg')
      assert.equal(Number(fs.readFileSync(join(data, 'postmaster.pid'), 'utf8').split('\n')[0]), child.pid)
      const closed = once(child, 'close')
      const {execFile} = await import('node:child_process')
      const {promisify} = await import('node:util')
      const {dirname} = await import('node:path')
      const ctl = join(dirname(child.spawnfile), 'pg_ctl.exe')
      await promisify(execFile)(ctl, ['stop','-D',data,'-m','fast','-w','-t','30'], {windowsHide:true,timeout:35000})
      const [code] = await closed
      // The library exit hook must never target a recycled PID.
      if (cluster.process === child) delete cluster.process
      assert.equal(code, 0)
      assert.equal(fs.existsSync(join(data, 'postmaster.pid')), false)
    } else {
      await pg.stop()
    }
    fs.rmSync(dir, { force: true, recursive: true })
  })
  process.env.CATALOG_SCOPE = JSON.stringify({
    os: process.platform,
    runtime: 'node24',
    tool_version: 'fixture',
    profile: 'synthetic',
    workflow: 'connector-test',
  })
  process.env.TEAM_HOME = dir
  process.env.DATABASE_URL =
    'postgres://postgres:' + password + '@127.0.0.1:' + port + '/postgres'
  const store = await import('../control/store.ts')
  const { dispatch, resolveConnector } = await import('../control/bridge.ts')
  const { catalog } = await import('../control/config.ts')
  store.pool.on('connect', (client) => {
    disconnected.push(
      new Promise<void>((resolve) => client.once('end', () => resolve())),
    )
  })
  await store.pool.query(fs.readFileSync('migrations/001.sql', 'utf8'))
  const db = store.pool
  db.prependListener('error', (e) => console.error(e.message))
  const script = join(dir, 'peer.mjs'),
    log = join(dir, 'calls')
  fs.writeFileSync(
    script,
    `import fs from 'node:fs'
 import {createInterface} from 'node:readline'
 for await(const line of createInterface({input:process.stdin})){
 const {id,method,params}=JSON.parse(line)
 if(id===undefined)continue
 let result
 if(method==='initialize')result={protocolVersion:params.protocolVersion,serverInfo:{name:'fixture',version:'1'},capabilities:{tools:{}}}
 else if(method==='tools/list')result={tools:[{name:'effect',inputSchema:{type:'object'}}]}
 else if(method==='tools/call'){
 fs.appendFileSync(process.argv[2],params._meta['agent-team/operation-id']+'\\n')
 if(params.arguments.drop)process.exit(1)
 if(params.arguments.wait)continue
 result={content:[{type:'text',text:'ok'}]}
 }
 console.log(JSON.stringify({jsonrpc:'2.0',id,result}))
 }`,
  )
  const p = pack({
    id: 'test-effect',
    kind: 'mcp',
    runtime: 'node24',
    placement: 'qml',
    network: 'none',
    os: [process.platform as 'linux'],
    roles: ['backend'],
    notice: 'fixture',
    license: 'private',
    revision: 'builtin-v1',
    artifacts: ['value'],
    source: 'synthetic',
    resources: [],
    scripts: [],
    tools: ['effect'],
    keywords: [],
  })
  const imported = catalog.import(catalog.stage(p, 'Synthetic peer receipt'))
  const qualified = catalog.qualify(
    imported.digest,
    p.id,
    sealQualification(
      {
        ...binding(p, brief(p)),
        scope: catalog.target,
        evaluator: 'synthetic',
        evaluator_version: '1',
        run_id: 'fixture',
        receipt_digest: digest('fixture'),
        result: 'PASS',
        canary: 'PASS',
        effects: 'PASS',
        valid_until: new Date(Date.now() + 600000).toISOString(),
      },
      {
        behavior: digest('behavior'),
        canary: digest('canary'),
        effects: digest('effects'),
      },
    ),
  )
  const d = catalog.activate(qualified, [p.id])
  fs.writeFileSync(
    join(catalog.dir, p.id + '-' + d.slice(7) + '.grant.json'),
    JSON.stringify({
      enabled: true,
      tools: p.tools,
      catalog_digest: d,
      manifest_digest: digest(brief(p)),
      command: process.execPath,
      executable_digest: hash(fs.readFileSync(process.execPath)),
      args: [script, log],
      files: [{ path: script, sha256: hash(fs.readFileSync(script)) }],
    }),
  )
  const task = { task_id: 't', attempt: 0, role: 'backend' }
  await db.query("insert into targets(id,workspace) values('x','w')")
  await db.query(
    "insert into jobs(id,target,workspace,state,revision,generation,data) values('j','x','w','executing',1,1,$1)",
    [
      {
        job_id: 'j',
        tasks: [task],
        target_id: 'x',
        workspace_id: 'w',
        catalog_digest: d,
        model_policy_id: 'local-only',
      },
    ],
  )
  const call = (slot: string, args: any, signal?: AbortSignal) =>
    dispatch(
      'j',
      task,
      slot,
      'connector.call',
      { package_id: p.id, name: 'effect', arguments: args },
      'main',
      signal,
    )
  await assert.rejects(
    dispatch('j', task, 'bad', 'connector.call', {
      package_id: p.id,
      name: 'unauthorized',
      arguments: {},
    }),
  )
  assert.equal((await call('ok', {})).response.content[0].text, 'ok')
  await call('ok', {})
  for (const slot of ['drop', 'wait']) {
    const args = { [slot]: true },
      ctrl = new AbortController()
    const pending = assert.rejects(
      call(slot, args, ctrl.signal),
      /CONNECTOR_failed/,
    )
    let id = ''
    for (let n = 0; n < 100; n++) {
      const r = (
        await db.query('select * from operations where slot=$1', [slot])
      ).rows[0]
      if (r && fs.readFileSync(log, 'utf8').includes(r.id)) ctrl.abort()
      if (r?.outcome === 'outcome_unknown') {
        id = r.id
        break
      }
      await sleep(50)
    }
    assert.ok(id)
    // Model a lost result across a restart with only the admitted durable intent.
    await db.query('update operations set outcome=null where id=$1', [id])
    const replay = assert.rejects(call(slot, args), /CONNECTOR_failed/)
    await sleep(200)
    await store.tx((c) => resolveConnector(c, 'j', id, hash('reviewed')))
    await Promise.all([pending, replay])
    assert.equal(fs.readFileSync(log, 'utf8').split(id).length, 2)
  }
  assert.equal(fs.readFileSync(log, 'utf8').trim().split('\n').length, 3)
})

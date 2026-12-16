import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { digest, type Op } from './wire.ts'
import { check, hash, read, inside, safe } from './files.ts'

export const validId = (v: any) =>
  typeof v === 'string' && /^[a-zA-Z0-9_-]{1,150}$/.test(v)
export const mutation = new Set([
  'workspace.apply_patch',
  'git.worktree.create',
  'git.integrate',
  'terminal.start',
  'script.run',
  'mcp.call',
  'semantic.hover',
  'browser.inspect',
])
export type Binding = {
  target_id: string
  workspace_id: string
  root: string
  home: string
  profile: string
  enrolled?: boolean
}
export function fingerprint(path: string) {
  const { dev, ino } = fs.statSync(path)
  return hash(JSON.stringify([fs.realpathSync.native(path), dev, ino]))
}
export const errorName = (e: any) =>
  /^[a-z_]{1,64}$/.test(e?.message) ? e.message : (e?.code ?? 'tool_failure')
export class Journal {
  db: DatabaseSync
  binding: Binding
  boot_id = randomUUID()
  journal_id: string
  emit: (r: any) => void = () => {}
  constructor(b: Binding) {
    this.binding = b
    check(
      !inside(b.home, b.root) && !inside(b.root, b.home),
      'home_workspace_overlap',
    )
    this.db = new DatabaseSync(join(b.home, 'journal.db'))
    this.db.exec(
      'PRAGMA locking_mode=EXCLUSIVE; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;',
    )
    check(
      this.one('PRAGMA user_version').user_version <= 2,
      'migration_required',
    )
    this.db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS identity(id TEXT PRIMARY KEY,binding TEXT,ack INTEGER);
      CREATE TABLE IF NOT EXISTS boots(id TEXT PRIMARY KEY,time INTEGER);
      CREATE TABLE IF NOT EXISTS trees(id TEXT PRIMARY KEY,path TEXT,proof TEXT,base TEXT,job TEXT);
      CREATE TABLE IF NOT EXISTS fences(tree TEXT PRIMARY KEY,generation INTEGER,job TEXT);
      CREATE TABLE IF NOT EXISTS operations(id TEXT PRIMARY KEY,digest TEXT,tree TEXT,job TEXT,task TEXT,tool TEXT,state TEXT,write_flag INTEGER);
      CREATE TABLE IF NOT EXISTS receipts(seq INTEGER PRIMARY KEY AUTOINCREMENT,op TEXT,boot TEXT,state TEXT,body TEXT,time INTEGER);
      CREATE INDEX IF NOT EXISTS by_op ON receipts(op,seq);
      CREATE TABLE IF NOT EXISTS processes(id TEXT PRIMARY KEY,op TEXT UNIQUE,tree TEXT,job TEXT,worker INTEGER,birth TEXT,pid INTEGER,start_identity TEXT,state TEXT,detail TEXT);
      CREATE TABLE IF NOT EXISTS job_catalog(job TEXT PRIMARY KEY, digest TEXT);
      CREATE TABLE IF NOT EXISTS effect_scope(op TEXT PRIMARY KEY, deadline TEXT, catalog_digest TEXT, effect_class TEXT, generation INTEGER, grant_digest TEXT);
      CREATE TABLE IF NOT EXISTS preimages(op TEXT,path TEXT,kind TEXT,bytes BLOB,mode INTEGER,newmode INTEGER,PRIMARY KEY(op,path));
      CREATE TABLE IF NOT EXISTS changes(op TEXT,path TEXT,base TEXT,digest TEXT,applied INTEGER,PRIMARY KEY(op,path));
      CREATE TABLE IF NOT EXISTS artifacts(id TEXT PRIMARY KEY,job TEXT,meta TEXT,bytes BLOB);
      PRAGMA user_version=2;
      COMMIT;
    `)
    const binding = JSON.stringify([
      b.target_id,
      b.workspace_id,
      fingerprint(b.root),
      b.profile,
      process.env.RUNNER_TOOLS,
      process.env.RUNNER_ORIGINS,
    ])
    this.tx(() => {
      if (!this.one('select id from identity')) {
        this.run('insert into identity values(?,?,0)', randomUUID(), binding)
        this.run(
          'insert into trees values(?,?,?,?,?)',
          'main',
          b.root,
          fingerprint(b.root),
          null,
          null,
        )
      }
      this.run('insert into boots values(?,?)', this.boot_id, Date.now())
    })
    const identity = this.one('select * from identity')
    check(identity.binding === binding, 'grant_changed')
    this.journal_id = identity.id
    for (const o of this.all(
      "select * from operations where state in ('accepted','started')",
    )) {
      const changes = this.inspect(o.id, o.tree)
      const process = this.one('select id from processes where op=?', o.id)
      this.record(
        o.id,
        o.write_flag ? 'outcome_unknown' : 'interrupted',
        { changes, process_id: process?.id },
        'runner_restart',
      )
    }
  }
  one(sql: string, ...args: any[]): any {
    return this.db.prepare(sql).get(...args)
  }
  all(sql: string, ...args: any[]): any[] {
    return this.db.prepare(sql).all(...args)
  }
  run(sql: string, ...args: any[]) {
    return this.db.prepare(sql).run(...args)
  }
  tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const r = fn()
      this.db.exec('COMMIT')
      return r
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }
  inspect(id: string, tree: string) {
    return this.all(
      'select c.*,p.kind,p.mode,p.newmode from changes c left join preimages p on c.op=p.op and c.path=p.path where c.op=? order by c.path',
      id,
    ).map((row) => {
      try {
        const current = read(this.tree(tree), row.path).digest
        const observedMode =
          fs.statSync(safe(this.tree(tree), row.path)).mode & 0o777
        const modeMatches =
          process.platform === 'win32' ||
          row.newmode == null ||
          row.newmode === observedMode
        return {
          ...row,
          current,
          observedMode,
          matched: current === row.digest && modeMatches,
        }
      } catch {
        let absent = false
        try {
          absent = !fs.lstatSync(safe(this.tree(tree), row.path, true), {
            throwIfNoEntry: false,
          })
        } catch {}
        return {
          ...row,
          current: null,
          matched: row.digest === 'deleted' && absent,
        }
      }
    })
  }
  tree(id: string, job?: string): string {
    const row = this.one('select * from trees where id=?', id)
    check(
      row &&
        (!job || id === 'main' || row.job === job) &&
        fingerprint(row.path) === row.proof,
      'unknown_worktree',
    )
    return row.path
  }
  artifact(id: string, mime: string, bytes: Buffer) {
    const row = this.one('select * from operations where id=?', id)
    const meta = {
      id: randomUUID(),
      job_id: row.job,
      task_id: row.task,
      operation_id: id,
      worktree_id: row.tree,
      workspace_id: this.binding.workspace_id,
      target_id: this.binding.target_id,
      mime,
      size: bytes.length,
      digest: hash(bytes),
      created_at: new Date().toISOString(),
    }
    this.run(
      'insert into artifacts values(?,?,?,?)',
      meta.id,
      row.job,
      JSON.stringify(meta),
      bytes,
    )
    return meta
  }
  get seq(): number {
    return this.one('select coalesce(max(seq),0) n from receipts').n
  }
  receipt(r: any) {
    return {
      type: 'operation.receipt',
      operation_id: r.op,
      receipt_seq: r.seq,
      journal_id: this.journal_id,
      boot_id: r.boot,
      state: r.state,
      created_at: new Date(r.time).toISOString(),
      ...JSON.parse(r.body),
    }
  }
  query(id: string) {
    const row = this.one(
      'select * from receipts where op=? order by seq desc limit 1',
      id,
    )
    return row
      ? this.receipt(row)
      : {
          type: 'operation.receipt',
          operation_id: id,
          receipt_seq: 0,
          state: 'outcome_unknown',
          error: 'missing_receipt',
        }
  }
  record(id: string, state: string, result?: any, error?: string) {
    let body = JSON.stringify({ result, error })
    for (const secret of [
      process.env.RUNNER_TOKEN,
      process.env.ENROLLMENT_SECRET,
      process.env.OWNER_TOKEN,
    ]) {
      if (secret && secret.length >= 8)
        body = body.replaceAll(secret, '[redacted]')
    }
    if (Buffer.byteLength(body) > 65536) {
      const artifact = this.artifact(id, 'application/json', Buffer.from(body))
      body = JSON.stringify({ result: { truncated: true, artifact }, error })
    }
    this.run('update operations set state=? where id=?', state, id)
    this.run(
      'insert into receipts(op,boot,state,body,time) values(?,?,?,?,?)',
      id,
      this.boot_id,
      state,
      body,
      Date.now(),
    )
    return this.query(id)
  }
  blocked(tree: string) {
    return (
      this.one(
        "select id from operations where tree=? and write_flag=1 and state in ('accepted','started','outcome_unknown')",
        tree,
      ) ||
      this.one(
        "select id from processes where tree=? and state in ('running','outcome_unknown')",
        tree,
      )
    )
  }
  admit(op: Op, tools: string[]) {
    const b = this.binding,
      id = op.operation_id
    check(validId(id), 'invalid_operation')
    check(
      op.target_id === b.target_id &&
        op.workspace_id === b.workspace_id &&
        op.grant_id === b.workspace_id &&
        op.policy_revision === 1,
      'invalid_grant',
    )
    check(op.input_digest === digest(op), 'invalid_digest')
    const existing = this.one('select digest from operations where id=?', id)
    if (existing) {
      check(existing.digest === op.input_digest, 'operation_conflict')
      this.emit(this.query(id))
      return false
    }
    const write = mutation.has(op.tool)
    const receipt = this.tx(() => {
      this.run(
        'insert into operations values(?,?,?,?,?,?,?,?)',
        id,
        op.input_digest,
        op.worktree_id,
        op.job_id,
        op.task_id,
        op.tool,
        'not_accepted',
        +write,
      )
      try {
        check(
          validId(op.job_id) && validId(op.task_id) && validId(op.worktree_id),
          'invalid_identity',
        )
        check(tools.includes(op.tool) && op.tool_version === '1', 'tool_denied')
        check(
          Number.isFinite(op.timeout_seconds) &&
            op.timeout_seconds > 0 &&
            op.timeout_seconds <= 86400,
          'invalid_timeout',
        )
        check(Date.parse(op.lease_expires_at) > Date.now(), 'lease_expired')
        check(
          typeof op.catalog_digest === 'string' &&
            /^sha256:[a-f0-9]{64}$/.test(op.catalog_digest),
          'invalid_catalog',
        )
        check(
          op.arguments &&
            typeof op.arguments === 'object' &&
            !Array.isArray(op.arguments),
          'invalid_arguments',
        )
        for (const key of [
          'target_id',
          'workspace_id',
          'worktree_id',
          'grant_id',
          'writer_generation',
          'policy_revision',
        ])
          check(!(key in op.arguments), 'identity_override')
        this.tree(op.worktree_id, op.job_id)
        const bound = this.one(
          'select digest from job_catalog where job=?',
          op.job_id,
        )
        check(!bound || bound.digest === op.catalog_digest, 'catalog_changed')
        if (write) {
          const g = op.writer_generation,
            prev = this.one('select * from fences where tree=?', op.worktree_id)
          check(
            Number.isSafeInteger(g) &&
              g > 0 &&
              (!prev ||
                prev.generation < g ||
                (prev.generation === g && prev.job === op.job_id)),
            'stale_writer',
          )
          check(!this.blocked(op.worktree_id), 'writer_busy')
          this.run(
            'insert or replace into fences values(?,?,?)',
            op.worktree_id,
            g,
            op.job_id,
          )
        }
      } catch (e) {
        return this.record(id, 'not_accepted', undefined, errorName(e))
      }
      this.run(
        'insert or ignore into job_catalog values(?,?)',
        op.job_id,
        op.catalog_digest,
      )
      this.run(
        'insert into effect_scope values(?,?,?,?,?,?)',
        id,
        op.lease_expires_at,
        op.catalog_digest,
        write ? 'potential_mutation' : 'read',
        op.writer_generation ?? null,
        null,
      )
      return this.record(id, 'accepted')
    })
    this.emit(receipt)
    return receipt.state === 'accepted'
  }
  close() {
    this.db.close()
  }
}

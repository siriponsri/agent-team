import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  check,
  list,
  read,
  patch,
  safe,
  preimage,
  preflight,
  PatchConflict,
  hash,
  type Change,
} from './files.ts'
import { environment, identity, launch, restricted } from './process.ts'
import {
  browser,
  canHover,
  collect,
  diff,
  git,
  hover,
  origins,
  status,
} from './tools.ts'
import {
  Journal,
  errorName,
  fingerprint,
  validId,
  type Binding,
} from './journal.ts'
import type { Op } from './wire.ts'

const chunkSize = 32768
function chunk(bytes: Buffer, cursor = 0) {
  check(
    Number.isSafeInteger(cursor) && cursor >= 0 && cursor <= bytes.length,
    'invalid_cursor',
  )
  const part = bytes.subarray(cursor, cursor + chunkSize)
  return {
    part,
    next: cursor + part.length,
    eof: cursor + part.length === bytes.length,
  }
}
export class Runner extends Journal {
  tools = [
    'workspace.read',
    'workspace.list',
    'workspace.search',
    'workspace.stat',
    'artifact.read',
  ]
  constructor(b: Binding) {
    super(b)
    if (b.profile === 'trusted-native') {
      this.tools.push('workspace.apply_patch', 'script.run', 'mcp.call')
      if (spawnSync('git', ['--version'], { env: environment() }).status === 0)
        this.tools.push(
          'git.status',
          'git.diff',
          'git.worktree.create',
          'git.integrate',
        )
      if (canHover()) this.tools.push('semantic.hover')
      if (
        origins().length &&
        process.env.CHROMIUM_PATH &&
        fs.existsSync(process.env.CHROMIUM_PATH) &&
        spawnSync(process.env.CHROMIUM_PATH, ['--version'], {
          env: environment(),
          timeout: 3000,
        }).status === 0
      )
        this.tools.push('browser.inspect')
    }
    if (
      b.profile === 'trusted-native' ||
      (b.profile === 'restricted' && restricted())
    )
      this.tools.push(
        'terminal.start',
        'terminal.status',
        'terminal.output',
        'terminal.cancel',
      )
    if (process.env.RUNNER_TOOLS)
      this.tools = this.tools.filter((t) =>
        process.env.RUNNER_TOOLS!.split(',').includes(t),
      )
  }
  poll(id: string): any {
    const row = this.one('select * from processes where id=?', id)
    if (row.detail) return JSON.parse(row.detail)
    const dir = join(this.binding.home, id)
    const meta = (name: string) =>
      JSON.parse(fs.readFileSync(join(dir, name), 'utf8'))
    const has = (name: string) => fs.existsSync(join(dir, name))
    if (!row.pid && has('started')) {
      const { pid, birth } = meta('started')
      this.run(
        'update processes set pid=?,start_identity=? where id=?',
        pid,
        birth,
        id,
      )
    }
    if (has('done')) {
      const outcome = meta('done')
      return this.tx(() => {
        const artifact = this.artifact(
          row.op,
          'text/plain',
          fs.readFileSync(join(dir, 'output')),
        )
        const detail = { process_id: id, ...outcome, artifact }
        this.run(
          'update processes set state=?,detail=? where id=?',
          outcome.state,
          JSON.stringify(detail),
          id,
        )
        return detail
      })
    }
    let live = !!row.worker && row.birth && identity(row.worker) === row.birth
    if (!row.birth && row.worker) {
      // On hosts without /proc, the detached supervisor updates a private heartbeat.
      // A reused OS PID is never accepted as evidence of ownership.
      const heartbeat = fs.statSync(join(dir, 'pulse'), {
        throwIfNoEntry: false,
      })
      live = !!heartbeat && Date.now() - heartbeat.mtimeMs < 5000
    }
    const state = live ? 'running' : 'outcome_unknown'
    this.run('update processes set state=? where id=?', state, id)
    return { process_id: id, state, exit_code: null }
  }
  refresh() {
    for (const p of this.all('select id from processes where detail is null'))
      this.poll(p.id)
  }
  private active = new Map<string, AbortController>()
  withdraw(op: Op) {
    this.admit(op, [])
    this.active.get(op.operation_id)?.abort()
  }
  async dispatch(op: Op) {
    const id = op.operation_id
    try {
      this.refresh()
      if (!this.admit(op, this.tools)) return
    } catch (e) {
      this.emit({
        type: 'operation.receipt',
        operation_id: id,
        receipt_seq: 0,
        state: 'not_accepted',
        error: errorName(e),
      })
      return
    }
    let result
    try {
      result = await this.execute(op)
    } catch (e) {
      const changes = this.inspect(id, op.worktree_id)
      const unknown =
        (e instanceof Error && e.message === 'browser_effect_unresolved') ||
        changes.some((c) => c.applied || c.matched) ||
        !!this.one('select id from processes where op=?', id)
      this.emit(
        this.tx(() =>
          this.record(
            id,
            unknown ? 'outcome_unknown' : 'failed',
            {
              changes,
              ...(e instanceof PatchConflict ? { conflict: e.detail } : {}),
            },
            errorName(e),
          ),
        ),
      )
      return
    }
    this.emit(this.tx(() => this.record(id, 'completed', result)))
  }
  private async execute(op: Op): Promise<any> {
    const a = op.arguments,
      t = op.worktree_id,
      job = op.job_id,
      id = op.operation_id
    const root = this.tree(t, job),
      home = this.binding.home
    const apply = (changes: Change[]) => {
      check(
        a.dry_run === undefined || typeof a.dry_run === 'boolean',
        'invalid_dry_run',
      )
      return patch(
        root,
        changes,
        (c, d, done) => {
          if (!done) {
            const old = c.expected_digest ? preimage(root, c.path) : null
            if (
              old &&
              (hash(old.bytes) !== c.expected_digest ||
                (c.expected_mode !== undefined && old.mode !== c.expected_mode))
            )
              throw new PatchConflict(c, hash(old.bytes), old.mode)
            this.run(
              'insert into preimages values(?,?,?,?,?,?)',
              id,
              c.path,
              c.kind ?? 'modify',
              old?.bytes ?? null,
              old?.mode ?? null,
              c.kind === 'delete' ? null : (c.mode ?? old?.mode ?? 0o644),
            )
          }
          this.run(
            'insert or replace into changes values(?,?,?,?,?)',
            id,
            c.path,
            c.expected_digest,
            d,
            +done,
          )
        },
        a.dry_run,
      )
    }
    switch (op.tool) {
      case 'workspace.list':
        return list(root, a.path)
      case 'workspace.read':
        return read(root, a.path, a.offset)
      case 'workspace.stat': {
        if (fs.statSync(safe(root, a.path)).isDirectory())
          return { type: 'directory' }
        const { content, ...rest } = read(root, a.path)
        return rest
      }
      case 'workspace.search':
        check(typeof a.query === 'string', 'invalid_query')
        return list(root, a.path, a.query)
      case 'workspace.apply_patch':
        return apply(a.changes)
      case 'git.status':
        return {
          ...status(root),
          capabilities: preflight(root, a.requirements),
        }
      case 'git.diff':
        return diff(root, a.base)
      case 'git.worktree.create': {
        check(
          t === 'main' &&
            validId(a.id) &&
            !this.one('select id from trees where id=?', a.id),
          'invalid_worktree',
        )
        preflight(root, a.requirements)
        const { dirty, head } = status(root)
        check(head === a.base, 'base_changed')
        const path = join(home, 'tree-' + randomUUID())
        git(root, 'worktree', 'add', '--detach', path, head)
        this.run(
          'insert into trees values(?,?,?,?,?)',
          a.id,
          path,
          fingerprint(path),
          head,
          job,
        )
        return { id: a.id, base: head, dirty }
      }
      case 'git.integrate': {
        check(
          t === 'main' &&
            Array.isArray(a.ids) &&
            a.ids.length > 0 &&
            a.base === status(root).head,
          'base_changed',
        )
        const changes = a.ids.flatMap((tree: string) => {
          check(
            tree !== 'main' &&
              !this.blocked(tree) &&
              this.one('select base from trees where id=?', tree)?.base ===
                a.base,
            'source_conflict',
          )
          return collect(this.tree(tree, job), a.base)
        })
        return changes.length
          ? apply(changes)
          : a.dry_run
            ? { dry_run: true, changed: [], planned: [] }
            : { changed: [] }
      }
      case 'script.run':
      case 'mcp.call':
      case 'terminal.start': {
        const helper = op.tool !== 'terminal.start'
        const cache = join(home, 'cache')
        const file = join(home, 'helper-' + randomUUID())
        if (helper) {
          const controller = new AbortController()
          this.active.set(id, controller)
          try {
            const { invoke } = await import('../catalog/runner.ts')
            const bound =
              this.binding.enrolled ||
              fs.existsSync(join(home, 'journal.bound')) ||
              fs.existsSync(join(home, 'identity.json'))
            const scope = bound
              ? (await import('./grant.ts')).checkScope(
                  this.binding,
                  a.manifest,
                  op.catalog_digest,
                )
              : undefined
            const { grantDigest } = (await invoke(
              op.tool,
              a,
              root,
              cache,
              op.catalog_digest,
              environment(),
              { id, validateOnly: true },
            )) as any
            check(
              !controller.signal.aborted &&
                Date.parse(op.lease_expires_at) > Date.now(),
              'withdrawn',
            )
            this.run(
              'update effect_scope set grant_digest=? where op=?',
              scope ?? grantDigest,
              id,
            )
            fs.writeFileSync(
              file,
              JSON.stringify({
                tool: op.tool,
                args: a,
                cache,
                digest: op.catalog_digest,
                id,
                grant: grantDigest,
                target: bound ? this.binding : undefined,
                scope,
              }),
              { flag: 'wx', mode: 0o600 },
            )
          } catch (e) {
            this.active.delete(id)
            throw e
          }
        }

        const pid = randomUUID()
        this.run(
          'insert into processes(id,op,tree,job,state) values(?,?,?,?,?)',
          pid,
          id,
          t,
          job,
          'running',
        )
        try {
          const worker = launch(
            join(home, pid),
            root,
            helper
              ? {
                  argv: [
                    process.execPath,
                    fileURLToPath(new URL('./helper.ts', import.meta.url)),
                    file,
                  ],
                }
              : a,
            helper ? Math.min(op.timeout_seconds, 20) : op.timeout_seconds,
            this.binding.profile,
          )
          this.run(
            'update processes set worker=?,birth=? where id=?',
            worker.pid ?? null,
            worker.birth,
            pid,
          )
        } catch (e) {
          if (!fs.existsSync(join(home, pid)))
            this.run('delete from processes where id=?', pid)
          throw e
        }
        const handle = { process_id: pid, state: 'running' }
        this.emit(this.tx(() => this.record(id, 'started', handle)))
        if (!helper) return handle
        try {
          for (;;) {
            const state = this.poll(pid)
            if (state.state === 'completed') {
              const response = JSON.parse(
                fs.readFileSync(file + '.result', 'utf8'),
              )
              return { ...response, process_id: pid }
            }
            check(state.state === 'running', 'helper_effect_unresolved')
            if (this.active.get(id)?.signal.aborted)
              fs.writeFileSync(join(home, pid, 'cancel'), '1')
            await sleep(100)
          }
        } finally {
          this.active.delete(id)
          fs.rmSync(file, { force: true })
          fs.rmSync(file + '.result', { force: true })
        }
      }
      case 'terminal.status':
      case 'terminal.output':
      case 'terminal.cancel': {
        const p = a.process_id
        check(
          validId(p) &&
            this.one(
              'select id from processes where id=? and job=? and tree=?',
              p,
              job,
              t,
            ),
          'unknown_process',
        )
        const dir = join(home, p)
        if (op.tool === 'terminal.output') {
          const bytes = fs.readFileSync(join(dir, 'output'))
          const cursor = a.cursor ?? 0
          const { next, eof } = chunk(bytes, cursor)
          let end = next
          if (!eof) while (end > cursor && (bytes[end]! & 0xc0) === 0x80) end--
          return {
            output: bytes.subarray(cursor, end).toString(),
            next: end,
            eof,
          }
        }
        if (op.tool === 'terminal.cancel' && this.poll(p).state === 'running') {
          fs.writeFileSync(join(dir, 'cancel'), '1')
          for (let i = 0; i < 50 && this.poll(p).state === 'running'; i++)
            await sleep(100)
        }
        return this.poll(p)
      }
      case 'browser.inspect': {
        const token = new AbortController()
        this.active.set(id, token)
        const tracePath = join(home, randomUUID() + '.zip')
        const deadline = AbortSignal.any([
          token.signal,
          AbortSignal.timeout(
            Math.floor(Math.min(op.timeout_seconds, 60) * 1000),
          ),
        ])
        try {
          const { bytes, ...report } = await browser(
            a.url,
            a.steps,
            deadline,
            tracePath,
          )
          deadline.throwIfAborted()
          check(fs.statSync(tracePath).size <= 16777216, 'trace_limit')
          return {
            ...report,
            artifact: this.artifact(id, 'image/png', bytes),
            trace: this.artifact(
              id,
              'application/zip',
              fs.readFileSync(tracePath),
            ),
          }
        } catch (e: any) {
          if (deadline.aborted || e.name === 'TimeoutError')
            throw Error('browser_effect_unresolved')
          throw e
        } finally {
          this.active.delete(id)
          fs.rmSync(tracePath, { force: true })
        }
      }
      case 'semantic.hover':
        return hover(root, a)
      case 'artifact.read': {
        const row = this.one(
          'select bytes from artifacts where id=? and job=?',
          a.id,
          job,
        )
        check(row, 'artifact_missing')
        const { part, next, eof } = chunk(Buffer.from(row.bytes), a.cursor)
        return { base64: part.toString('base64'), next, eof }
      }
      default:
        throw Error('tool_denied')
    }
  }
}

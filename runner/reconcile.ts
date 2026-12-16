// Offline operator-only reconciliation. This command never launches a tool or kills a PID.
import fs from 'node:fs'
import { join } from 'node:path'
import { Runner } from './engine.ts'
import { check, patch, payload, type Change } from './files.ts'
import { identity } from './process.ts'

export function inspect(r: Runner) {
  r.refresh()
  return r
    .all(
      `SELECT o.id, o.tree, o.job, o.tool, o.state, p.id AS process_id,
    p.worker, p.birth, p.pid, p.start_identity, p.state AS process_state
    FROM operations o LEFT JOIN processes p ON p.op=o.id
    WHERE o.state IN ('outcome_unknown','interrupted') OR p.state IN ('outcome_unknown','running')`,
    )
    .map((row) => ({ ...row, changes: r.inspect(row.id, row.tree) }))
}
export function resolve(r: Runner, id: string, attestation: string) {
  const row = inspect(r).find((x) => x.id === id)
  check(
    row && attestation === '--verified-stopped-and-files-reviewed',
    'verification_required',
  )
  check(row.process_state !== 'running', 'writer_busy')
  if (row.process_state === 'outcome_unknown') {
    for (const [pid, birth] of [
      [row.worker, row.birth],
      [row.pid, row.start_identity],
    ]) {
      if (!pid) continue
      let present = true
      try {
        process.kill(pid, 0)
      } catch (e: any) {
        if (e.code === 'ESRCH') present = false
      }
      check(
        !present || (birth && identity(pid) && identity(pid) !== birth),
        'process_unresolved',
      )
    }
  }
  r.tx(() => {
    if (row.process_state === 'outcome_unknown') {
      const result = {
        state: 'failed',
        process_id: row.process_id,
        exit_code: null,
        reason: 'operator_confirmed_stopped',
      }
      r.run(
        "update processes set state='failed',detail=? where id=?",
        JSON.stringify(result),
        row.process_id,
      )
    }
    if (row.state !== 'completed')
      r.record(
        id,
        'failed',
        { changes: row.changes, process_id: row.process_id },
        'operator_closed_unresolved',
      )
  })
}
export function restoreSubset(r: Runner, id: string) {
  const entry = inspect(r).find((x) => x.id === id)
  check(
    entry &&
      ['git.integrate', 'workspace.apply_patch'].includes(entry.tool) &&
      !entry.process_id,
    'not_patch',
  )
  const tree = r.tree(entry.tree)
  const changes: Change[] = entry.changes
    .filter((x: any) => x.matched && x.applied === 1)
    .map((x: any) => {
      const old = r.one(
        'select bytes from preimages where op=? and path=?',
        id,
        x.path,
      )
      check(old, 'preimage_missing')
      const expected_digest = x.digest === 'deleted' ? null : x.digest
      return old.bytes === null
        ? {
            kind: 'delete',
            path: x.path,
            expected_digest,
            expected_mode:
              process.platform === 'win32'
                ? undefined
                : (x.newmode ?? undefined),
          }
        : {
            path: x.path,
            expected_digest,
            mode: process.platform === 'win32' ? undefined : x.mode,
            expected_mode:
              process.platform !== 'win32' && expected_digest
                ? (x.newmode ?? x.mode)
                : undefined,
            ...payload(x.path, Buffer.from(old.bytes)),
          }
    })
  if (changes.length)
    patch(tree, changes, (c, d, applied) => {
      if (applied)
        r.run('update changes set applied=0 where op=? and path=?', id, c.path)
    })
  return inspect(r)
}
if (import.meta.main) {
  const env = process.env
  const home = fs.realpathSync.native(env.RUNNER_HOME!),
    root = fs.realpathSync.native(env.RUNNER_ROOT!)
  check(fs.existsSync(join(home, 'journal.db')), 'journal_missing')
  const { target_id, workspace_id } = JSON.parse(
    fs.readFileSync(join(home, 'identity.json'), 'utf8'),
  )
  const r = new Runner({
    target_id,
    workspace_id,
    root,
    home,
    profile: env.RUNNER_PROFILE ?? 'read-only',
  })
  try {
    if (process.argv[3] === '--restore-matched-only')
      restoreSubset(r, process.argv[2]!)
    else if (process.argv[2]) resolve(r, process.argv[2], process.argv[3]!)
    console.log(JSON.stringify(inspect(r), null, 2))
  } finally {
    r.close()
  }
}

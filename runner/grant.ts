// Local owner authority. No tool dispatch can bind or replace a device grant.
import {
  readFileSync,
  writeFileSync,
  renameSync,
  lstatSync,
  realpathSync,
  existsSync,
} from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { release } from 'node:os'
import { brief } from '../catalog/index.ts'
import { digest, hash, key, checksum, validate } from '../catalog/schema.ts'
import { eligible, evidence } from '../catalog/qualification.ts'
import { fingerprint, type Binding } from './journal.ts'
import { check } from './files.ts'

function device(b: Binding) {
  const machine =
    process.platform === 'win32'
      ? execFileSync(
          join(process.env.SystemRoot!, 'System32', 'reg.exe'),
          [
            'query',
            'HKLM\\SOFTWARE\\Microsoft\\Cryptography',
            '/v',
            'MachineGuid',
          ],
          { encoding: 'utf8' },
        ).trim()
      : readFileSync('/etc/machine-id', 'utf8').trim()
  check(machine.length >= 16, 'machine_identity_required')
  const enrolled = JSON.parse(
    readFileSync(join(b.home, 'identity.json'), 'utf8'),
  )
  check(
    enrolled.target_id === b.target_id &&
      enrolled.workspace_id === b.workspace_id,
    'target_changed',
  )
  return digest([
    machine,
    release(),
    process.platform,
    process.arch,
    process.version,
    b.target_id,
    b.workspace_id,
    b.profile,
    fingerprint(b.root),
    readFileSync(join(b.home, 'journal.bound'), 'utf8').trim(),
  ])
}
function paths(b: Binding, pkg: string, catalog: string) {
  const cache = join(b.home, 'cache')
  check(realpathSync.native(cache) === cache, 'cache_changed')
  const stem = join(
    cache,
    key.parse(pkg) + '-' + checksum.parse(catalog).slice(7),
  )
  return { grant: stem + '.grant.json', scope: stem + '.scope.json' }
}
function regular(path: string) {
  const st = lstatSync(path)
  check(st.isFile() && st.nlink === 1, 'unsafe_grant')
  return readFileSync(path)
}
function write(path: string, data: unknown) {
  const temp = path + '.' + randomUUID()
  writeFileSync(temp, JSON.stringify(data), {
    mode: 0o600,
    flag: 'wx',
    flush: true,
  })
  renameSync(temp, path)
}
export function bind(b: Binding, pkg: string, catalog: string, snapshot: any) {
  const { grant, scope } = paths(b, pkg, catalog)
  check(!existsSync(scope), 'grant_already_bound_or_revoked')
  check(
    digest(snapshot) === catalog && snapshot.ids.includes(pkg),
    'snapshot_changed',
  )
  const p = validate(snapshot.packages.find((x: any) => x.id === pkg))
  const proof = evidence.parse(snapshot.proofs[p.digest])
  const manifest = brief(p),
    bytes = regular(grant),
    g = JSON.parse(bytes.toString())
  check(
    b.profile === 'trusted-native' &&
      p.placement === 'runner' &&
      p.network === 'none' &&
      eligible(p, manifest, proof, {
        ...proof.scope,
        os: process.platform as 'linux',
      }) &&
      g.enabled === true &&
      g.catalog_digest === catalog &&
      g.manifest_digest === digest(manifest),
    'qualification_mismatch',
  )
  const record = { device: device(b), proof, grant: hash(bytes), enabled: true }
  writeFileSync(scope, JSON.stringify(record), {
    flag: 'wx',
    mode: 0o600,
    flush: true,
  })
  return digest(record)
}
export function revoke(b: Binding, pkg: string, catalog: string) {
  const { scope } = paths(b, pkg, catalog)
  write(scope, { enabled: false, revoked_at: new Date().toISOString() })
}
export function checkScope(b: Binding, manifest: any, catalog: string) {
  const { scope, grant } = paths(b, manifest.id, catalog)
  check(existsSync(scope), 'device_grant_required')
  const record = JSON.parse(regular(scope).toString())
  check(record.enabled === true, 'grant_revoked')
  const proof = evidence.parse(record.proof)
  check(
    proof.manifest_digest === digest(manifest) &&
      record.grant === hash(regular(grant)) &&
      Date.parse(proof.valid_until) > Date.now() &&
      device(b) === record.device,
    'device_grant_changed',
  )
  return digest(record)
}
if (import.meta.main) {
  const home = realpathSync.native(process.env.RUNNER_HOME!)
  const { target_id, workspace_id } = JSON.parse(
    readFileSync(join(home, 'identity.json'), 'utf8'),
  )
  const [action, id, catalog, file] = process.argv.slice(2)
  const b = {
    home,
    target_id,
    workspace_id,
    root: realpathSync.native(process.env.RUNNER_ROOT!),
    profile: process.env.RUNNER_PROFILE || 'read-only',
  }
  if (action === 'bind')
    console.log(bind(b, id, catalog, JSON.parse(regular(file).toString())))
  else if (action === 'revoke') revoke(b, id, catalog)
  else
    throw Error(
      'Use bind PACKAGE_ID CATALOG_DIGEST SNAPSHOT_PATH or revoke PACKAGE_ID CATALOG_DIGEST',
    )
}

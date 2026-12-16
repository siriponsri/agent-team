import { invoke } from '../catalog/runner.ts'
import { readFileSync, writeFileSync } from 'node:fs'
import { environment } from './process.ts'
const file = process.argv[2]!
const { tool, args, cache, digest, id, grant, target, scope } = JSON.parse(
  readFileSync(file, 'utf8'),
)
if (target) {
  const { checkScope } = await import('./grant.ts')
  if (checkScope(target, args.manifest, digest) !== scope)
    throw Error('device_grant_changed')
}
const result = await invoke(
  tool,
  args,
  process.cwd(),
  cache,
  digest,
  environment(),
  { id, grant },
)
writeFileSync(file + '.result', JSON.stringify(result), {
  mode: 0o600,
  flush: true,
})

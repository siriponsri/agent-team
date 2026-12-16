import { createHash } from 'node:crypto'
export type Op = {
  operation_id: string
  job_id: string
  task_id: string
  target_id: string
  workspace_id: string
  worktree_id: string
  grant_id: string
  policy_revision: number
  writer_generation: number
  catalog_digest: string
  tool: string
  tool_version: string
  arguments: Record<string, any>
  timeout_seconds: number
  lease_expires_at: string
  input_digest: string
}
function canonical(value: any): any {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, canonical(value[k])]),
    )
  return value
}
export function digest({ input_digest, ...op }: Record<string, any>) {
  return (
    'sha256:' +
    createHash('sha256')
      .update(JSON.stringify(canonical(op)))
      .digest('hex')
  )
}

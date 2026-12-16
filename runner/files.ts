import * as fs from 'node:fs'
import { join, relative, isAbsolute, win32, dirname, basename } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'

export const hash = (data: string | Buffer) =>
  'sha256:' + createHash('sha256').update(data).digest('hex')
export function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}
export const inside = (root: string, p: string) => {
  const r = relative(root, p)
  return !isAbsolute(r) && r !== '..' && !/^\.\.[\\/]/.test(r)
}
const linux = process.platform === 'linux'
const deny =
  /^(?:\.git|\.env(?:\..*)?|\.npmrc|\.ssh|\.aws|\.gnupg|id_rsa|.*\.(?:key|p12|pem)|con|prn|aux|nul|com\d|lpt\d)$/i
export function safe(root: string, path: string, create = false) {
  check(
    typeof path === 'string' &&
      path.length > 0 &&
      !win32.isAbsolute(path) &&
      !/[\x00-\x1f:]/.test(path),
    'path_rejected',
  )
  let current = root
  for (const part of path.split(/[\\/]/)) {
    if (part === '.' || !part) continue
    check(
      !deny.test(part) &&
        !/[. ]$/.test(part) &&
        !/^(?:con|prn|aux|nul|com\d|lpt\d)\./i.test(part),
      'path_rejected',
    )
    current = join(current, part)
    const stat = fs.lstatSync(current, { throwIfNoEntry: false })
    check(create || stat, 'path_missing')
    check(
      !stat?.isSymbolicLink() &&
        (!stat || inside(root, fs.realpathSync.native(current))),
      'path_escape',
    )
  }
  return current
}
function withFile<T>(
  root: string,
  p: string,
  fn: (fd: number, s: fs.Stats) => T,
) {
  const fd = fs.openSync(
    safe(root, p),
    fs.constants.O_RDONLY |
      (fs.constants.O_NOFOLLOW || 0) |
      (fs.constants.O_NONBLOCK || 0),
  )
  try {
    const s = fs.fstatSync(fd)
    check(s.isFile() && s.nlink === 1, 'unsafe_file')
    if (linux)
      check(
        inside(root, fs.realpathSync.native('/proc/self/fd/' + fd)),
        'path_escape',
      )
    else {
      const verify = fs.statSync(safe(root, p))
      check(verify.dev === s.dev && verify.ino === s.ino, 'path_changed')
    }
    return fn(fd, s)
  } finally {
    fs.closeSync(fd)
  }
}
export function read(root: string, p: string, offset = 0, limit = 49152) {
  check(Number.isSafeInteger(offset) && offset >= 0, 'invalid_cursor')
  return withFile(root, p, (fd, s) => {
    check(s.size <= 16 * 1024 * 1024, 'file_too_large')
    const bytes = fs.readFileSync(fd),
      chunk = bytes.subarray(offset, offset + limit)
    const binary = chunk.includes(0),
      digest = hash(bytes)
    return {
      path: p,
      type: 'file',
      size: bytes.length,
      digest,
      version: digest,
      binary,
      content: binary ? undefined : chunk.toString(),
      next: offset + chunk.length < bytes.length ? offset + chunk.length : null,
    }
  })
}
export function list(root: string, p = '.', query?: string) {
  const queue = [safe(root, p)],
    rows: object[] = []
  check(
    query === undefined || (typeof query === 'string' && query.length > 0),
    'invalid_query',
  )
  let budget = 2000,
    size = 0
  while (queue.length && budget > 0) {
    const dir = queue.shift()!
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      if (--budget < 0 || rows.length >= 200 || size > 44000)
        return { results: rows, truncated: true }
      if (d.isSymbolicLink() || deny.test(d.name) || d.name === 'node_modules')
        continue
      const path = relative(root, join(dir, d.name)).replaceAll('\\', '/')
      if (query === undefined) {
        rows.push({ path, type: d.isDirectory() ? 'directory' : 'file' })
        size += path.length
        continue
      }
      if (d.isDirectory()) {
        queue.push(safe(root, path))
        continue
      }
      if (!d.isFile() || fs.statSync(safe(root, path)).size > 512 * 1024)
        continue
      const lines = read(root, path, 0, 512 * 1024).content?.split('\n') ?? []
      for (const [i, line] of lines.entries())
        if (line.includes(query)) {
          rows.push({ path, line: i + 1, text: line.slice(0, 300) })
          size += Buffer.byteLength(line.slice(0, 300)) + path.length + 64
          if (rows.length >= 200 || size > 44000)
            return { results: rows, truncated: true }
        }
    }
  }
  return { results: rows, truncated: queue.length > 0 }
}

export type Change = {
  path: string
  expected_digest: string | null
  content?: string
  base64?: string
  kind?: 'create' | 'modify' | 'delete' | 'mode' | 'rename'
  mode?: number
  expected_mode?: number
  to?: string
  source?: string
}
export function preimage(root: string, path: string) {
  return withFile(root, path, (fd, s) => {
    check(s.size <= 1048576, 'asset_too_large')
    return { bytes: fs.readFileSync(fd), mode: s.mode & 0o777 }
  })
}
export function payload(path: string, b: Buffer) {
  check(b.length <= 1048576, 'asset_too_large')
  if (!b.includes(0) && Buffer.from(b.toString()).equals(b))
    return { content: b.toString() }
  check(/\.(png|jpe?g|webp|woff2)$/i.test(path), 'unsupported_asset')
  return { base64: b.toString('base64') }
}
export function integrationCapabilities(
  platform: NodeJS.Platform = process.platform,
) {
  return {
    strategy: 'staged-journal',
    max_changes: 100,
    max_bytes: 1048576,
    binary: ['png', 'jpg', 'jpeg', 'webp', 'woff2'],
    executable_mode: platform !== 'win32',
    case_only: platform === 'linux' ? 'requires-sensitive-volume' : 'reject',
    alternate: 'owner-reviewed-delivery',
  }
}
export function preflight(
  root: string,
  input: any = {},
  platform: NodeJS.Platform = process.platform,
) {
  const cap = integrationCapabilities(platform)
  check(
    input &&
      typeof input === 'object' &&
      !Array.isArray(input) &&
      Object.keys(input).every((k) =>
        ['paths', 'binary_paths', 'max_bytes', 'executable_mode'].includes(k),
      ),
    'invalid_requirements',
  )
  const {
    paths = [],
    binary_paths = [],
    executable_mode = false,
    max_bytes = 0,
  } = input
  check(
    Array.isArray(paths) &&
      Array.isArray(binary_paths) &&
      typeof executable_mode === 'boolean' &&
      Number.isSafeInteger(max_bytes) &&
      max_bytes >= 0,
    'invalid_requirements',
  )
  check(!executable_mode || cap.executable_mode, 'requires_posix_modes')
  check(max_bytes <= cap.max_bytes, 'asset_too_large')
  check(
    binary_paths.every(
      (p: string) =>
        typeof p === 'string' && /\.(png|jpe?g|webp|woff2)$/i.test(p),
    ),
    'unsupported_asset',
  )
  const names = new Set<string>()
  for (const path of new Set<string>([...paths, ...binary_paths])) {
    const dest = safe(root, path, true)
    check(dest !== root, 'invalid_change')
    const key = cap.case_only === 'reject' ? dest.toLowerCase() : dest
    check(!names.has(key), 'case_alias_requires_linux')
    names.add(key)
  }
  check(names.size <= cap.max_changes, 'invalid_changes')
  return cap
}
export class PatchConflict extends Error {
  detail: {
    path: string
    expected_digest: string | null
    observed_digest: string | null
    expected_mode?: number
    observed_mode?: number
  }
  constructor(
    c: Change,
    observed_digest: string | null,
    observed_mode?: number,
  ) {
    super(
      c.expected_digest !== observed_digest
        ? 'version_conflict'
        : 'mode_conflict',
    )
    this.detail = {
      path: c.path,
      expected_digest: c.expected_digest,
      observed_digest,
      expected_mode: c.expected_mode,
      observed_mode,
    }
  }
}
export function patch(
  root: string,
  changes: Change[],
  receipt: (c: Change, digest: string, applied: boolean) => void,
  dryRun = false,
) {
  check(
    Array.isArray(changes) && changes.length > 0 && changes.length <= 100,
    'invalid_changes',
  )
  preflight(root, {
    paths: changes.flatMap((c) =>
      c.kind === 'rename' ? [c.path, c.to] : [c.path],
    ),
    executable_mode: changes.some((c) => c.kind === 'mode' || c.mode === 493),
  })
  changes = changes.flatMap((c): Change[] => {
    const kind = c.kind ?? (c.expected_digest === null ? 'create' : 'modify')
    check(
      ['create', 'modify', 'delete', 'mode', 'rename'].includes(kind) &&
        (kind === 'create') === (c.expected_digest === null),
      'invalid_change',
    )
    check(c.mode === undefined || [420, 493].includes(c.mode), 'invalid_mode')
    if (kind === 'rename' || kind === 'mode') {
      const { bytes, mode } = preimage(root, c.path)
      if (kind === 'mode') {
        check(c.mode !== undefined, 'invalid_mode')
        return [{ ...c, ...payload(c.path, bytes) }]
      }
      check(typeof c.to === 'string' && c.to !== c.path, 'invalid_destination')
      return [
        {
          path: c.to,
          source: c.path,
          kind: 'create',
          expected_digest: null,
          mode: c.mode ?? (process.platform === 'win32' ? undefined : mode),
          ...payload(c.to, bytes),
        },
        { ...c, kind: 'delete' },
      ]
    }
    return [{ ...c, kind }]
  })
  const seen = new Set<string>()
  function verify(c: Change) {
    const path = safe(root, c.path, true)
    check(path !== root, 'invalid_change')
    const old = fs.existsSync(path) ? preimage(root, c.path) : null
    const observed = old ? hash(old.bytes) : null
    if (
      c.expected_digest !== observed ||
      (c.expected_mode !== undefined && old?.mode !== c.expected_mode)
    )
      throw new PatchConflict(c, observed, old?.mode)
    if (old) payload(c.path, old.bytes)
    return path
  }
  const plan = changes.map((c) => {
    const dest = verify(c),
      key = process.platform === 'win32' ? dest.toLowerCase() : dest
    check(!seen.has(key), 'duplicate_path')
    seen.add(key)
    let bytes: Buffer
    if (c.kind === 'delete') bytes = Buffer.alloc(0)
    else if (c.base64 !== undefined) {
      check(
        typeof c.base64 === 'string' &&
          c.content === undefined &&
          /\.(png|jpe?g|webp|woff2)$/i.test(c.path),
        'unsupported_asset',
      )
      bytes = Buffer.from(c.base64, 'base64')
      check(bytes.toString('base64') === c.base64, 'invalid_base64')
    } else {
      check(
        typeof c.content === 'string' && !c.content.includes('\0'),
        'invalid_content',
      )
      bytes = Buffer.from(c.content)
    }
    check(bytes.length <= 1048576, 'asset_too_large')
    return {
      c,
      dest,
      bytes,
      digest: c.kind === 'delete' ? 'deleted' : hash(bytes),
    }
  })
  if (dryRun)
    return {
      dry_run: true,
      changed: [],
      planned: plan.map(({ c, digest }) => ({
        path: c.path,
        kind: c.kind,
        before: c.expected_digest,
        digest,
        mode: c.mode,
        source: c.source,
        to: c.to,
      })),
    }
  const staged: { tmp: string; to: string; fd?: number }[] = []
  try {
    for (const { c, digest } of plan) receipt(c, digest, false)
    for (const { c, dest, bytes } of plan) {
      const dir = dirname(dest)
      // Pin each existing parent before creating the next component on Linux.
      if (linux) {
        let cursor = root
        for (const segment of relative(root, dir).split('/').filter(Boolean)) {
          const descriptor = fs.openSync(
            cursor,
            fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW,
          )
          try {
            const base = '/proc/self/fd/' + descriptor
            check(fs.realpathSync.native(base) === cursor, 'path_changed')
            const child = join(base, segment)
            if (!fs.existsSync(child)) fs.mkdirSync(child)
            check(!fs.lstatSync(child).isSymbolicLink(), 'path_escape')
          } finally {
            fs.closeSync(descriptor)
          }
          cursor = join(cursor, segment)
        }
      } else {
        verify(c)
        fs.mkdirSync(dir, { recursive: true })
      }
      verify(c)
      const fd = linux
        ? fs.openSync(dir, fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW)
        : undefined
      const base = fd === undefined ? dir : '/proc/self/fd/' + fd
      const tmp = join(base, '.agent-stage-' + randomUUID())
      staged.push({ tmp, to: join(base, basename(dest)), fd })
      check(inside(root, fs.realpathSync.native(base)), 'path_escape')
      fs.writeFileSync(tmp, bytes, {
        flag: 'wx',
        flush: true,
        mode: 0o600,
      })
      fs.chmodSync(
        tmp,
        c.mode ?? (c.expected_digest ? fs.statSync(dest).mode & 0o777 : 0o644),
      )
    }
    for (const [i, { c, digest }] of plan.entries()) {
      const { tmp, to, fd } = staged[i]!
      verify(c)
      check(
        fs.realpathSync.native(dirname(tmp)) === dirname(plan[i]!.dest),
        'path_escape',
      )
      if (c.kind === 'delete') fs.unlinkSync(to)
      else if (c.expected_digest === null) {
        fs.linkSync(tmp, to)
        fs.unlinkSync(tmp)
      } else fs.renameSync(tmp, to)
      if (fd !== undefined) fs.fsyncSync(fd)
      receipt(c, digest, true)
    }
    return {
      changed: plan.map(({ c, digest }) => ({
        path: c.path,
        before: c.expected_digest,
        kind: c.kind,
        mode: c.mode,
        source: c.source,
        to: c.to,
        digest,
      })),
    }
  } finally {
    for (const { tmp, fd } of staged) {
      try {
        fs.unlinkSync(tmp)
      } catch {}
      if (fd !== undefined) fs.closeSync(fd)
    }
  }
}

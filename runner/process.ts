import fs from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import { check, safe } from './files.ts'

export const windows = process.platform === 'win32'
export const environment = () =>
  Object.fromEntries(
    [
      'PATH',
      'SystemRoot',
      'WINDIR',
      'PATHEXT',
      'COMSPEC',
      'TMP',
      'TEMP',
      'LANG',
      'LC_ALL',
      'USERPROFILE',
      'HOME',
      'LOCALAPPDATA',
      'APPDATA',
      'ProgramFiles',
    ].flatMap((k) => (process.env[k] ? [[k, process.env[k]!]] : [])),
  ) as Record<string, string>
export function redact(text: string) {
  return text
    .replace(
      /(bearer\s+|(?:api[_-]?key|password|secret|token)\s*[:=]\s*)[^\s,;]+/gi,
      '$1[redacted]',
    )
    .replace(/(?:gh[pousr]_|sk-)[a-zA-Z0-9_-]{12,}/g, '[redacted]')
}
const isolation = [
  '--unshare-all',
  '--die-with-parent',
  '--ro-bind',
  '/usr',
  '/usr',
  '--symlink',
  'usr/lib',
  'lib',
  '--symlink',
  'usr/lib64',
  'lib64',
  '--symlink',
  'usr/bin',
  'bin',
  '--proc',
  '/proc',
  '--dev',
  '/dev',
  '--tmpfs',
  '/tmp',
  '--clearenv',
  '--setenv',
  'PATH',
  '/usr/bin:/bin',
  '--setenv',
  'HOME',
  '/tmp',
]
export const restricted = () =>
  process.platform === 'linux' &&
  spawnSync('/usr/bin/bwrap', [...isolation, '--', '/bin/true'], {
    timeout: 5000,
  }).status === 0
export function identity(pid: number) {
  try {
    const proc = fs
      .readFileSync('/proc/' + pid + '/stat', 'utf8')
      .split(') ')
      .at(-1)!
      .split(' ')
    if (proc[0] === 'Z') return null
    return (
      fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim() +
      '/' +
      proc[19]
    )
  } catch {
    return null
  }
}
function atomic(path: string, data: object) {
  fs.writeFileSync(path + '.tmp', JSON.stringify(data), {
    flush: true,
    mode: 0o600,
  })
  fs.renameSync(path + '.tmp', path)
}
export function launch(
  dir: string,
  root: string,
  args: any,
  seconds: number,
  profile: string,
) {
  const cwd = safe(root, args.cwd_relative ?? '.')
  check(
    fs.statSync(cwd).isDirectory() &&
      ['project-tests', 'default'].includes(
        args.environment_profile ?? 'default',
      ),
    'environment_rejected',
  )
  let argv = args.argv
  check(
    Array.isArray(argv) &&
      argv.length > 0 &&
      argv.length < 512 &&
      argv.every((s: unknown) => typeof s === 'string' && !s.includes('\0')),
    'invalid_argv',
  )
  if (profile === 'restricted') {
    argv = [
      '/usr/bin/bwrap',
      ...isolation,
      '--bind',
      root,
      '/work',
      '--chdir',
      join('/work', relative(root, cwd)),
      '--',
      ...argv,
    ]
  }
  fs.mkdirSync(dir, { mode: 0o700 })
  fs.writeFileSync(join(dir, 'output'), '')
  if (process.platform !== 'linux') fs.writeFileSync(join(dir, 'pulse'), '1')
  const worker = spawn(
    process.execPath,
    [fileURLToPath(import.meta.url), 'supervise', dir],
    {
      detached: true,
      env: environment(),
      stdio: ['pipe', 'ignore', 'ignore'],
      windowsHide: true,
    },
  )
  worker.on('error', () => {})
  worker.stdin.on('error', () => {})
  worker.stdin.end(JSON.stringify({ argv, cwd, seconds }))
  worker.unref()
  return { pid: worker.pid, birth: worker.pid ? identity(worker.pid) : null }
}
function activeGroup(pid: number) {
  if (process.platform === 'linux') {
    return fs.readdirSync('/proc').some((n) => {
      if (!/^\d+$/.test(n)) return false
      try {
        const proc = fs
          .readFileSync('/proc/' + n + '/stat', 'utf8')
          .split(') ')
          .at(-1)!
          .split(' ')
        return proc[0] !== 'Z' && Number(proc[2]) === pid
      } catch {
        return false
      }
    })
  }
  try {
    process.kill(-pid, 0)
    return true
  } catch {
    return false
  }
}
async function supervise(dir: string) {
  let input = ''
  for await (const data of process.stdin) input += data
  const { argv, cwd, seconds } = JSON.parse(input)
  const child = spawn(argv[0], argv.slice(1), {
    cwd,
    env: environment(),
    detached: !windows,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const start = Date.now(),
    cap = 16 * 1024 * 1024
  let stop = '',
    confirmed = true,
    bytes = 0,
    truncated = false
  child.on('error', () => {})
  if (child.pid)
    atomic(join(dir, 'started'), {
      pid: child.pid,
      birth: identity(child.pid),
      start,
    })
  function append(s: string) {
    if (bytes >= cap) {
      if (s) truncated = true
      return
    }
    const b = Buffer.from(redact(s))
    if (bytes + b.length > cap) truncated = true
    fs.appendFileSync(join(dir, 'output'), b.subarray(0, cap - bytes))
    bytes += b.length
  }
  for (const stream of [child.stdout, child.stderr]) {
    let tail = ''
    stream.setEncoding('utf8')
    stream.on('data', (s: string) => {
      tail += s
      const end = tail.lastIndexOf('\n') + 1
      if (end) {
        append(tail.slice(0, end))
        tail = tail.slice(end)
      }
      if (tail.length > 131072) {
        append(tail)
        tail = ''
      }
    })
    stream.on('end', () => append(tail))
  }
  function kill() {
    if (!child.pid) return
    if (windows) {
      confirmed =
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
          windowsHide: true,
          timeout: 5000,
        }).status === 0
    } else {
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch (e: any) {
        if (e.code !== 'ESRCH') confirmed = false
      }
    }
  }
  const heartbeat =
    process.platform === 'linux'
      ? undefined
      : setInterval(() => fs.writeFileSync(join(dir, 'pulse'), '1'), 1000)
  const poll = setInterval(() => {
    if (stop) return
    if (fs.existsSync(join(dir, 'cancel'))) stop = 'cancelled'
    else if (Date.now() - start >= seconds * 1000) stop = 'timeout'
    if (stop) kill()
  }, 100)
  let exit_code: number | null = null,
    signal: string | null = null
  try {
    ;[exit_code, signal] = await once(child, 'close')
  } catch (e: any) {
    append('Spawn failed ' + e.code)
  }
  clearInterval(poll)
  clearInterval(heartbeat)
  if (child.pid && !windows && activeGroup(child.pid)) {
    kill()
    await new Promise((r) => setTimeout(r, 150))
    confirmed = confirmed && !activeGroup(child.pid)
  }
  const state = !confirmed
    ? 'outcome_unknown'
    : stop === 'cancelled'
      ? 'cancelled'
      : exit_code === 0 && !stop
        ? 'completed'
        : 'failed'
  atomic(join(dir, 'done'), {
    state,
    exit_code,
    signal,
    stop,
    truncated,
    end: Date.now(),
  })
}
if (import.meta.main && process.argv[2] === 'supervise')
  await supervise(process.argv[3]!)

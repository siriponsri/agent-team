import { spawn, spawnSync } from 'node:child_process'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { join, relative } from 'node:path'
import { existsSync } from 'node:fs'
import {
  check,
  hash,
  read,
  safe,
  type Change,
  preimage,
  payload,
} from './files.ts'
import { environment } from './process.ts'

export function git(root: string, ...args: string[]) {
  const r = spawnSync(
    'git',
    [
      '--no-optional-locks',
      '-c',
      'core.fsmonitor=false',
      '-c',
      'core.hooksPath=' + (process.platform === 'win32' ? 'NUL' : '/dev/null'),
      '-c',
      'core.quotePath=false',
      ...args,
    ],
    {
      cwd: root,
      env: { ...environment(), GIT_TERMINAL_PROMPT: '0' },
      maxBuffer: 4 * 1024 * 1024,
      timeout: 30000,
    },
  )
  check(r.status === 0, 'git_failed_' + args[0])
  return r.stdout
}
export function status(root: string) {
  const status = git(root, 'status', '--porcelain=v1').toString()
  return {
    status: status.slice(0, 40000),
    dirty: !!status,
    head: git(root, 'rev-parse', 'HEAD').toString().trim(),
    branch: git(root, 'branch', '--show-current').toString().trim(),
  }
}
const untracked = (root: string) =>
  git(root, 'ls-files', '--others', '--exclude-standard', '-z')
    .toString()
    .split('\0')
    .filter(Boolean)
export function diff(root: string, base = 'HEAD') {
  check(base === 'HEAD' || /^[a-f0-9]{40,64}$/.test(base), 'invalid_base')
  let text = git(
    root,
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    base,
    '--',
  ).toString()
  for (const name of untracked(root)) {
    check(Buffer.byteLength(text) <= 8 * 1024 * 1024, 'diff_budget_exceeded')
    try {
      const { content, next, digest, size } = read(
        root,
        name,
        0,
        8 * 1024 * 1024,
      )
      text +=
        '\n--- /dev/null\n+++ b/' +
        name +
        '\n' +
        (content === undefined
          ? 'Binary file sha256=' + digest + ' bytes=' + size
          : content
              .split('\n')
              .map((x) => '+' + x)
              .join('\n')) +
        (next ? '\n[truncated]' : '')
    } catch {
      text += '\n[unavailable]'
    }
  }
  check(Buffer.byteLength(text) <= 8 * 1024 * 1024, 'diff_budget_exceeded')
  return {
    diff: text,
    truncated: text.includes('[truncated]') || text.includes('[unavailable]'),
  }
}
export function collect(root: string, base: string): Change[] {
  const tracked = git(
    root,
    'diff',
    '--no-renames',
    '--name-only',
    '-z',
    base,
    '--',
  )
    .toString()
    .split('\0')
    .filter(Boolean)
  const paths = [...new Set([...tracked, ...untracked(root)])]
  check(paths.length <= 100, 'invalid_changes')
  const changes = paths
    .map((path): Change => {
      const meta = git(
        root,
        '--literal-pathspecs',
        'ls-tree',
        '-z',
        base,
        '--',
        path,
      ).toString()
      if (meta) {
        check(/^100(?:644|755) blob /.test(meta), 'unsupported_entry')
        check(
          Number(git(root, 'cat-file', '-s', base + ':' + path).toString()) <=
            1048576,
          'asset_too_large',
        )
      }
      const old = meta ? git(root, 'show', base + ':' + path) : null
      if (old) check(old.length <= 1048576, 'asset_too_large')
      const expected_digest = old ? hash(old) : null
      const expected_mode =
        old && process.platform !== 'win32'
          ? meta.startsWith('100755')
            ? 493
            : 420
          : undefined
      if (!existsSync(safe(root, path, true)))
        return { path, expected_digest, expected_mode, kind: 'delete' }
      const { bytes, mode } = preimage(root, path)
      const permissions = mode & 0o111 ? 493 : 420
      return {
        path,
        expected_digest,
        expected_mode,
        mode: permissions,
        kind: !old
          ? 'create'
          : expected_digest === hash(bytes)
            ? 'mode'
            : 'modify',
        ...payload(path, bytes),
      }
    })
    .sort((a, b) => Number(a.kind === 'delete') - Number(b.kind === 'delete'))
  // A move is identifiable by content only if neither side is ambiguous.
  const created = changes
    .filter((c) => c.kind === 'create')
    .map((c) => ({
      c,
      digest: hash(
        c.base64 === undefined ? c.content! : Buffer.from(c.base64, 'base64'),
      ),
    }))
  const removed = changes.filter((c) => c.kind === 'delete')
  for (const old of removed) {
    const peers = created.filter((x) => x.digest === old.expected_digest)
    if (
      peers.length !== 1 ||
      removed.filter((c) => c.expected_digest === old.expected_digest)
        .length !== 1
    )
      continue
    const next = peers[0]!.c
    old.to = next.path
    next.source = old.path
  }
  return changes
}

const bin = (file: string) =>
  fileURLToPath(new URL('../node_modules/' + file, import.meta.url))
const lsp = bin('typescript-language-server/lib/cli.mjs'),
  ts = bin('tsserver6/lib/tsserver.js')
export const canHover = () => existsSync(lsp) && existsSync(ts)
export const semanticActions = [
  'hover',
  'definition',
  'references',
  'rename',
  'diagnostics',
]
export async function hover(
  root: string,
  { path, line = 0, character = 0, action = 'hover', newName }: any,
) {
  check(semanticActions.includes(action), 'unsupported_semantic_action')
  if (action === 'rename')
    check(
      typeof newName === 'string' &&
        /^[a-zA-Z_$][a-zA-Z0-9_$]{0,127}$/.test(newName),
      'invalid_identifier',
    )
  check(/\.[jt]sx?$/.test(path), 'unsupported_language')
  const entry = read(root, path, 0, 1024 * 1024)
  check(
    !entry.binary &&
      !entry.next &&
      Number.isInteger(line) &&
      Number.isInteger(character) &&
      character >= 0 &&
      line >= 0,
    'invalid_hover',
  )
  const uri = pathToFileURL(safe(root, path)).href
  if (action === 'diagnostics') {
    const result = spawnSync(
      process.execPath,
      [
        '--max-old-space-size=384',
        fileURLToPath(new URL('./diagnostics.ts', import.meta.url)),
        path,
      ],
      { cwd: root, env: environment(), timeout: 20000, maxBuffer: 1024 * 1024 },
    )
    check(result.status === 0, 'diagnostics_failed')
    return JSON.parse(result.stdout.toString())
  }
  const scoped = (uri: string) => {
    const local = relative(root, fileURLToPath(uri))
    safe(root, local)
    return local.replaceAll('\\', '/')
  }
  const child = spawn(process.execPath, [lsp, '--stdio'], {
    cwd: root,
    env: environment(),
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  try {
    return await new Promise<any>((resolve, reject) => {
      let pending: Buffer = Buffer.alloc(0)
      const timeout = setTimeout(() => {
        child.kill()
        reject(Error('lsp_timeout'))
      }, 20000)
      child.stdin.on('error', reject)
      child.on('error', reject)
      child.on('close', () => {
        clearTimeout(timeout)
        reject(Error('lsp_closed'))
      })
      function send(method: string, params: object, id?: number) {
        const s = JSON.stringify({ jsonrpc: '2.0', id, method, params })
        child.stdin.write(
          'Content-Length: ' + Buffer.byteLength(s) + '\r\n\r\n' + s,
        )
      }
      child.stdout.on('data', (chunk) => {
        pending = Buffer.concat([pending, chunk])
        try {
          while (pending.length) {
            const i = pending.indexOf('\r\n\r\n')
            if (i < 0) return
            const size = Number(
              pending
                .subarray(0, i)
                .toString()
                .match(/Content-Length:\s*(\d+)/i)?.[1],
            )
            check(
              Number.isInteger(size) && size <= 2 ** 22,
              'invalid_lsp_frame',
            )
            if (pending.length < i + 4 + size) return
            const msg = JSON.parse(
              pending.subarray(i + 4, i + 4 + size).toString(),
            )
            pending = pending.subarray(i + 4 + size)
            if (msg.error) throw Error('lsp_error')
            if (msg.id === 1) {
              send('initialized', {})
              send('textDocument/didOpen', {
                textDocument: {
                  uri,
                  languageId:
                    (path.match(/\.jsx?$/) ? 'javascript' : 'typescript') +
                    (path.endsWith('x') ? 'react' : ''),
                  version: 1,
                  text: entry.content,
                },
              })
              send(
                'textDocument/' + action,
                {
                  textDocument: { uri },
                  position: { line, character },
                  ...(action === 'rename'
                    ? { newName }
                    : action === 'references'
                      ? { context: { includeDeclaration: true } }
                      : {}),
                },
                2,
              )
            }
            if (msg.id === 2) {
              let result: any
              if (action === 'hover') result = { hover: msg.result }
              else if (action === 'rename') {
                check(msg.result?.changes, 'rename_unavailable')
                result = {
                  preview: true,
                  edits: Object.entries(msg.result.changes).map(
                    ([uri, edits]) => ({ path: scoped(uri), edits }),
                  ),
                }
              } else {
                const locations = msg.result ? [msg.result].flat() : []
                result = {
                  [action]: locations.map((loc: any) => ({
                    path: scoped(loc.uri),
                    range: loc.range,
                  })),
                }
              }
              check(
                Buffer.byteLength(JSON.stringify(result)) <= 131072,
                'semantic_result_limit',
              )
              resolve(result)
            }
          }
        } catch (e) {
          reject(e)
        }
      })
      send(
        'initialize',
        {
          processId: process.pid,
          rootUri: pathToFileURL(root).href,
          capabilities: {},
          initializationOptions: {
            tsserver: { path: ts },
            disableAutomaticTypingAcquisition: true,
          },
        },
        1,
      )
    })
  } finally {
    child.kill()
  }
}
export function origins() {
  return (process.env.RUNNER_ORIGINS || '')
    .split(',')
    .filter((o) => /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(o))
}
export const browserActions = [
  'fill',
  'click',
  'expect',
  'check',
  'select',
  'press',
  'expectValue',
  'goto',
  'reload',
  'trace',
  'screenshot',
]
export async function browser(
  url: string,
  steps: any[] = [],
  signal?: AbortSignal,
  tracePath?: string,
) {
  const allowed = (s: string) => {
    const u = new URL(s)
    return !u.username && !u.password && origins().includes(u.origin)
  }
  check(allowed(url), 'preview_denied')
  check(Array.isArray(steps) && steps.length <= 30, 'invalid_steps')
  const { chromium } = await import('playwright')
  const b = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    env: environment(),
  })
  const cancel = () => {
    void b.close().catch(() => {})
  }
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    signal?.throwIfAborted()
    const context = await b.newContext({
      serviceWorkers: 'block',
      acceptDownloads: false,
    })
    let blocked = false
    await context.route('**/*', async (r) => {
      if (!allowed(r.request().url())) {
        blocked = true
        return r.abort().catch(() => {})
      }
      try {
        const response = await r.fetch({ maxRedirects: 0, timeout: 8000 })
        const dest = response.headers()['location']
        if (
          (dest && response.status() >= 300 && response.status() < 400) ||
          /attachment/i.test(response.headers()['content-disposition'] || '')
        ) {
          blocked = true
          return r.abort().catch(() => {})
        }
        await r.fulfill({ response })
      } catch {
        blocked = true
        await r.abort().catch(() => {})
      }
    })
    await context.routeWebSocket('**/*', (socket) => {
      blocked = true
      socket.close()
    })
    if (tracePath)
      await context.tracing.start({
        screenshots: true,
        snapshots: false,
        sources: false,
      })
    const page = await context.newPage()
    page.on('download', (d) => {
      blocked = true
      void d.cancel().catch(() => {})
    })
    page.on('popup', (p) => {
      blocked = true
      void p.close().catch(() => {})
    })
    page.setDefaultTimeout(3000)
    let completed = 0,
      error: string | null = null
    try {
      check((await page.goto(url))?.ok(), 'navigation_failed')
      for (const s of steps) {
        signal?.throwIfAborted()
        check(
          typeof s === 'object' &&
            s &&
            (!s.value ||
              (typeof s.value === 'string' && s.value.length <= 2048)),
          'invalid_step',
        )
        if (s.action === 'reload')
          check((await page.reload())?.ok(), 'navigation_failed')
        else if (s.action === 'goto') {
          check(allowed(s.value), 'preview_denied')
          check((await page.goto(s.value))?.ok(), 'navigation_failed')
        } else {
          check(
            typeof s.selector === 'string' && s.selector.length <= 500,
            'invalid_selector',
          )
          const item = page.locator(s.selector)
          if (s.action === 'click') await item.click()
          else if (s.action === 'check') await item.check()
          else if (s.action === 'select')
            await item.selectOption({ value: s.value })
          else if (['fill', 'press', 'expectValue'].includes(s.action)) {
            check(
              await item.evaluate(
                (el) => !el.matches('input[type=password],input[type=file]'),
              ),
              'sensitive_input',
            )
            if (s.action === 'fill') await item.fill(s.value)
            else if (s.action === 'expectValue')
              check((await item.inputValue()) === s.value, 'value_mismatch')
            else {
              check(
                [
                  'Enter',
                  'Escape',
                  'Tab',
                  'ArrowUp',
                  'ArrowDown',
                  'Space',
                ].includes(s.value),
                'invalid_key',
              )
              await item.press(s.value)
            }
          } else if (s.action === 'expect')
            await item
              .filter({ hasText: s.value ?? '' })
              .waitFor({ state: 'visible' })
          else throw Error('invalid_action')
        }
        check(allowed(page.url()), 'preview_denied')
        completed++
      }
    } catch {
      error = 'step_failed'
    }
    signal?.throwIfAborted()
    const title = await page.title().catch(() => ''),
      text = (
        await page
          .locator('body')
          .innerText({ timeout: 1000 })
          .catch(() => '')
      ).slice(0, 8000)
    const bytes = await page.screenshot()
    if (tracePath) await context.tracing.stop({ path: tracePath })
    if (blocked) error = 'preview_denied'
    return { title, text, bytes, completed, error, passed: !error }
  } finally {
    signal?.removeEventListener('abort', cancel)
    await b.close()
  }
}

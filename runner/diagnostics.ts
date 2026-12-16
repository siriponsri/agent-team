// Bounded, non-emitting one-entry project. No user plugins or config scripts.
import ts from 'tsserver6'
import { relative, resolve } from 'node:path'
import { realpathSync } from 'node:fs'
import { inside, safe, check } from './files.ts'
import { fileURLToPath } from 'node:url'
const root = process.cwd()
const file = safe(root, process.argv[2]!)
const libs = fileURLToPath(
  new URL('../node_modules/tsserver6/lib/', import.meta.url),
)
const opts: ts.CompilerOptions = {
  allowJs: true,
  checkJs: true,
  noEmit: true,
  skipLibCheck: true,
  types: [],
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.NodeNext,
  jsx: ts.JsxEmit.Preserve,
}
const host = ts.createCompilerHost(opts)
function permitted(path: string) {
  try {
    const p = resolve(path)
    if (inside(libs, p)) return inside(libs, realpathSync.native(p))
    return inside(root, p) && safe(root, relative(root, p)) === p
  } catch {
    return false
  }
}
const { readFile, fileExists, directoryExists } = host
host.readFile = (p) => (permitted(p) ? readFile(p) : undefined)
host.fileExists = (p) => permitted(p) && fileExists(p)
host.directoryExists = (p) => permitted(p) && !!directoryExists?.(p)
const program = ts.createProgram([file], opts, host)
const source = program.getSourceFile(file)
check(source, 'source_missing')
const items = ts.getPreEmitDiagnostics(program, source)
process.stdout.write(
  JSON.stringify({
    diagnostics: items.slice(0, 50).map((d) => ({
      code: d.code,
      category: ts.DiagnosticCategory[d.category],
      message: ts
        .flattenDiagnosticMessageText(d.messageText, ' ')
        .replaceAll(root, '.')
        .slice(0, 600),
      position: d.file?.getLineAndCharacterOfPosition(d.start ?? 0),
    })),
    truncated: items.length > 50,
  }),
)

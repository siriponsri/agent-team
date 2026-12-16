import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
  unlinkSync,
  statSync,
} from 'node:fs'
import { fileURLToPath } from 'node:url'
import { isAbsolute, join, dirname } from 'node:path'
import { homedir } from 'node:os'
import { check, hash } from './files.ts'
import { environment } from './process.ts'
const source = fileURLToPath(import.meta.url)
const index = fileURLToPath(new URL('./index.ts', import.meta.url))
const env = process.env
export function service(home: string) {
  const key = 'agent-team-' + hash(home).slice(7, 23)
  const args = [process.execPath, source, 'serve', home]
  check(
    args.every((s) => !/[\x00-\x1f"]/.test(s)),
    'invalid_path',
  )
  const command = args
    .map(
      (s) =>
        '"' +
        s.replaceAll('%', '%%').replaceAll('$', '$$').replaceAll('\\', '\\\\') +
        '"',
    )
    .join(' ')
  return {
    key,
    unit: `[Unit]
Description=Agent Team runner ${key}
After=network-online.target
[Service]
Type=simple
ExecStart=${command}
Restart=on-failure
RestartSec=8
UMask=0077
KillMode=process
[Install]
WantedBy=default.target
`,
  }
}
function invoke(name: string, ...args: string[]) {
  return execFileSync(name, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    windowsHide: true,
  }).trim()
}
function run() {
  const cmd = process.argv[2],
    home = cmd === 'serve' ? process.argv[3] : env.RUNNER_HOME
  check(
    home &&
      isAbsolute(home) &&
      ['serve', 'install', 'status', 'uninstall', 'enroll'].includes(cmd),
    'invalid_arguments',
  )
  const file = join(home, 'service.json'),
    { key, unit } = service(home)
  const win = process.platform === 'win32'
  check(win || process.platform === 'linux', 'unsupported_platform')
  const unitPath = join(
    env.XDG_CONFIG_HOME || join(homedir(), '.config'),
    'systemd',
    'user',
    key + '.service',
  )
  if (cmd === 'serve') {
    const config = JSON.parse(readFileSync(file, 'utf8'))
    check(config.RUNNER_HOME === home, 'grant_mismatch')
    for (const k of Object.keys(env))
      if (!Object.hasOwn(environment(), k)) delete env[k]
    Object.assign(env, config)
    return import('./index.ts')
  }
  if (['install', 'enroll'].includes(cmd)) {
    check(
      env.RUNNER_ROOT && isAbsolute(env.RUNNER_ROOT),
      'runner_root_required',
    )
    check(!existsSync(file), 'already_installed')
    mkdirSync(home, { recursive: true, mode: 0o700 })
    check(realpathSync.native(home) === home, 'home_symlink')
    if (win) {
      const account = invoke('whoami')
      invoke(
        'icacls',
        home,
        '/inheritance:r',
        '/grant:r',
        account + ':(OI)(CI)F',
      )
    } else check((statSync(home).mode & 0o077) === 0, 'private_home_required')
    invoke(process.execPath, index, '--enroll-only')
    if (cmd === 'enroll') return
    const config = Object.fromEntries(
      [
        'RUNNER_ROOT',
        'RUNNER_HOME',
        'TEAM_URL',
        'API_URL',
        'RUNNER_PROFILE',
        'CHROMIUM_PATH',
        'RUNNER_ORIGINS',
        'RUNNER_TOOLS',
        'PATH',
        'NODE_EXTRA_CA_CERTS',
      ].map((k) => [k, env[k]]),
    )
    writeFileSync(file, JSON.stringify(config), {
      mode: 0o600,
      flag: 'wx',
      flush: true,
    })
  }
  check(existsSync(file), 'not_installed')
  if (win) {
    const operation =
      cmd === 'install'
        ? '$a=New-ScheduledTaskAction -Execute $env:AT_NODE -Argument $env:AT_ARGS; $u=[System.Security.Principal.WindowsIdentity]::GetCurrent().Name; $s=New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1); Register-ScheduledTask -TaskName $env:AT_ID -Action $a -Trigger (New-ScheduledTaskTrigger -AtLogOn -User $u) -User $u -RunLevel Limited -Settings $s; Start-ScheduledTask -TaskName $env:AT_ID'
        : cmd === 'status'
          ? 'Get-ScheduledTask -TaskName $env:AT_ID | Select-Object TaskName,State'
          : 'Stop-ScheduledTask -TaskName $env:AT_ID; Unregister-ScheduledTask -TaskName $env:AT_ID -Confirm:$false'
    env.AT_NODE = process.execPath
    env.AT_ARGS = '"' + source + '" serve "' + home + '"'
    env.AT_ID = key
    console.log(
      invoke(
        'powershell.exe',
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "$ErrorActionPreference='Stop';" + operation,
      ),
    )
  } else {
    const system = (...args: string[]) => invoke('systemctl', '--user', ...args)
    if (cmd === 'install') {
      mkdirSync(dirname(unitPath), { recursive: true })
      writeFileSync(unitPath, unit, { mode: 0o600, flag: 'wx' })
      system('daemon-reload')
      system('enable', '--now', key + '.service')
    } else if (cmd === 'status')
      console.log(
        system(
          'show',
          key + '.service',
          '--property=ActiveState,SubState,MainPID',
        ),
      )
    else {
      check(readFileSync(unitPath, 'utf8') === unit, 'unit_drift')
      system('disable', '--now', key + '.service')
      unlinkSync(unitPath)
      system('daemon-reload')
    }
  }
  if (cmd === 'uninstall') unlinkSync(file)
}
if (import.meta.main) await run()

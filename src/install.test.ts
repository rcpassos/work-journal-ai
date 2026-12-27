import { execFileSync, spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

// Runs install.sh the way `curl … | bash` does, in a throwaway folder. Its PATH
// holds only what is put there below, so a command nobody listed is not found
// rather than run for real.

let root: string
let applications: string
let bin: string
let log: string

const app = 'Work Journal.app'
const previous = 'Work Journal.app.previous'

/** The installer, pointed at the throwaway folder. Never returns one that could reach the real one. */
function installer() {
  const source = readFileSync(path.resolve(import.meta.dirname, '../install.sh'), 'utf8')
  const script = source.replace(/^applications="\/Applications"$/m, `applications="${applications}"`)
  if (!script.includes(applications) || script.includes('/Applications')) {
    throw new Error('install.sh still names /Applications: refusing to run it.')
  }
  return script
}

/** Logs the call, then fails if it matches $FAIL. */
const stub = (name: string, body = '') => {
  writeFileSync(
    path.join(bin, name),
    `#!/bin/bash\ncall="${name} $*"\necho "$call" >> "$LOG"\n[[ ! "$call" =~ $FAIL ]] || exit 1\n${body}\n`,
  )
  chmodSync(path.join(bin, name), 0o755)
}

const plist = (executable = '<key>CFBundleExecutable</key><string>app</string>') =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>\n${executable}\n</dict></plist>\n`

type Bundle = { name?: string; info?: string | null; executable?: number | null }

function writeBundle(folder: string, version: string, bundle: Bundle = {}) {
  const { name = app, info = plist(), executable = 0o755 } = bundle
  const contents = path.join(folder, name, 'Contents')
  mkdirSync(path.join(contents, 'MacOS'), { recursive: true })
  if (info !== null) writeFileSync(path.join(contents, 'Info.plist'), info)
  if (executable !== null) writeFileSync(path.join(contents, 'MacOS/app'), version, { mode: executable })
}

/** What the release holds. */
function publish(bundle?: Bundle, version = 'new') {
  const folder = mkdtempSync(path.join(root, 'release-'))
  writeBundle(folder, version, bundle)
  execFileSync('/usr/bin/tar', ['-czf', path.join(root, 'app.tar.gz'), '-C', folder, '.'])
}

const alreadyInstalled = () => writeBundle(applications, 'old')

// The moves, as the stub sees them.
const aside = /^mv .*\.previous$/
const unopenedAside = /^mv .*\/unopened$/
const intoPlace = /^mv .*\/\.work-journal.*\.app$/
const back = /^mv .*\.previous .*\.app$/
const discard = /^mv .*\.previous .*\/\.work-journal/

type Run = { fail?: RegExp; signal?: string; after?: RegExp; script?: string }

/** `signal` arrives once the move matching `after` is done. */
function install({ fail = /^$/, signal = '', after = aside, script = installer() }: Run = {}) {
  writeFileSync(log, '')
  const { status, stderr } = spawnSync('/bin/bash', [], {
    input: script,
    encoding: 'utf8',
    env: {
      PATH: bin,
      HOME: root,
      TMPDIR: root,
      LOG: log,
      FAIL: fail.source,
      SIGNAL: signal,
      AFTER: after.source,
      ROOT: root,
    },
  })
  const calls = readFileSync(log, 'utf8').split('\n').filter((call) => call && !call.startsWith('plutil'))
  return { status, stderr, calls, commands: calls.map((call) => call.split(' ')[0]) }
}

const version = (name = app) => readFileSync(path.join(applications, name, 'Contents/MacOS/app'), 'utf8')
const installed = () => readdirSync(applications)

beforeAll(() => {
  bin = mkdtempSync(path.join(tmpdir(), 'install-test-bin-'))
  for (const tool of ['/bin/rm', '/usr/bin/mktemp', '/usr/bin/gzip']) {
    symlinkSync(tool, path.join(bin, path.basename(tool)))
  }
  stub('osascript')
  stub('open')
  stub('tar', '/usr/bin/tar "$@"')
  stub(
    'mv',
    `/bin/mv "$@" || exit 1
     [[ -z $SIGNAL || ! $call =~ $AFTER ]] || kill -s "$SIGNAL" $PPID`,
  )
  stub(
    'curl',
    `while [ $# -gt 0 ]; do
       case $1 in -o) out=$2 ;; https://*) url=$1 ;; esac
       shift
     done
     case $url in */latest.json) from=latest.json ;; *) from=app.tar.gz ;; esac
     /bin/cat "$ROOT/$from" > "$out"`,
  )
  // Only macOS has plutil. It changes nothing, so there the real one is used.
  if (existsSync('/usr/bin/plutil')) symlinkSync('/usr/bin/plutil', path.join(bin, 'plutil'))
  else {
    stub(
      'plutil',
      `case $2 in CFBundleExecutable) value='.*<key>CFBundleExecutable</key><string>(.*)</string>.*' ;; *) value='.*"url":"([^"]*)".*' ;; esac
       found=$(/usr/bin/sed -nE "s#$value#\\1#p" "\${!#}") && [ -n "$found" ] && echo "$found"`,
    )
  }
})

afterAll(() => rmSync(bin, { recursive: true, force: true }))

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'install-test-'))
  applications = path.join(root, 'apps')
  log = path.join(root, 'calls.log')
  mkdirSync(applications)

  const url = 'https://github.com/example/app.tar.gz'
  writeFileSync(path.join(root, 'latest.json'), JSON.stringify({ platforms: { 'darwin-aarch64': { url } } }))
  publish()
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('installing', () => {
  it('puts the app in place and opens it', () => {
    const { status, calls } = install()

    expect(status).toBe(0)
    expect(version()).toBe('new')
    expect(installed()).toEqual([app])
    expect(calls.at(-1)).toBe(`open ${applications}/${app}`)
  })

  it('replaces the installed app, quitting it under either identifier once the new one is ready', () => {
    alreadyInstalled()
    writeFileSync(path.join(root, 'work-journal.db'), 'the journal')

    const { status, calls, commands } = install()

    expect(status).toBe(0)
    expect(version()).toBe('new')
    expect(installed()).toEqual([app])
    expect(commands).toEqual(['curl', 'curl', 'tar', 'osascript', 'osascript', 'mv', 'mv', 'open', 'mv'])
    expect(calls[3]).toContain('"com.pipecodes.work-journal"')
    expect(calls[4]).toContain('"com.rafaelpassos.work-journal"')
    expect(readFileSync(path.join(root, 'work-journal.db'), 'utf8')).toBe('the journal')
  })

  it('carries on when the running app cannot be asked to quit', () => {
    alreadyInstalled()
    expect(install({ fail: /^osascript/ }).status).toBe(0)
    expect(version()).toBe('new')
  })

  it('runs nothing when the script itself was cut short', { timeout: 30_000 }, () => {
    alreadyInstalled()
    const lines = installer().trimEnd().split('\n')
    for (let end = 1; end < lines.length; end++) {
      expect(install({ script: lines.slice(0, end).join('\n') }).calls).toEqual([])
    }
    expect(installed()).toEqual([app])
    expect(version()).toBe('old')
  })
})

describe('a release that cannot be used', () => {
  const unusable: [string, () => Run | void, string][] = [
    ['the manifest does not download', () => ({ fail: /^curl .*latest\.json/ }), 'could not download'],
    ['the manifest names no download', () => writeFileSync(path.join(root, 'latest.json'), '{}'), 'latest release'],
    ['the app does not download', () => ({ fail: /^curl .*app\.tar\.gz/ }), 'could not download'],
    ['extracting fails', () => ({ fail: /^tar/ }), 'could not be extracted'],
    ['the archive is damaged', () => writeFileSync(path.join(root, 'app.tar.gz'), 'junk'), 'could not be extracted'],
    ['the archive holds no app', () => publish({ name: 'Other.app' }), 'not a complete app'],
    ['the app has no Info.plist', () => publish({ info: null }), 'not a complete app'],
    ['the Info.plist names no executable', () => publish({ info: plist('') }), 'not a complete app'],
    ['the app has no executable', () => publish({ executable: null }), 'not a complete app'],
    ['the executable cannot be run', () => publish({ executable: 0o644 }), 'not a complete app'],
  ]

  it.each(unusable)('leaves the installed app alone and running when %s', (_, arrange, message) => {
    alreadyInstalled()

    const { status, stderr, commands } = install(arrange() ?? {})

    expect(status).toBe(1)
    expect(stderr).toContain(message)
    expect(version()).toBe('old')
    expect(installed()).toEqual([app])
    for (const command of ['osascript', 'mv', 'open']) expect(commands).not.toContain(command)
  })
})

describe('a replacement that fails', () => {
  beforeEach(alreadyInstalled)

  it('leaves the installed app alone when it cannot be moved aside', () => {
    const { status, stderr, commands } = install({ fail: aside })

    expect(status).toBe(1)
    expect(stderr).toContain('could not move')
    expect(version()).toBe('old')
    expect(installed()).toEqual([app])
    expect(commands).not.toContain('open')
  })

  it('puts the installed app back when the new one cannot take its place', () => {
    const { status, stderr, commands } = install({ fail: intoPlace })

    expect(status).toBe(1)
    expect(stderr).toContain(`is back at ${applications}/${app}`)
    expect(version()).toBe('old')
    expect(installed()).toEqual([app])
    expect(commands).not.toContain('open')
  })

  it('keeps the installed app where it was moved, and says where, when it cannot be put back', () => {
    const { status, stderr, commands } = install({ fail: new RegExp(`${intoPlace.source}|${back.source}`) })

    expect(status).toBe(1)
    expect(stderr).toContain(`mv "${applications}/${previous}" "${applications}/${app}"`)
    expect(version(previous)).toBe('old')
    expect(installed()).toEqual([previous])
    expect(commands).not.toContain('open')
  })

  it.each(['INT', 'TERM', 'HUP'])('puts the installed app back when %s arrives between the two moves', (signal) => {
    const { status, commands } = install({ signal })

    expect(status).toBe(1)
    expect(version()).toBe('old')
    expect(installed()).toEqual([app])
    expect(commands).not.toContain('open')
  })

  it('keeps the version it replaced when the new one does not open', () => {
    const { status, stderr } = install({ fail: /^open/ })

    expect(status).toBe(1)
    expect(stderr).toContain(`${applications}/${previous}`)
    expect(version()).toBe('new')
    expect(version(previous)).toBe('old')
  })
})

describe('after an installer that was killed between the two moves', () => {
  beforeEach(() => {
    alreadyInstalled()
    install({ signal: 'KILL' })
    expect(version(previous)).toBe('old')
    expect(existsSync(path.join(applications, app))).toBe(false)
  })

  it('installs, and only then removes the version it kept', () => {
    expect(install().status).toBe(0)
    expect(version()).toBe('new')
    expect(installed()).not.toContain(previous)
  })

  it('puts the version it kept back when installing fails again', () => {
    expect(install({ fail: /^curl/ }).status).toBe(1)
    expect(version()).toBe('old')
    expect(installed()).not.toContain(previous)
  })
})

describe('after a new version that did not open', () => {
  beforeEach(() => {
    alreadyInstalled()
    install({ fail: /^open/ })
    expect(version()).toBe('new')
    expect(version(previous)).toBe('old')
    publish({}, 'newer')
  })

  it('still keeps the original when the next one does not open either', () => {
    const { status, stderr } = install({ fail: /^open/ })

    expect(status).toBe(1)
    expect(stderr).toContain(`${applications}/${previous}`)
    expect(version()).toBe('newer')
    expect(version(previous)).toBe('old')
    expect(installed()).toEqual([app, previous])
  })

  it('puts the original back when the next one cannot take its place', () => {
    const { status, stderr } = install({ fail: intoPlace })

    expect(status).toBe(1)
    expect(stderr).toContain(`is back at ${applications}/${app}`)
    expect(version()).toBe('old')
    expect(installed()).toEqual([app])
  })

  it('leaves only the next one when it opens', () => {
    expect(install().status).toBe(0)
    expect(version()).toBe('newer')
    expect(installed()).toEqual([app])
  })

  it('keeps both when the one that did not open cannot be moved aside', () => {
    expect(install({ fail: unopenedAside }).status).toBe(1)
    expect(version()).toBe('new')
    expect(version(previous)).toBe('old')
    expect(installed()).toEqual([app, previous])
  })

  it('keeps the original where it is, and says where, when it cannot be put back', () => {
    const { status, stderr } = install({ fail: new RegExp(`${intoPlace.source}|${back.source}`) })

    expect(status).toBe(1)
    expect(stderr).toContain(`mv "${applications}/${previous}" "${applications}/${app}"`)
    expect(version(previous)).toBe('old')
    expect(installed()).toEqual([previous])
  })

  it.each([
    ['the one that did not open is moved aside', unopenedAside, { [app]: 'old' }],
    ['the next one takes its place', intoPlace, { [app]: 'newer', [previous]: 'old' }],
    ['the next one opens and the original is discarded', discard, { [app]: 'newer' }],
  ])('leaves whole versions when interrupted as %s', (_, after, left) => {
    expect(install({ signal: 'INT', after }).status).toBe(1)
    expect(Object.fromEntries(installed().map((name) => [name, version(name)]))).toEqual(left)
  })
})

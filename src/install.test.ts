import { execFileSync, spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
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
const newerPrevious = 'Work Journal.app.previous.newer'
const unopened = 'Work Journal.app.unopened'

/** The installer, pointed at the throwaway folder. Never returns one that could reach the real one. */
function installer() {
  const source = readFileSync(path.resolve(import.meta.dirname, '../install.sh'), 'utf8')
  const script = source.replace(/^applications="\/Applications"$/m, `applications="${applications}"`)
  if (!script.includes(applications) || script.includes('/Applications')) {
    throw new Error('install.sh still names /Applications: refusing to run it.')
  }
  return script
}

/** Logs the call, then fails if it matches $FAIL. Once done, sends $SIGNAL to the installer if it matches $AFTER. */
const stub = (name: string, body = '') => {
  writeFileSync(
    path.join(bin, name),
    `#!/bin/bash
     call="${name} $*"
     echo "$call" >> "$LOG"
     [[ ! $call =~ $FAIL ]] || exit 1
     ${body}
     status=$?
     [[ $status != 0 || -z $SIGNAL || ! $call =~ $AFTER ]] || kill -s "$SIGNAL" $PPID
     exit $status`,
  )
  chmodSync(path.join(bin, name), 0o755)
}

/** Every identifier the app has had. */
const ids = ['com.pipecodes.work-journal', 'com.rafaelpassos.work-journal']
const identifier = (id: string) => `<key>CFBundleIdentifier</key><string>${id}</string>`
/** What the app is built with, so a new one that install.sh does not know fails here. */
const { identifier: current } = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, '../src-tauri/tauri.conf.json'), 'utf8'),
) as { identifier: string }

const plist = (executable = '<key>CFBundleExecutable</key><string>app</string>', id = identifier(current)) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>\n${executable}\n${id}\n</dict></plist>\n`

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
const newerAside = /^mv .*\.previous\.newer$/
const unopenedAside = /^mv .*\.unopened$/
const intoPlace = /^mv .*\/\.work-journal.*\.app$/
const back = /^mv .*\.previous(\.newer)* .*\.app$/
const discard = /^mv .*\.previous(\.newer)* .*\/\.work-journal/
const opening = /^open/
const either = (...calls: RegExp[]) => new RegExp(calls.map((call) => call.source).join('|'))

type Run = { fail?: RegExp; signal?: string; after?: RegExp; quitting?: string; script?: string }

/** `signal` arrives once the call matching `after` is done. `quitting` runs while the app is asked to quit. */
function install({ fail = /^$/, signal = '', after = aside, quitting = '', script = installer() }: Run = {}) {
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
      QUITTING: quitting,
      ROOT: root,
    },
  })
  const calls = readFileSync(log, 'utf8').split('\n').filter((call) => call && !call.startsWith('plutil'))
  return { status, stderr, calls, commands: calls.map((call) => call.split(' ')[0]) }
}

const version = (name = app) => readFileSync(path.join(applications, name, 'Contents/MacOS/app'), 'utf8')
const installed = () => readdirSync(applications)
/** Every version there, without the installer's hidden files. */
const versions = () =>
  Object.fromEntries(
    installed()
      .filter((name) => !name.startsWith('.work-journal'))
      .map((name) => [name, version(name)]),
  )
/** Runs the command the installer told the user to run. */
const follow = (stderr: string) => execFileSync('/bin/bash', ['-c', /^ {2}(mv .*)$/m.exec(stderr)?.[1] ?? 'exit 1'])

beforeAll(() => {
  bin = mkdtempSync(path.join(tmpdir(), 'install-test-bin-'))
  for (const tool of ['/bin/rm', '/usr/bin/mktemp', '/usr/bin/gzip']) {
    symlinkSync(tool, path.join(bin, path.basename(tool)))
  }
  stub('osascript', 'eval "$QUITTING"')
  stub('open')
  stub('tar', '/usr/bin/tar "$@"')
  stub('mv', '/bin/mv "$@"')
  stub('ln', '/bin/ln "$@"')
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
      `case $2 in CFBundle*) value=".*<key>$2</key><string>(.*)</string>.*" ;; *) value='.*"url":"([^"]*)".*' ;; esac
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
    ['the archive holds another app', () => publish({ info: plist(undefined, identifier('com.example.other')) }), 'not a complete app'],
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
    const { status, stderr, commands } = install({ fail: either(intoPlace, back) })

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
    const { status, stderr } = install({ fail: opening })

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

describe('after a new version that opened, when the one it replaced could not be removed', () => {
  beforeEach(() => {
    alreadyInstalled()
    expect(install({ fail: discard }).calls).toContain(`open ${applications}/${app}`)
    // The published installer left the same two, and nothing to say which one opened.
    expect(installed()).toEqual([app, previous])
    expect(versions()).toEqual({ [app]: 'new', [previous]: 'old' })
    publish({}, 'newer')
  })

  it('puts back the one that opened when the next one cannot take its place', () => {
    const { status, stderr, commands } = install({ fail: intoPlace })

    expect(status).toBe(1)
    expect(stderr).toContain(`is back at ${applications}/${app}`)
    expect(versions()).toEqual({ [app]: 'new', [previous]: 'old' })
    expect(commands).not.toContain('open')
  })

  it('leaves both alone when the one that opened cannot be moved aside', () => {
    expect(install({ fail: newerAside }).status).toBe(1)
    expect(versions()).toEqual({ [app]: 'new', [previous]: 'old' })
  })

  it('keeps the one that opened, with the command to restore it, when it cannot be put back', () => {
    const { status, stderr } = install({ fail: either(intoPlace, back) })

    expect(status).toBe(1)
    expect(versions()).toEqual({ [newerPrevious]: 'new', [previous]: 'old' })
    follow(stderr)
    expect(versions()).toEqual({ [app]: 'new', [previous]: 'old' })
  })

  it('keeps the one that opened through a next one that does not, and a failure after that', () => {
    const { stderr } = install({ fail: opening })
    expect(stderr).toContain(`${applications}/${newerPrevious}`)
    expect(versions()).toEqual({ [app]: 'newer', [newerPrevious]: 'new', [previous]: 'old' })

    publish({}, 'newest')
    expect(install({ fail: intoPlace }).status).toBe(1)
    expect(versions()).toEqual({ [app]: 'new', [previous]: 'old', [unopened]: 'newer' })
  })

  it('leaves only the next one when it opens', () => {
    expect(install().status).toBe(0)
    expect(installed()).toEqual([app])
    expect(version()).toBe('newer')
  })

  it('says which one is left when it still cannot be removed', () => {
    const { stderr } = install({ fail: discard })
    expect(stderr).toContain('installed and opened')
    expect(stderr).toContain(`${applications}/${previous}`)
  })

  it.each([
    ['the one that opened is moved aside', newerAside, { [app]: 'new', [previous]: 'old' }],
    ['the next one takes its place', intoPlace, { [app]: 'newer', [newerPrevious]: 'new', [previous]: 'old' }],
    ['the next one opens', opening, { [app]: 'newer', [newerPrevious]: 'new', [previous]: 'old' }],
    ['the first of the others is discarded', discard, { [app]: 'newer', [previous]: 'old' }],
  ])('loses nothing that is needed when killed as %s, and the run after it fails', (_, after, left) => {
    expect(install({ signal: 'KILL', after }).status).toBeNull()

    expect(install({ fail: intoPlace }).status).toBe(1)
    expect(versions()).toEqual(left)

    expect(install().status).toBe(0)
    expect(versions()).toEqual({ [app]: 'newer' })
  })
})

describe('after a new version that did not open', () => {
  beforeEach(() => {
    alreadyInstalled()
    install({ fail: opening })
    expect(versions()).toEqual({ [app]: 'new', [previous]: 'old' })
    publish({}, 'newer')
  })

  it('still keeps the original when the next ones do not open either', () => {
    const { status, stderr } = install({ fail: opening })

    expect(status).toBe(1)
    expect(stderr).toContain(`${applications}/${previous}`)
    expect(versions()).toEqual({ [app]: 'newer', [previous]: 'old', [unopened]: 'new' })

    // They do not pile up: only the last one is kept beside the original.
    publish({}, 'newest')
    install({ fail: opening })
    expect(versions()).toEqual({ [app]: 'newest', [previous]: 'old', [unopened]: 'newer' })

    expect(install().status).toBe(0)
    expect(installed()).toEqual([app])
  })

  it('puts the original back when the next one cannot take its place', () => {
    const { status, stderr } = install({ fail: intoPlace })

    expect(status).toBe(1)
    expect(stderr).toContain(`is back at ${applications}/${app}`)
    // Kept too, and named, because it may have been opened by hand since.
    expect(versions()).toEqual({ [app]: 'old', [unopened]: 'new' })
    expect(stderr).toContain(`${applications}/${unopened}`)
  })

  it('puts it back itself when it was updated from inside the app since', () => {
    rmSync(path.join(applications, app), { recursive: true })
    writeBundle(applications, 'updated')

    expect(install({ fail: intoPlace }).status).toBe(1)
    expect(versions()).toEqual({ [app]: 'updated', [previous]: 'old' })
  })

  it('leaves only the next one when it opens', () => {
    expect(install().status).toBe(0)
    expect(version()).toBe('newer')
    expect(installed()).toEqual([app])
  })

  it('leaves only the next one when it opens after another failure', () => {
    install({ fail: intoPlace })
    expect(install().status).toBe(0)
    expect(version()).toBe('newer')
    expect(installed()).toEqual([app])
  })

  it('keeps both when the one that did not open cannot be moved aside', () => {
    expect(install({ fail: unopenedAside }).status).toBe(1)
    expect(versions()).toEqual({ [app]: 'new', [previous]: 'old' })
  })

  it('keeps the original where it is, and says where, when it cannot be put back', () => {
    const { status, stderr } = install({ fail: either(intoPlace, back) })

    expect(status).toBe(1)
    expect(versions()).toEqual({ [previous]: 'old', [unopened]: 'new' })
    follow(stderr)
    expect(versions()).toEqual({ [app]: 'old', [unopened]: 'new' })
  })

  it.each([
    ['the one that did not open is moved aside', unopenedAside, { [app]: 'old', [unopened]: 'new' }],
    ['the next one takes its place', intoPlace, { [app]: 'newer', [previous]: 'old', [unopened]: 'new' }],
    ['the next one opens and the original is discarded', discard, { [app]: 'newer', [unopened]: 'new' }],
  ])('leaves whole versions when interrupted as %s', (_, after, left) => {
    expect(install({ signal: 'INT', after }).status).toBe(1)
    expect(versions()).toEqual(left)
  })

  it('puts the original back when killed as the one that did not open is moved aside', () => {
    install({ signal: 'KILL', after: unopenedAside })
    expect(versions()).toEqual({ [previous]: 'old', [unopened]: 'new' })

    expect(install({ fail: /^curl/ }).status).toBe(1)
    expect(versions()).toEqual({ [app]: 'old', [unopened]: 'new' })
  })
})

it('keeps both versions when it could not note that the new one did not open', () => {
  alreadyInstalled()
  install({ fail: either(opening, /^ln/) })
  publish({}, 'newer')

  expect(install({ fail: intoPlace }).status).toBe(1)
  expect(versions()).toEqual({ [app]: 'new', [previous]: 'old' })
})

it('puts back a first installation that did not open, when nothing older is kept', () => {
  install({ fail: opening })
  publish({}, 'newer')

  expect(install({ fail: intoPlace }).status).toBe(1)
  expect(versions()).toEqual({ [app]: 'new' })
})

/** Everything at a path, without following links, or nothing. */
function contents(at: string): unknown {
  const stat = lstatSync(at, { throwIfNoEntry: false })
  if (!stat) return undefined
  if (stat.isSymbolicLink()) return `-> ${readlinkSync(at)}`
  if (!stat.isDirectory()) return readFileSync(at, 'utf8')
  return Object.fromEntries(readdirSync(at).map((name) => [name, contents(path.join(at, name))]))
}
const entry = (name: string) => contents(path.join(applications, name))

const mark = '.work-journal.unopened'

describe('the mark on a version that did not open', () => {
  const at = (name: string) => path.join(applications, name)
  const info = `${app}/Contents/Info.plist`
  const sameFile = (one: string, other: string) => lstatSync(at(one)).ino === lstatSync(at(other)).ino

  const foreign: [string, () => void][] = [
    ['a file', () => writeFileSync(at(mark), 'my notes')],
    ['an empty file', () => writeFileSync(at(mark), '')],
    ['the Info.plist of another app', () => writeFileSync(at(mark), plist(undefined, identifier('com.example.other')))],
    ['a folder', () => {
      mkdirSync(at(mark))
      writeFileSync(path.join(at(mark), 'notes.txt'), 'my notes')
    }],
    ['a link to a file', () => {
      writeFileSync(path.join(root, 'notes.txt'), 'my notes')
      symlinkSync(path.join(root, 'notes.txt'), at(mark))
    }],
    ['a link to a folder', () => {
      mkdirSync(path.join(root, 'notes'))
      symlinkSync(path.join(root, 'notes'), at(mark))
    }],
    ['a link that leads nowhere', () => symlinkSync(path.join(root, 'gone'), at(mark))],
    ["a link to the installed app's Info.plist", () => symlinkSync(at(info), at(mark))],
  ]

  describe.each(foreign)('when %s has its name', (_, make) => {
    let before: unknown
    beforeEach(() => {
      make()
      before = [entry(mark), contents(path.join(root, 'notes.txt')), contents(path.join(root, 'notes'))]
    })
    afterEach(() =>
      expect([entry(mark), contents(path.join(root, 'notes.txt')), contents(path.join(root, 'notes'))]).toEqual(before),
    )

    it('leaves it alone when a first installation opens', () => {
      expect(install().status).toBe(0)
      expect(versions()).toEqual({ [app]: 'new' })
    })

    it('leaves it alone when a first installation does not open', () => {
      const { status, stderr } = install({ fail: opening })
      expect(status).toBe(1)
      expect(stderr).toContain('but it did not open')
      expect(versions()).toEqual({ [app]: 'new' })
    })

    it('stops an update with the app still open, and says what is in the way', () => {
      alreadyInstalled()

      const { status, stderr, commands } = install()

      expect(status).toBe(1)
      expect(stderr).toContain(`what is at ${applications}/${mark} was not put there by this installer`)
      for (const command of ['osascript', 'mv', 'ln', 'open']) expect(commands).not.toContain(command)
      expect(versions()).toEqual({ [app]: 'old' })
    })

    it('puts back a version that was kept, and installs nothing over it', () => {
      writeBundle(applications, 'old', { name: previous })

      const { status, stderr, commands } = install()

      expect(status).toBe(1)
      expect(stderr).toContain(`what is at ${applications}/${mark} was not put there by this installer`)
      expect(stderr).toContain(`is back at ${applications}/${app}`)
      expect(commands).not.toContain('open')
      expect(versions()).toEqual({ [app]: 'old' })
    })
  })

  it('updates once what was in the way is moved', () => {
    alreadyInstalled()
    writeFileSync(at(mark), 'my notes')
    expect(install().status).toBe(1)

    renameSync(at(mark), path.join(root, 'moved'))
    expect(install().status).toBe(0)
    expect(installed()).toEqual([app])
    expect(version()).toBe('new')
  })

  it.each([
    ['opens', {}],
    ['does not open', { fail: opening }],
  ])('leaves alone a file that appears there while the app quits, when the new one %s', (_, run) => {
    alreadyInstalled()
    install({ ...run, quitting: `echo 'my notes' > "$ROOT/apps/${mark}"` })
    expect(version()).toBe('new')
    expect(entry(mark)).toBe('my notes\n')
  })

  // The marked version is gone, so nothing else has the mark's file any more.
  describe('that was replaced since, from inside the app', () => {
    beforeEach(() => {
      alreadyInstalled()
      install({ fail: opening })
      expect(sameFile(mark, info)).toBe(true)
      rmSync(at(app), { recursive: true })
      writeBundle(applications, 'updated')
      publish({}, 'newer')
    })

    it('is removed when the next one opens', () => {
      expect(install().status).toBe(0)
      expect(installed()).toEqual([app])
    })

    it('goes to the next one when that does not open', () => {
      expect(install({ fail: opening }).status).toBe(1)
      expect(sameFile(mark, info)).toBe(true)

      expect(install({ fail: intoPlace }).status).toBe(1)
      expect(versions()).toEqual({ [app]: 'updated', [previous]: 'old', [unopened]: 'newer' })
    })

    it('does not stop a first installation after everything was deleted', () => {
      for (const name of [app, previous]) rmSync(at(name), { recursive: true })
      expect(install().status).toBe(0)
      expect(installed()).toEqual([app])
    })
  })
})

describe('what is not a version the installer kept', () => {
  const newestPrevious = `${newerPrevious}.newer`
  const at = (name: string) => path.join(applications, name)

  const file = (name: string) => writeFileSync(at(name), 'my notes')
  const folder = (name: string) => {
    mkdirSync(at(name))
    writeFileSync(path.join(at(name), 'notes.txt'), 'my notes')
  }
  const copy = (name: string, version = 'mine', id = current) =>
    writeBundle(applications, version, { name, info: plist(undefined, identifier(id)) })
  const link = (name: string) => {
    if (!existsSync(path.join(root, app))) writeBundle(root, 'elsewhere')
    symlinkSync(path.join(root, app), at(name))
  }

  /** What may be under a name the installer uses, without being a copy of the app. */
  const foreign: [string, (name: string) => void][] = [
    ['a file', file],
    ['a folder', folder],
    ['another app', (name) => copy(name, 'mine', 'com.example.other')],
    ['an app without an identifier', (name) => writeBundle(applications, 'mine', { name, info: plist(undefined, '') })],
    ['an app without an Info.plist', (name) => writeBundle(applications, 'mine', { name, info: null })],
    ['a link to a copy of the app', link],
    ['a link that leads nowhere', (name) => symlinkSync(path.join(root, 'gone'), at(name))],
  ]
  const names = [unopened, previous, newerPrevious]

  const executable = '<key>CFBundleExecutable</key><string>app</string>'
  /** Copies of the app that cannot run. The installer cannot know what is left in them. */
  const incomplete: [string, (name: string, id?: string) => void][] = [
    ['a copy of the app without its executable', (name, id = current) =>
      writeBundle(applications, 'mine', { name, info: plist(executable, identifier(id)), executable: null })],
    ['a copy of the app whose executable cannot be run', (name, id = current) =>
      writeBundle(applications, 'mine', { name, info: plist(executable, identifier(id)), executable: 0o644 })],
    ['a copy of the app that names no executable', (name, id = current) =>
      writeBundle(applications, 'mine', { name, info: plist('', identifier(id)) })],
    ['a copy of the app with a folder for an executable', (name, id = current) => {
      writeBundle(applications, 'mine', { name, info: plist(executable, identifier(id)), executable: null })
      mkdirSync(path.join(at(name), 'Contents/MacOS/app'))
    }],
  ]
  const notKept = [...foreign, ...incomplete]

  /** Puts entries there. Returns a check that they are all still as they were. */
  function put(names: string[], make: (name: string) => void) {
    for (const name of names) make(name)
    const before = names.map(entry)
    return () => expect(names.map(entry)).toEqual(before)
  }

  describe.each<[string, string[], (name: string) => void]>([
    ['a file named .previous.newer-notes.txt', [`${previous}.newer-notes.txt`], file],
    ['a folder named .previous.newerish', [`${previous}.newerish`], folder],
    ['a link named .previous.newer.txt', [`${previous}.newer.txt`], link],
    ['a copy of the app named .previous.newer-copy', [`${previous}.newer-copy`], copy],
    ['a copy of the app named .previous.newer.old', [`${newerPrevious}.old`], copy],
    ['a copy of the app named .unopened.newer', [`${unopened}.newer`], copy],
    ...notKept.map(([what, make]): [string, string[], (name: string) => void] => [`${what} under every name it uses`, names, make]),
  ])('leaves alone %s', (_, names, make) => {
    let untouched: () => void
    beforeEach(() => {
      untouched = put(names, make)
    })
    afterEach(() => untouched())

    it('when there is no app and the download fails, without calling it a version', () => {
      const { status, stderr } = install({ fail: /^curl/ })
      expect(status).toBe(1)
      expect(entry(app)).toBeUndefined()
      expect(stderr).not.toContain(applications)
    })

    it('when an update goes well', () => {
      alreadyInstalled()
      expect(install().status).toBe(0)
      expect(version()).toBe('new')
      expect(installed().sort()).toEqual([app, ...names].sort())
    })

    it('when an update fails and the installed app is put back', () => {
      alreadyInstalled()
      const { status, stderr } = install({ fail: intoPlace })
      expect(status).toBe(1)
      expect(stderr).toContain(`is back at ${applications}/${app}`)
      expect(version()).toBe('old')
      expect(installed().sort()).toEqual([app, ...names].sort())
    })
  })

  it.each(notKept)('keeps the installed app clear of %s under those names when the new one does not open', (_, make) => {
    const untouched = put(names, make)
    alreadyInstalled()

    const { status, stderr } = install({ fail: opening })

    expect(status).toBe(1)
    expect(version()).toBe('new')
    expect(version(newestPrevious)).toBe('old')
    expect(stderr.match(/still at .*/g)).toEqual([`still at ${applications}/${newestPrevious}.`])
    untouched()
  })

  it.each(foreign)('installs nothing over or into %s where the app goes', (_, make) => {
    const untouched = put([app], make)
    copy(previous, 'old')

    for (const run of [{}, { fail: /^curl/ }]) {
      const { status, stderr, commands } = install(run)
      expect(status).toBe(1)
      expect(stderr).not.toContain('is back')
      expect(stderr).toContain(`${applications}/${previous}`)
      for (const command of ['osascript', 'mv', 'open']) expect(commands).not.toContain(command)
      untouched()
      expect(version(previous)).toBe('old')
    }
    expect(install().stderr).toContain(`what is at ${applications}/${app} is not a whole copy`)
  })

  it.each([
    ['another app', 'com.example.other', 'where the app goes', app, { [app]: 'mine', [previous]: 'old' }],
    ['another app', 'com.example.other', 'where the installed one is moved', previous, { [app]: 'old', [previous]: 'mine' }],
    ['a copy of the app', current, 'where the installed one is moved', previous, { [app]: 'old', [previous]: 'mine' }],
  ])('neither moves into nor replaces %s (%s) that appears %s while the app quits', (_, id, _where, name, left) => {
    if (name !== app) alreadyInstalled()
    else copy(previous, 'old')
    copy('other', 'mine', id)

    const { status } = install({ quitting: `[ ! -e "$ROOT/apps/other" ] || /bin/mv "$ROOT/apps/other" "$ROOT/apps/${name}"` })

    expect(status).toBe(1)
    expect(versions()).toEqual(left)
    expect(Object.keys(entry(name) as object)).toEqual(['Contents'])
  })

  it.each(notKept)('stops, with the app still open, when %s is where one that did not open goes', (_, make) => {
    alreadyInstalled()
    install({ fail: opening })
    const untouched = put([unopened], make)
    publish({}, 'newer')

    const { status, stderr, commands } = install()

    expect(status).toBe(1)
    expect(stderr).toContain(`what is at ${applications}/${unopened} is not a whole copy`)
    for (const command of ['osascript', 'mv', 'open']) expect(commands).not.toContain(command)
    expect([version(), version(previous)]).toEqual(['new', 'old'])
    untouched()

    // As it was told to.
    renameSync(at(unopened), path.join(root, 'moved'))
    expect(install().status).toBe(0)
    expect(installed()).toEqual([app])
    expect(version()).toBe('newer')
  })

  describe('beside versions it did keep', () => {
    const others = [previous, `${previous}.newer-notes.txt`, `${newestPrevious}.newer`]
    let untouched: () => void

    beforeEach(() => {
      untouched = put(others, folder)
      alreadyInstalled()
    })
    afterEach(() => untouched())

    /** The installer's own, without the entries it should not touch. */
    const kept = () =>
      Object.fromEntries(
        installed()
          .filter((name) => !name.startsWith('.work-journal') && !others.includes(name))
          .map((name) => [name, version(name)]),
      )

    it('still goes back to the last one that worked when installing fails twice', () => {
      install({ fail: discard })
      expect(kept()).toEqual({ [app]: 'new', [newerPrevious]: 'old' })

      publish({}, 'newer')
      const { stderr } = install({ fail: either(intoPlace, back) })
      expect(kept()).toEqual({ [newerPrevious]: 'old', [newestPrevious]: 'new' })
      expect(stderr).toContain(`mv "${applications}/${newestPrevious}" "${applications}/${app}"`)
      follow(stderr)
      expect(kept()).toEqual({ [app]: 'new', [newerPrevious]: 'old' })

      // The name after the last one is taken, so the one after that is used.
      expect(install({ fail: opening }).status).toBe(1)
      expect(install({ fail: intoPlace }).status).toBe(1)
      expect(kept()).toEqual({ [app]: 'new', [newerPrevious]: 'old', [unopened]: 'newer' })

      expect(install().status).toBe(0)
      expect(kept()).toEqual({ [app]: 'newer' })
    })

    it('still goes back past one that did not open', () => {
      install({ fail: opening })
      expect(kept()).toEqual({ [app]: 'new', [newerPrevious]: 'old' })

      publish({}, 'newer')
      expect(install({ fail: intoPlace }).status).toBe(1)
      expect(kept()).toEqual({ [app]: 'old', [unopened]: 'new' })
    })

    it('goes on past a taken name after the last one it kept', () => {
      copy(newerPrevious, 'older')
      copy(newestPrevious, 'newest kept')

      install({ fail: opening })
      expect(kept()).toEqual({
        [app]: 'new',
        [newerPrevious]: 'older',
        [newestPrevious]: 'newest kept',
        [`${newestPrevious}.newer.newer`]: 'old',
      })
      expect(install({ fail: intoPlace }).status).toBe(1)
      expect(version()).toBe('old')
    })
  })

  describe.each(ids)('beside a version kept as %s that works', (id) => {
    it.each(incomplete)('passes over %s that was kept after it', (_, make) => {
      const damaged = [newerPrevious, newestPrevious]
      const untouched = put(damaged, (name) => make(name, id))
      copy(previous, 'old', id)

      const { status, stderr } = install({ fail: /^curl/ })
      expect(status).toBe(1)
      expect(stderr).toContain(`is back at ${applications}/${app}`)
      expect(stderr).not.toContain(previous)
      expect(version()).toBe('old')
      expect(installed().sort()).toEqual([app, ...damaged])
      untouched()

      renameSync(at(app), at(previous))
      expect(install().status).toBe(0)
      expect(version()).toBe('new')
      expect(installed().sort()).toEqual([app, ...damaged])
      untouched()
    })
  })

  describe.each(incomplete)('when the installed app is %s', (_, make) => {
    let damaged: unknown
    beforeEach(() => {
      make(app)
      damaged = entry(app)
    })

    it('replaces it, and keeps what was there without calling it a version', () => {
      const { status, stderr } = install()

      expect(status).toBe(0)
      expect(version()).toBe('new')
      expect(installed()).toEqual([app, previous])
      expect(entry(previous)).toEqual(damaged)
      expect(stderr).toContain(`cannot run, so it is moved to ${applications}/${previous}`)
      expect(stderr).not.toContain('A version of Work Journal')
    })

    it('leaves it alone when the download fails', () => {
      expect(install({ fail: /^curl/ }).status).toBe(1)
      expect(installed()).toEqual([app])
      expect(entry(app)).toEqual(damaged)
    })

    it('does not put it back as if it worked when the new one cannot take its place', () => {
      const { status, stderr } = install({ fail: intoPlace })

      expect(status).toBe(1)
      expect(stderr).toContain(`cannot run, so it is moved to ${applications}/${previous}`)
      expect(stderr).not.toContain('The version you had')
      expect(installed()).toEqual([previous])
      expect(entry(previous)).toEqual(damaged)

      expect(install().status).toBe(0)
      expect(version()).toBe('new')
      expect(entry(previous)).toEqual(damaged)
    })

    it('goes back to an older one that works when the new one cannot take its place', () => {
      copy(previous, 'old')

      expect(install({ fail: intoPlace }).stderr).toContain(`is back at ${applications}/${app}`)
      expect(version()).toBe('old')
      expect(installed()).toEqual([app, newerPrevious])
      expect(entry(newerPrevious)).toEqual(damaged)
    })
  })

  it('still updates after a version that did not open was damaged', () => {
    alreadyInstalled()
    install({ fail: opening })
    rmSync(path.join(at(app), 'Contents/MacOS/app'))
    const damaged = entry(app)
    publish({}, 'newer')

    expect(install({ fail: opening }).status).toBe(1)
    expect([version(), version(previous), entry(newerPrevious)]).toEqual(['newer', 'old', damaged])

    publish({}, 'newest')
    expect(install({ fail: intoPlace }).status).toBe(1)
    expect([version(), version(unopened), entry(newerPrevious)]).toEqual(['old', 'newer', damaged])

    expect(install().status).toBe(0)
    expect(version()).toBe('newest')
    expect(installed()).toEqual([app, newerPrevious])
    expect(entry(newerPrevious)).toEqual(damaged)
  })

  it.each(ids)('knows every version kept as %s', (id) => {
    for (const name of [unopened, previous, newerPrevious, newestPrevious]) {
      copy(name, name, id)
      expect(install({ fail: /^curl/ }).stderr).toContain(`is back at ${applications}/${app}`)
      expect(version()).toBe(name)
      renameSync(at(app), at(name))
    }
    copy(app, 'old', id)

    expect(install().status).toBe(0)
    expect(versions()).toEqual({ [app]: 'new' })
  })
})

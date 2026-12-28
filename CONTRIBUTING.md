# Contributing

Needs Node 24+, [pnpm](https://pnpm.io) and [Rust](https://rustup.rs).

```bash
pnpm install
pnpm tauri:dev
```

The development build has its own name and its own journal, so it never touches yours. Reminders and links need a real app: `pnpm tauri:dev:app` builds one.

To build the app itself and install it on this Mac:

```bash
pnpm tauri:build && open src-tauri/target/release/bundle/macos
```

Quit the running one, then drag the new one to Applications. An app built on the Mac that runs it needs no signature.

## Layout

| | |
| --- | --- |
| `src/journal/entry.ts` | Reads a typed or spoken line |
| `src/journal/journal.ts` | Everything stored, and its rules |
| `src/App.tsx` | The screen |
| `src/TaskEditor.tsx` | Changing a task |
| `src/desktop.ts` | What the screen asks of the Mac |
| `src-tauri/src/lib.rs` | The Mac side: menu bar, hotkeys, dictation, links, updates |

The words the app uses are in [CONTEXT.md](CONTEXT.md), and why it is built this way in [docs/adr](docs/adr).

## Checks

```bash
pnpm test
pnpm lint
pnpm build
cargo test --manifest-path src-tauri/Cargo.toml
```

Tests cannot reach macOS itself. After changing `src-tauri`, try these in a real build:

- Both hotkeys, from another app, and that focus goes back there afterwards.
- Speaking an entry in Portuguese.
- A reminder a minute away: its click, and its Complete button with the app closed.
- `open "workjournal-dev://add?text=Teste"`

## Releasing

1. Set the version in `package.json`. The app reads it from there, so a release does not wait for the Rust checks.
2. Rename `## Unreleased` in [CHANGELOG.md](CHANGELOG.md) to it, with the date. These become the release notes.
3. Open a pull request with both and squash-merge it: `main` takes nothing else.
4. Tag the merged commit: `git fetch && git tag v1.2.3 origin/main && git push origin v1.2.3`.

GitHub builds and publishes it. Updates are signed with the key in the `TAURI_SIGNING_PRIVATE_KEY` secret. Lose that key and installed copies can no longer update themselves, only be reinstalled.

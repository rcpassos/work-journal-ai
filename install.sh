#!/bin/bash
# Installs Work Journal, or updates it. macOS only quarantines what a browser
# downloads, so an app fetched this way opens without a paid Apple signature.
#
# Everything is in a function called on the last line, so a script that was cut
# short while downloading does nothing.
set -euo pipefail

applications="/Applications"
app="$applications/Work Journal.app"
# What a new version replaces is kept beside it until a new one has opened. When
# an earlier run left a version here, the next one goes to .previous.newer, and so
# on. None ends in .app, so that macOS does not take it for a second copy.
previous="$app.previous"
# A version that did not open, kept as well because it may have been opened since.
unopened="$app.unopened"
# Marks the installed version as one that did not open. It is a second name for
# that version's Info.plist, so it never speaks for a version that took its place.
# Without it, nobody knows, and the installed version is the one to go back to.
mark="$applications/.work-journal.unopened"
latest="https://github.com/rcpassos/work-journal-ai/releases/latest/download/latest.json"

fail() {
  echo "Work Journal was not installed: $1" >&2
  exit 1
}

# Sets kept to the version to go back to, or to nothing: the newest one that was
# moved aside, and one that did not open only when there is no other.
find_kept() {
  kept=""
  for copy in "$unopened" "$previous" "$previous".newer*; do
    [ ! -e "$copy" ] || kept="$copy"
  done
}

# Runs however the installer ends. If the app is missing and a version is kept,
# the new one never took its place. What is in the staging folder is lost here.
finish() {
  trap '' HUP INT TERM
  find_kept
  if [ -n "$kept" ] && [ ! -e "$app" ]; then
    if mv "$kept" "$app"; then
      echo "The version you had is back at $app." >&2
    else
      echo "The version you had could not be put back, but it is safe. To restore it, run:" >&2
      echo "  mv \"$kept\" \"$app\"" >&2
    fi
  fi
  if [ -e "$app" ]; then
    for copy in "$unopened" "$previous" "$previous".newer*; do
      [ ! -e "$copy" ] || echo "Another version is still at $copy." >&2
    done
  fi
  rm -rf "$staging"
}

main() {
  # Beside the app, so that each move below is a rename, never a partial copy.
  staging=$(mktemp -d "$applications/.work-journal.XXXXXX") ||
    fail "cannot write to $applications. Run this from an administrator account."
  trap finish EXIT
  trap 'exit 1' HUP INT TERM

  curl -fsSL "$latest" -o "$staging/latest.json" ||
    fail "could not download the latest release. Check your connection and try again."
  url=$(plutil -extract platforms.darwin-aarch64.url raw -o - "$staging/latest.json") ||
    fail "the latest release has no download for this Mac. Try again later."
  curl -fL --progress-bar -H "Accept: application/octet-stream" "$url" -o "$staging/app.tar.gz" ||
    fail "could not download the app. Check your connection and try again."
  tar -xzf "$staging/app.tar.gz" -C "$staging" ||
    fail "the download could not be extracted. Try again."

  new="$staging/Work Journal.app"
  executable=$(plutil -extract CFBundleExecutable raw -o - "$new/Contents/Info.plist") &&
    [ -f "$new/Contents/MacOS/$executable" ] && [ -x "$new/Contents/MacOS/$executable" ] ||
    fail "the download is not a complete app. Try again later."

  # Up to 0.21.0 the app was com.pipecodes.work-journal.
  for id in com.pipecodes.work-journal com.rafaelpassos.work-journal; do
    osascript -e "if application id \"$id\" is running then quit application id \"$id\"" 2>/dev/null || true
  done

  if [ -e "$app" ]; then
    find_kept
    case "$kept" in
      "$previous"*)
        aside="$kept.newer"
        if [ "$mark" -ef "$app/Contents/Info.plist" ]; then
          aside="$unopened"
          # Only the last one that did not open is kept, or they would pile up.
          [ ! -e "$unopened" ] || mv "$unopened" "$staging/replaced" ||
            fail "could not move $unopened out of the way."
        fi
        ;;
      *) aside="$previous" ;;
    esac
    mv "$app" "$aside" || fail "could not move $app out of the way."
  fi
  mv "$new" "$app" || fail "could not move the new version to $app."

  if ! open "$app"; then
    ln -f "$app/Contents/Info.plist" "$mark" || true
    echo "Work Journal was installed at $app, but it did not open." >&2
    exit 1
  fi
  rm -f "$mark" || true
  # Deleted with the staging folder, so that what is kept is always whole. The
  # newest goes first, so that an interruption never leaves a gap below it.
  while find_kept && [ -n "$kept" ]; do
    mv "$kept" "$staging" ||
      { echo "Work Journal was installed and opened, but an older version could not be removed." >&2; exit 1; }
  done
}

main

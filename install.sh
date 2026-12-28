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
# What the app calls itself. Up to 0.21.0 it was com.pipecodes.work-journal.
ids="com.pipecodes.work-journal com.rafaelpassos.work-journal"
latest="https://github.com/rcpassos/work-journal-ai/releases/latest/download/latest.json"

fail() {
  echo "Work Journal was not installed: $1" >&2
  exit 1
}

# Whether anything has this name, a link that leads nowhere included.
exists() {
  [ -e "$1" ] || [ -L "$1" ]
}

# Renames $1 to $2, never into or over what is already there.
move() {
  ! exists "$2" && mv "$1" "$2"
}

# Whether this is a copy of the app itself. Only these are ever moved or deleted.
is_work_journal() {
  [ -d "$1" ] && [ ! -L "$1" ] || return 1
  found=$(plutil -extract CFBundleIdentifier raw -o - "$1/Contents/Info.plist" 2>/dev/null) || return 1
  for id in $ids; do
    [ "$found" != "$id" ] || return 0
  done
  return 1
}

# Whether this is a version the installer kept: a copy of the app, under one of
# the names above. The glob that finds them also finds .previous.newer-notes.txt.
is_kept() {
  if [ "$1" != "$unopened" ]; then
    suffix="${1#"$previous"}"
    [ -z "${suffix//.newer/}" ] || return 1
  fi
  is_work_journal "$1"
}

# Sets kept to the version to go back to, or to nothing: the newest one that was
# moved aside, and one that did not open only when there is no other.
find_kept() {
  kept=""
  for copy in "$unopened" "$previous" "$previous".newer*; do
    ! is_kept "$copy" || kept="$copy"
  done
}

# Runs however the installer ends. If the app is missing and a version is kept,
# the new one never took its place. What is in the staging folder is lost here.
finish() {
  trap '' HUP INT TERM
  find_kept
  if [ -n "$kept" ] && ! exists "$app"; then
    if mv "$kept" "$app"; then
      echo "The version you had is back at $app." >&2
    else
      echo "The version you had could not be put back, but it is safe. To restore it, run:" >&2
      echo "  mv \"$kept\" \"$app\"" >&2
    fi
  fi
  if exists "$app"; then
    for copy in "$unopened" "$previous" "$previous".newer*; do
      ! is_kept "$copy" || echo "A version of Work Journal is still at $copy." >&2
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
  is_work_journal "$new" &&
    executable=$(plutil -extract CFBundleExecutable raw -o - "$new/Contents/Info.plist") &&
    [ -f "$new/Contents/MacOS/$executable" ] && [ -x "$new/Contents/MacOS/$executable" ] ||
    fail "the download is not a complete app. Try again later."

  # Where the installed version goes, settled before anything is touched.
  aside=""
  if exists "$app"; then
    is_work_journal "$app" ||
      fail "what is at $app is not a whole copy of Work Journal, so it was left alone. Move it somewhere else and run this again."
    find_kept
    case "$kept" in
      "$previous"*)
        aside="$kept.newer"
        [ ! "$mark" -ef "$app/Contents/Info.plist" ] || aside="$unopened"
        ;;
      *) aside="$previous" ;;
    esac
    # Something else may have that name. The next one along is still the newest.
    while exists "$aside" && ! is_kept "$aside"; do
      [ "$aside" != "$unopened" ] ||
        fail "what is at $unopened was not put there by this installer. Move it somewhere else and run this again."
      aside="$aside.newer"
    done
  fi

  for id in $ids; do
    osascript -e "if application id \"$id\" is running then quit application id \"$id\"" 2>/dev/null || true
  done

  if [ -n "$aside" ]; then
    # Only the last one that did not open is kept, or they would pile up.
    if [ "$aside" = "$unopened" ] && is_kept "$unopened"; then
      mv "$unopened" "$staging/replaced" || fail "could not move $unopened out of the way."
    fi
    move "$app" "$aside" || fail "could not move $app out of the way."
  fi
  move "$new" "$app" || fail "could not move the new version to $app."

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

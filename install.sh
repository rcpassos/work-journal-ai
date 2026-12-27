#!/bin/bash
# Installs Work Journal, or updates it. macOS only quarantines what a browser
# downloads, so an app fetched this way opens without a paid Apple signature.
#
# Everything is in a function called on the last line, so a script that was cut
# short while downloading does nothing.
set -euo pipefail

applications="/Applications"
app="$applications/Work Journal.app"
# The version to go back to, kept until a new one has opened. It has no .app at
# the end so that macOS does not take it for a second copy.
previous="$app.previous"
latest="https://github.com/rcpassos/work-journal-ai/releases/latest/download/latest.json"

fail() {
  echo "Work Journal was not installed: $1" >&2
  exit 1
}

# Runs however the installer ends. If the app is missing and the previous one is
# there, the new one never took its place.
finish() {
  trap '' HUP INT TERM
  if [ -e "$previous" ] && [ ! -e "$app" ]; then
    if mv "$previous" "$app"; then
      echo "The version you had is back at $app." >&2
    else
      echo "The version you had could not be put back, but it is safe. To restore it, run:" >&2
      echo "  mv \"$previous\" \"$app\"" >&2
    fi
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
    # With a version already kept, the app beside it was never seen to open.
    aside="$previous"
    [ ! -e "$previous" ] || aside="$staging/unopened"
    mv "$app" "$aside" || fail "could not move $app out of the way."
  fi
  mv "$new" "$app" || fail "could not move the new version to $app."

  if ! open "$app"; then
    [ ! -e "$previous" ] || echo "The version you had is still at $previous." >&2
    echo "Work Journal was installed at $app, but it did not open." >&2
    exit 1
  fi
  # Deleted with the staging folder, so that what is at $previous is always whole.
  [ ! -e "$previous" ] || mv "$previous" "$staging/previous"
}

main

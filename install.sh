#!/bin/bash
# Installs Work Journal, or updates it. macOS only quarantines what a browser
# downloads, so an app fetched this way opens without a paid Apple signature.
set -euo pipefail

app="/Applications/Work Journal.app"
latest="https://github.com/rcpassos/work-journal-ai/releases/latest/download/latest.json"
folder=$(mktemp -d)
trap 'rm -rf "$folder"' EXIT

curl -fsSL "$latest" -o "$folder/latest.json"
url=$(plutil -extract platforms.darwin-aarch64.url raw -o - "$folder/latest.json")
curl -fL --progress-bar -H "Accept: application/octet-stream" "$url" | tar -xz -C "$folder"

# Up to 0.21.0 the app was com.pipecodes.work-journal.
for id in com.pipecodes.work-journal com.rafaelpassos.work-journal; do
  osascript -e "if application id \"$id\" is running then quit application id \"$id\"" 2>/dev/null || true
done
rm -rf "$app"
mv "$folder/Work Journal.app" "$app"
open "$app"

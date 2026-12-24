#!/bin/bash
# Registers the helper with Chrome. Safe to run again (it updates the helper).
set -euo pipefail

HOST_NAME="com.amirali.yt_downloader"
EXTENSION_ID="makkhffenfdomjhohgimbeclfbdcceno"
SOURCE_DIR="$(cd "$(dirname "$0")" && pwd)"
# Copied out of Desktop/Documents: macOS can stop Chrome from running files there.
APP_DIR="$HOME/Library/Application Support/YT Video Downloader"
CHROME_DIR="${1:-$HOME/Library/Application Support/Google/Chrome}/NativeMessagingHosts"

export PATH="/opt/homebrew/bin:/usr/local/bin:/opt/homebrew/opt/ffmpeg-full/bin:$PATH"
for tool in yt-dlp ffmpeg; do
  if ! command -v "$tool" >/dev/null; then
    echo "$tool was not found. Run this first: brew install $tool" >&2
    exit 1
  fi
done

mkdir -p "$APP_DIR" "$CHROME_DIR"
install -m 755 "$SOURCE_DIR/host.py" "$APP_DIR/host.py"
cat > "$CHROME_DIR/$HOST_NAME.json" <<JSON
{
  "name": "$HOST_NAME",
  "description": "YT Video Downloader helper",
  "path": "$APP_DIR/host.py",
  "type": "stdio",
  "allowed_origins": ["chrome-extension://$EXTENSION_ID/"]
}
JSON
echo "Helper registered. Now load or reload the extension in Chrome."

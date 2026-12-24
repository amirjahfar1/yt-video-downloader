#!/bin/bash
# Helper ko Chrome ke sath register karta hai. Dobara chalana safe hai (update ho jata hai).
set -euo pipefail

HOST_NAME="com.amirali.yt_downloader"
EXTENSION_ID="makkhffenfdomjhohgimbeclfbdcceno"
SOURCE_DIR="$(cd "$(dirname "$0")" && pwd)"
# Desktop se bahar copy: macOS Chrome ko Desktop ki files chalane se rok sakta hai.
APP_DIR="$HOME/Library/Application Support/YT Video Downloader"
CHROME_DIR="${1:-$HOME/Library/Application Support/Google/Chrome}/NativeMessagingHosts"

export PATH="/opt/homebrew/bin:/usr/local/bin:/opt/homebrew/opt/ffmpeg-full/bin:$PATH"
for tool in yt-dlp ffmpeg; do
  if ! command -v "$tool" >/dev/null; then
    echo "$tool nahi mila. Pehle ye chalayen: brew install $tool" >&2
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
echo "Helper register ho gaya. Ab extension ko reload karein."

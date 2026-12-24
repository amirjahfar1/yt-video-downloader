# YT Video Downloader

A Chrome extension for Mac and Windows that adds a **Download** button to YouTube videos. Pick a quality (up to 4K) or MP3, or download a whole playlist or selected videos from a channel. The interface is in Roman Urdu. [Roman Urdu guide](README.md)

It needs a small local helper, because YouTube serves HD video and audio as separate, changing streams. The helper runs [yt-dlp](https://github.com/yt-dlp/yt-dlp) and ffmpeg on your own computer.

## Setup

Click **Code → Download ZIP**, unzip it, and keep the folder somewhere permanent. Chrome runs the extension from there.

### Mac

1. Install [Homebrew](https://brew.sh) if you don't have it.
2. In Terminal:
   ```bash
   brew install yt-dlp ffmpeg
   ```
3. Type `bash ` (with a trailing space), drag `native/install.sh` into the Terminal window, and press Enter.

### Windows 10 / 11

1. In PowerShell (the second command also installs ffmpeg and deno):
   ```powershell
   winget install Python.Python.3.13
   ```
   ```powershell
   winget install yt-dlp.yt-dlp
   ```
2. Double-click `native\install.bat`. If Windows shows "protected your PC", choose **More info → Run anyway**.

### Both: load it in Chrome

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and choose the folder that contains `manifest.json`.
3. Refresh any open YouTube tabs.

Files are saved in `Downloads/YouTube`. Playlists and channels get their own folder.

## Troubleshooting

- **Downloads suddenly fail:** update yt-dlp with `brew upgrade yt-dlp` (Mac) or `winget upgrade yt-dlp.yt-dlp` (Windows).
- **"Helper installed nahi hai" (helper not installed):** run the installer again, then reload the extension.
- Private, members-only, age-restricted, DRM-protected and live videos are not supported.

## Please note

Only download videos you have the right to: your own, Creative Commons, or with permission. YouTube's terms generally don't allow downloading. This project is not affiliated with YouTube or Google.

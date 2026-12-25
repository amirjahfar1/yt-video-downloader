# Video Downloader

A Google Chrome extension for Mac and Windows that adds a **Download** button to videos on YouTube, Instagram, X, TikTok, Facebook, Pinterest and more. Click it, choose a quality, and the video downloads. On YouTube it can also download whole playlists and selected videos from a channel.

## Supported sites

| Site | Download button on videos |
|---|---|
| YouTube | Videos, Shorts, playlists and channels |
| Instagram | Public posts and reels |
| X (Twitter) | Posts |
| TikTok | Videos |
| Facebook | Public videos and reels |
| Pinterest | Video pins |
| LinkedIn, Dailymotion, Twitch, Bilibili, Bluesky | Videos and clips |

**Right-click:** right-click any video, or a link to one, and choose **Download video**. Hold Shift to get the site's own menu instead.

**Any other site:** click the extension's toolbar icon, paste the link to the video, and click **Get video**. This works on the many sites that [yt-dlp supports](https://github.com/yt-dlp/yt-dlp/blob/master/supportedsites.md).

The extension doesn't use your logins. Private posts, and sites that only show videos to signed-in users (such as Reddit and most of Vimeo), can't be downloaded.

## Features

- Every quality the site offers, up to 4K/8K on YouTube, or audio only as MP3.
- **YouTube playlists:** choose a quality, untick what you don't want, and download. Everything goes into one folder, in order.
- **YouTube channels:** open a channel's Videos, Shorts or Live tab, click **Download channel videos**, and pick videos. They load 200 at a time.
- **Live progress:** a percentage, or a count such as `2/20 (5%)` for playlists. Two videos download at once while the next four are checked in the background.
- **Default quality is 1080p** for playlists and channels. A video without 1080p downloads in the next lower quality, such as 720p.
- **Stop** a single video or a whole playlist at any time.
- **Resumes by itself** after a Chrome restart or extension reload. A video that was halfway starts again from the beginning. Videos you stopped stay stopped.
- **Open folder:** when a download finishes, one click opens its folder with the video selected.
- **Remembers downloads:** finished videos show **Downloaded**. Downloading again creates a new copy and never replaces the old file.

Files are saved in your Downloads folder, with one folder per site: `Downloads/YouTube`, `Downloads/Instagram`, `Downloads/X` and so on. YouTube playlists and channels get their own folder inside `Downloads/YouTube`.

## Setup

You need Google Chrome and a few free tools. You only do this once.

**Get the files first:** click **Code → Download ZIP** on this page, unzip it, and keep the folder somewhere permanent, such as Documents. Chrome runs the extension from that folder, so don't move or delete it later.

### Mac

1. Install [Homebrew](https://brew.sh) if you don't have it.
2. Open Terminal and install the tools:
   ```bash
   brew install yt-dlp ffmpeg
   ```
3. In Terminal, type `bash` followed by a space, drag the `install.sh` file from the `native` folder into the window, and press Enter. You should see "Helper registered".
4. Continue with **Load it in Chrome** below.

### Windows 10 / 11

1. Open **PowerShell** from the Start menu and run these two commands. The second one also installs ffmpeg and deno.
   ```powershell
   winget install Python.Python.3.13
   ```
   ```powershell
   winget install yt-dlp.yt-dlp
   ```
2. Open the `native` folder and double-click **install.bat**. If Windows says it "protected your PC", choose **More info → Run anyway**. You should see "Helper registered". If a tool is missing, the installer tells you which command to run.
3. Continue with **Load it in Chrome** below.

### Load it in Chrome (Mac and Windows)

1. Open `chrome://extensions` and turn on **Developer mode** at the top right.
2. Click **Load unpacked** and choose the folder that contains `manifest.json`.
3. Refresh any tabs that were already open.
4. Open a video. The **Download** button is at its top left.

### Updating

Replace the files in the same folder with the new ZIP, run the installer (`install.sh` or `install.bat`) again, then click reload on the extension in `chrome://extensions`.

### Uninstalling

Remove the extension in `chrome://extensions`, then delete the helper folder:

- Mac: `~/Library/Application Support/YT Video Downloader`
- Windows: `%LOCALAPPDATA%\YT Video Downloader`

## Why does it need a helper?

Many sites, YouTube above all, serve video and audio as separate streams with links that keep changing, so an extension alone can't download them reliably. The extension talks to a small helper on your computer (`native/host.py`), which downloads with [yt-dlp](https://github.com/yt-dlp/yt-dlp) and joins video and audio with ffmpeg.

## Troubleshooting

- **Downloads suddenly fail:** these sites change often, so update yt-dlp. Mac: `brew upgrade yt-dlp`. Windows: `winget upgrade yt-dlp.yt-dlp`.
- **"The helper is not installed":** run the installer again, then reload the extension.
- **You edited `native/host.py`:** run the installer again. Chrome runs an installed copy, not this file.
- **A 1440p/4K file won't play:** those files usually use the AV1 codec, which older players don't support. Try [VLC](https://www.videolan.org). Files up to 1080p are normally H.264, which plays almost everywhere.
- **No button on a video:** close any login pop-up that covers it, or copy the link of the post and paste it into the popup.
- Private, members-only, age-restricted, DRM-protected and live videos are not supported.

## Please note

Only download videos you have the right to: your own, Creative Commons, or with permission. The terms of YouTube and most other sites generally don't allow downloading, and the Chrome Web Store doesn't accept extensions that download from YouTube, so this one is meant for personal use. It is not affiliated with any of these sites.

## Files

| File | Purpose |
|---|---|
| `common.js`, `content.css` | Shared interface: quality list, progress, messages |
| `content.js` | YouTube: button, playlist and channel panel |
| `social.js` | Other sites: button on each video |
| `menu.js` | Panel for the right-click menu |
| `background.js` | Download list and connection to the helper |
| `popup.html`, `popup.js`, `popup.css` | Toolbar popup: paste a link, progress, stop, retry |
| `native/host.py` | Helper that runs yt-dlp |
| `native/install.sh` | Registers the helper on Mac |
| `native/install.bat`, `native/install.ps1` | Register the helper on Windows |
| `tests/host_test.py` | Helper tests: `python3 tests/host_test.py` |
| `generate-icons.py` | Generates the icons (needs Pillow) |

## License

[MIT](LICENSE)

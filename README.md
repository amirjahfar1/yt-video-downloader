# YT Video Downloader

[English setup guide](README.en.md)

Mac aur Windows par Google Chrome ke liye.

YouTube par chalti hui video ke upar **Download** button lagata hai. Button dabao, quality chuno, video download. Poori playlist ka option bhi hai.

## Kya karta hai

- Video ki sab available qualities (144p se 4K/8K tak) file size ke sath, ya sirf MP3.
- **Poori playlist**: quality chuno, jo videos nahi chahiye un ka tick hatao, download. Playlist page (`/playlist`) par bhi button aata hai.
- **Channel**: channel page par "Channel videos download" button se videos chuno (Videos, Shorts ya Live, jo tab khula ho). Ek dafa me 200 aati hain, neeche "Aur purani videos dikhayen" hai.
- Ek se zyada videos ki progress **2/20 (5%)** ki tarah button par, list me (chalti video highlight aur us ke neeche bar), page ke neeche kone me aur popup me nazar aati hai.
- **Stop**: progress card par "Stop" (playlist ho to baqi sab ruk jati hain, jo aa chuki wo rehti hain), ya video ke upar wale button par hover karke "Stop". Popup me bhi hai.
- Playlist ki videos khud download hoti hain, play karne ki zaroorat nahi. 2 ek sath chalti hain aur agli 4 ki quality pehle se background me check hoti rehti hai.
- Playlist/channel me default quality 1080p hai. Jis video me 1080p na ho wo 720p me (wo bhi na ho to us se neeche) aati hai.
- YouTube Shorts par bhi chalta hai.
- Jo video download ho chuki ho us par **Downloaded** likha aata hai, hover par **Download again**. Dobara download purani file ko replace nahi karti, `(2)` wali nayi copy banti hai. Playlist me aisi videos ka tick pehle se band hota hai.
- Toolbar icon par click: sab downloads ki progress, cancel, dobara try, aur file dikhane ka option.
- Files yahan aati hain: `Downloads/YouTube/`, playlist ki apne naam ke folder me number ke sath, channel ki channel ke naam ke folder me.

## Install

Google Chrome chahiye, aur neeche wale free tools. Sab kuch sirf ek dafa karna hai.

**Pehle files lein:** is page par **Code → Download ZIP** dabayen, ZIP kholein, aur folder kisi pakki jagah rakhein (jaise Documents). Baad me folder delete ya move na karein, Chrome extension wahin se chalata hai.

### Mac

1. **Homebrew** agar nahi hai to [brew.sh](https://brew.sh) se install karein.
2. Terminal kholein aur tools install karein:
   ```bash
   brew install yt-dlp ffmpeg
   ```
3. Terminal me `bash ` likhein (aakhir me space), phir `native` folder ki `install.sh` file ko Terminal window par kheench kar chhor dein, aur Enter dabayen. "Helper register ho gaya" likha aana chahiye.
4. Neeche **Chrome me lagayen** wale steps karein.

### Windows 10 / 11

1. Start menu se **PowerShell** kholein aur ye do commands chalayen. Doosri ke sath ffmpeg aur deno khud aa jate hain:
   ```powershell
   winget install Python.Python.3.13
   ```
   ```powershell
   winget install yt-dlp.yt-dlp
   ```
2. `native` folder me **install.bat** par double-click karein. Windows "protected your PC" kahe to **More info → Run anyway**. "Helper register ho gaya" likha aana chahiye. Koi tool kam ho to ye us ki command khud bata deta hai.
3. Neeche **Chrome me lagayen** wale steps karein.

### Chrome me lagayen (dono ke liye)

1. `chrome://extensions` kholein aur upar right me **Developer mode** on karein.
2. **Load unpacked** dabayen aur wo folder chunein jis me `manifest.json` hai.
3. YouTube ke jo tabs pehle se khule hain unhein refresh karein.
4. Koi video kholein: us ke upar left me **Download** button hoga.

### Update karna

Naya ZIP usi folder me replace karein, installer (`install.sh` ya `install.bat`) dobara chalayen, phir `chrome://extensions` me extension ka reload dabayen.

### Hatana

`chrome://extensions` se extension Remove karein, phir helper ka folder delete karein:
- Mac: `~/Library/Application Support/YT Video Downloader`
- Windows: `%LOCALAPPDATA%\YT Video Downloader`

## Helper kyun chahiye?

YouTube HD video aur audio alag alag, badalte hue links se deta hai. Sirf extension se ye reliably download nahi hota. Is liye extension aap ke computer par ek chhote helper (`native/host.py`) se baat karti hai jo `yt-dlp` se download aur `ffmpeg` se video + audio jorta hai.

## Masla ho to

- **Downloads achanak fail hone lagein** (YouTube aksar cheezen badalta hai), to yt-dlp update karein. Mac: `brew upgrade yt-dlp`. Windows: `winget upgrade yt-dlp.yt-dlp`.
- **"Helper installed nahi hai"**: installer dobara chalayen, phir extension reload karein.
- **`native/host.py` badla ho**: installer dobara chalana zaroori hai, kyun ke Chrome helper ki copy chalata hai, ye file nahi.
- Private, members-only, age-restricted, DRM aur live videos download nahi hotin.
- 1440p/4K files AV1 codec me hoti hain. Purane Mac ke QuickTime ya Windows ke player me na chalein to VLC use karo. 1080p tak aam tor par H.264 hoti hai jo har jagah chalti hai.
- YouTube ka page reload ya tab band karne se downloads nahi rukti.
- Extension reload ho ya Chrome band ho jaye to downloads rukti hain, magar dobara chalte hi baqi videos khud shuru ho jati hain. Jo video beech me thi wo shuru se aati hai. Stop ki hui videos khud nahi chaltin.

Sirf wahi videos download karo jin ka tumhe haq hai (apni, Creative Commons, ya ijazat wali). YouTube ki terms aam tor par downloading ki ijazat nahi detin, aur Chrome Web Store aisi extensions qubool nahi karta, is liye ye personal use ke liye hai.

## Files

| File | Kaam |
|---|---|
| `content.js` / `content.css` | Player ke upar button aur quality/playlist panel |
| `background.js` | Downloads ki list, helper se rabta |
| `popup.*` | Toolbar popup: progress, cancel, retry |
| `native/host.py` | Helper: yt-dlp chalata hai |
| `native/install.sh` | Mac: helper ko Chrome me register karta hai |
| `native/install.bat` / `install.ps1` | Windows: wahi kaam |
| `tests/host_test.py` | Helper ke tests: `python3 tests/host_test.py` |
| `generate-icons.py` | Icons banata hai (Pillow chahiye) |

#!/usr/bin/python3
"""Chrome native messaging host: extension ki requests par yt-dlp chalata hai.

Protocol (dono taraf 4-byte length + JSON):
  request : {reqId, type: ping|formats|playlist|download|cancel|reveal, ...}
  response: {reqId, ok, data | error}
  event   : {event: "job", jobId, status, ...}

Extension se kabhi URL, path ya command-line args nahi liye jate, sirf IDs aur
quality. Wo yahan validate hoti hain aur URL yahin banta hai.
"""
import json
import os
import re
import shutil
import signal
import struct
import subprocess
import sys
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import quote

VERSION = "1.4.0"
WINDOWS = os.name == "nt"
MAX_PARALLEL = 2
LOOKAHEAD = 4  # queue ki itni agli videos ki quality pehle se check; zyada par YouTube block kar sakta hai
INFO_TTL = 3600
DOWNLOAD_ROOT = os.path.expanduser("~/Downloads/YouTube")
if WINDOWS:  # install.ps1 host.bat me tools ke folders PATH me daal deta hai
    SEARCH_PATH = os.environ.get("PATH", "")
else:  # Mac par Chrome bohat chhota PATH deta hai, is liye apna set karte hain.
    SEARCH_PATH = os.pathsep.join([
        "/opt/homebrew/bin", "/usr/local/bin", "/opt/homebrew/opt/ffmpeg-full/bin",
        "/opt/homebrew/opt/ffmpeg/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"])
INSTALL_HELP = {
    "yt-dlp": "winget install yt-dlp.yt-dlp" if WINDOWS else "brew install yt-dlp",
    "ffmpeg": "winget install yt-dlp.FFmpeg" if WINDOWS else "brew install ffmpeg"}
UPDATE_HELP = "winget upgrade yt-dlp.yt-dlp" if WINDOWS else "brew upgrade yt-dlp"
# Alag process group taake stop par ffmpeg bhi ruke; Windows par kaali console window na khule.
SPAWN = {"creationflags": 0x08000000} if WINDOWS else {"start_new_session": True}
# Windows me poora path 260 characters se bara nahi ho sakta.
MAX_TITLE, MAX_FOLDER = (80, 60) if WINDOWS else (140, 120)
ENV = dict(os.environ, PATH=SEARCH_PATH, PYTHONIOENCODING="utf-8", LC_ALL="en_US.UTF-8")

VIDEO_ID = re.compile(r"[\w-]{11}", re.ASCII)
LIST_ID = re.compile(r"[\w-]{2,64}", re.ASCII)
# @handle (Urdu/Arabic waghera bhi ho sakta hai) ya channel/UC..., c/naam, user/naam
CHANNEL = re.compile(r"@[\w.\-\u00b7\u200c\u200d]{1,100}|(?:channel|c|user)/[\w.\-]{1,100}")
CHANNEL_TABS = ("videos", "shorts", "streams")
CHANNEL_PAGE = 200
JOB_ID = re.compile(r"[\w-]{1,64}", re.ASCII)


class UserError(Exception):
    """Aisa error jo seedha user ko dikhaya ja sakta hai."""


def check(pattern, value, name):
    if not isinstance(value, str) or not pattern.fullmatch(value):
        raise UserError("Galat %s." % name)
    return value


def tool(name):
    path = shutil.which(name, path=SEARCH_PATH)
    if not path:
        raise UserError("%s installed nahi hai. Terminal me chalayen: %s" % (name, INSTALL_HELP.get(name, INSTALL_HELP["ffmpeg"])))
    return path


# ---------- yt-dlp ----------

ERRORS = [
    ("not a bot", "YouTube ne filhal is connection ko rok diya hai (bot check). Thori der baad try karein."),
    ("confirm your age", "Ye video age-restricted hai, login ke baghair download nahi hoti."),
    ("private video", "Ye video private hai."),
    ("members-only", "Ye video sirf channel members ke liye hai."),
    ("drm protected", "Ye video DRM protected hai, download nahi ho sakti."),
    ("playlist does not exist", "Playlist nahi mili, ya private hai."),
    ("does not have a", "Is channel ke is tab me videos nahi hain. Channel ka Videos, Shorts ya Live tab khol kar try karein."),
    ("video unavailable", "Ye video available nahi hai."),
    ("http error 403", "YouTube ne download rok diya (403). Terminal me ye chala kar dobara try karein: " + UPDATE_HELP),
    ("no space left", "Disk me jagah nahi hai."),
    ("failed to resolve", "Internet connection check karein."),
]


def friendly(stderr):
    lowered = stderr.lower()
    for needle, text in ERRORS:
        if needle in lowered:
            return text
    lines = [line for line in stderr.splitlines() if line.startswith("ERROR:")]
    return (lines[-1][6:].strip() if lines else "yt-dlp fail ho gaya.")[:300]


def kill(proc):
    if WINDOWS:
        subprocess.run(["taskkill", "/F", "/T", "/PID", str(proc.pid)], stdin=subprocess.DEVNULL,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False, **SPAWN)
        return
    try:
        os.killpg(proc.pid, signal.SIGTERM)
    except (ProcessLookupError, PermissionError):
        pass


def ytdlp_json(args, timeout, on_start=None):
    proc = subprocess.Popen(
        [tool("yt-dlp"), "--ignore-config", "--no-warnings", "--encoding", "utf-8",
         "--socket-timeout", "20", "-J"] + args,
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        env=ENV, **SPAWN)
    if on_start:
        on_start(proc)
    try:
        out, err = proc.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        kill(proc)
        proc.communicate()
        raise UserError("YouTube ne waqt par jawab nahi diya. Dobara try karein.")
    if proc.returncode != 0:
        raise UserError(friendly(err.decode("utf-8", "replace")))
    return json.loads(out)


_info_cache = {}
_info_lock = threading.Lock()
_video_locks = {}


def video_info(video_id, on_start=None):
    # Ek video ka ek hi lookup: advance check chal raha ho to usi ka intezar karo.
    with _info_lock:
        video_lock = _video_locks.setdefault(video_id, threading.Lock())
    with video_lock:
        with _info_lock:
            hit = _info_cache.get(video_id)
        if hit and time.time() - hit[0] < INFO_TTL:
            return hit[1]
        return fetch_info(video_id, on_start)


def fetch_info(video_id, on_start):
    info = ytdlp_json(["--no-playlist", "https://www.youtube.com/watch?v=" + video_id], 90, on_start)
    if info.get("is_live") or info.get("live_status") == "is_upcoming":
        raise UserError("Live ya upcoming video download nahi hoti, stream khatam hone ke baad try karein.")
    with _info_lock:
        if len(_info_cache) >= 20:
            _info_cache.pop(min(_info_cache, key=lambda key: _info_cache[key][0]))
        _info_cache[video_id] = (time.time(), info)
    return info


# ---------- Format selection ----------

def size_of(fmt, duration):
    if not fmt:
        return 0
    size = fmt.get("filesize") or fmt.get("filesize_approx")
    if not size and fmt.get("tbr") and duration:
        size = fmt["tbr"] * 125 * duration
    return int(size or 0)


def quality_of(fmt):
    """YouTube wala label (1080 waghera). Shorts/ultra-wide me height label se alag hoti hai."""
    match = re.match(r"(\d{3,4})p", fmt.get("format_note") or "")
    if match:
        return int(match.group(1))
    sides = [side for side in (fmt.get("width"), fmt.get("height")) if side]
    return min(sides) if sides else 0


def codec_rank(fmt):
    # H.264 har player me chalta hai; us se upar (1440p+) AV1 ko VP9 par tarjeeh.
    codec = fmt.get("vcodec") or ""
    return 3 if codec.startswith("avc1") else 2 if codec.startswith("av01") else 1


def best_audio(info):
    pool = [f for f in info.get("formats", []) if f.get("vcodec") == "none" and f.get("ext") != "mhtml"]

    def score(f):
        return (f.get("language_preference") or -1,  # original zaban, dubbed nahi
                (f.get("acodec") or "").startswith("mp4a"),
                "drc" not in f["format_id"],
                (f.get("audio_channels") or 2) <= 2,
                f.get("protocol") == "https",
                f.get("abr") or f.get("tbr") or 0)
    return max(pool, key=score) if pool else None


def best_videos(info):
    """{quality: us quality ka sab se munasib format}"""
    best = {}
    for f in info.get("formats", []):
        if f.get("vcodec") in (None, "none") or f.get("ext") == "mhtml" or f.get("has_drm"):
            continue
        quality = quality_of(f)
        if not quality:
            continue
        score = ((f.get("dynamic_range") or "SDR") == "SDR", round(f.get("fps") or 0),
                 codec_rank(f), f.get("protocol") == "https", f.get("acodec") == "none",
                 f.get("tbr") or 0)
        if quality not in best or score > best[quality][0]:
            best[quality] = (score, f)
    return {quality: pair[1] for quality, pair in best.items()}


def needs_audio(video):
    return video.get("acodec") in (None, "none")


def pick(info, wanted, audio_only):
    """(format selector, total bytes, label)"""
    audio, duration = best_audio(info), info.get("duration")
    if audio_only:
        if not audio:
            raise UserError("Is video me alag audio nahi hai.")
        return audio["format_id"], size_of(audio, duration), "MP3"
    videos = best_videos(info)
    if not videos:
        raise UserError("Is video ka koi downloadable format nahi mila.")
    # Maangi hui quality, warna us se neeche wali sab se achi, warna sab se choti.
    quality = max([q for q in videos if q <= wanted], default=min(videos))
    video = videos[quality]
    selector, total = video["format_id"], size_of(video, duration)
    if needs_audio(video) and audio:
        selector += "+" + audio["format_id"]
        total += size_of(audio, duration)
    return selector, total, "%dp" % quality


def list_formats(video_id):
    info = video_info(video_id)
    audio = best_audio(info)
    items = []
    for quality, video in sorted(best_videos(info).items(), reverse=True):
        items.append({"quality": quality, "fps": round(video.get("fps") or 0),
                      "size": pick(info, quality, False)[1]})
    return {"videoId": video_id, "title": info.get("title"), "formats": items,
            "hasAudio": bool(audio), "audioSize": size_of(audio, info.get("duration"))}


def list_playlist(list_id, video_id):
    if list_id.startswith("RD") and video_id:  # YouTube Mix khatam nahi hoti, is liye 50 tak
        args = ["-I", "1:50", "https://www.youtube.com/watch?v=%s&list=%s" % (video_id, list_id)]
    else:
        args = ["https://www.youtube.com/playlist?list=" + list_id]
    info = ytdlp_json(["--flat-playlist", "--yes-playlist"] + args, 180)
    videos = flat_videos(info)
    if not videos:
        raise UserError("Is playlist me koi download hone wali video nahi mili.")
    return {"listId": list_id, "title": info.get("title") or list_id, "videos": videos}


def list_channel(channel, tab, start):
    """Channel ki videos, nayi se purani, ek waqt me CHANNEL_PAGE."""
    if tab not in CHANNEL_TABS or type(start) is not int or not 1 <= start <= 100000:
        raise UserError("Galat channel request.")
    url = "https://www.youtube.com/%s/%s" % (quote(channel, safe="@/"), tab)
    info = ytdlp_json(["--flat-playlist", "-I", "%d:%d" % (start, start + CHANNEL_PAGE - 1), url], 180)
    videos = flat_videos(info)
    if not videos and start == 1:
        raise UserError("Is channel par koi download hone wali video nahi mili.")
    return {"title": info.get("channel") or info.get("uploader") or channel, "videos": videos,
            "next": start + CHANNEL_PAGE if len(info.get("entries") or []) >= CHANNEL_PAGE else None}


def flat_videos(info):
    videos, seen = [], set()
    for entry in info.get("entries") or []:
        vid = (entry or {}).get("id") or ""
        if vid in seen or not VIDEO_ID.fullmatch(vid):
            continue
        if entry.get("title") in ("[Private video]", "[Deleted video]"):
            continue
        seen.add(vid)
        videos.append({"id": vid, "title": (entry.get("title") or vid)[:100],
                       "duration": entry.get("duration")})
    return videos


# ---------- Downloads ----------

def safe_folder(name):
    name = re.sub(r'[/\\:*?"<>|$\x00-\x1f]', "_", name).strip(" .")
    return name.encode("utf-8")[:MAX_FOLDER].decode("utf-8", "ignore").strip(" .") or "Playlist"


_move_lock = threading.Lock()


def move_unique(source, folder):
    """Pehle se maujood file kabhi replace nahi hoti: nayi copy "naam (2).mp4" banti hai."""
    stem, ext = os.path.splitext(os.path.basename(source))
    with _move_lock:
        os.makedirs(folder, exist_ok=True)
        target, copy = os.path.join(folder, stem + ext), 2
        while os.path.lexists(target):
            target = os.path.join(folder, "%s (%d)%s" % (stem, copy, ext))
            copy += 1
        shutil.move(source, target)
    return target


def history(_msg):
    """Folder me pehle se maujood videos ki IDs (file ke naam me [ID] hoti hai)."""
    ids = set()
    for _dir, _subdirs, names in os.walk(DOWNLOAD_ROOT):
        for name in names:
            match = re.search(r"\[([\w-]{11})\](?: \(\d+\))?\.(?:mp4|mp3|mkv|webm|m4a)$", name, re.ASCII)
            if match:
                ids.add(match.group(1))
    return {"videoIds": sorted(ids)}


class Job:
    def __init__(self, msg):
        self.id = check(JOB_ID, msg.get("jobId"), "job ID")
        self.video_id = check(VIDEO_ID, msg.get("videoId"), "video ID")
        self.audio = msg.get("quality") == "mp3"
        self.quality = 0 if self.audio else msg.get("quality")
        if not self.audio and (type(self.quality) is not int or not 100 <= self.quality <= 9999):
            raise UserError("Galat quality.")
        self.folder = safe_folder(str(msg["playlistTitle"])) if msg.get("playlistTitle") else ""
        index = msg.get("index")
        self.index = index if type(index) is int and 0 < index < 100000 else 0
        self.canceled = False
        self.started = False
        self.prefetched = False
        self.proc = None
        self.lock = threading.Lock()

    def attach(self, proc):
        with self.lock:
            self.proc = proc
            if self.canceled:
                kill(proc)

    def cancel(self):
        with self.lock:
            self.canceled = True
            if self.proc and self.proc.poll() is None:
                kill(self.proc)

    def emit(self, status, **extra):
        send(dict(extra, event="job", jobId=self.id, status=status))

    def prefetch(self):
        """Baari aane se pehle quality check. Fail ho to download ke waqt dobara koshish hogi."""
        try:
            if self.canceled or self.started:
                return
            label = pick(video_info(self.video_id), self.quality, self.audio)[2]
            with self.lock:
                if not self.canceled and not self.started:
                    self.emit("queued", label=label)
        except Exception:
            pass

    def run(self):
        temp = path = info = None
        with self.lock:
            self.started = True
        look_ahead()
        try:
            if not self.canceled:
                self.emit("preparing")
                info = video_info(self.video_id, self.attach)
            if not self.canceled:
                temp = tempfile.mkdtemp(prefix="ytd-")
                path = self.download(info, temp)
            if self.canceled:
                self.emit("canceled")
            else:
                finished_paths[self.id] = path
                self.emit("done", percent=100, file=os.path.basename(path))
        except Exception as error:  # job ka har error user ko dikhna chahiye
            if self.canceled:
                self.emit("canceled")
            else:
                self.emit("error", error=str(error) or type(error).__name__)
        finally:
            if temp:  # sirf hamara apna banaya hua temp folder
                shutil.rmtree(temp, ignore_errors=True)
            jobs.pop(self.id, None)

    def download(self, info, temp):
        selector, total, label = pick(info, self.quality, self.audio)
        self.emit("downloading", percent=0, label=label, title=info.get("title"))
        info_file = os.path.join(temp, "info.json")
        with open(info_file, "w", encoding="utf-8") as handle:
            json.dump(info, handle)

        # Pehle temp me mukammal karo, phir move: na adhoori file dikhe, na purani replace ho.
        home = os.path.join(temp, "out")
        prefix = "%03d - " % self.index if self.index else ""
        args = [tool("yt-dlp"), "--ignore-config", "--no-warnings", "--encoding", "utf-8", "--load-info-json", info_file,
                "-f", selector, "--ffmpeg-location", tool("ffmpeg"),
                "-P", "home:" + home, "-P", "temp:" + temp,
                "-o", prefix + "%%(title).%dB - " % MAX_TITLE + label + " [%(id)s].%(ext)s",
                "--socket-timeout", "20", "--retries", "5", "--no-mtime",
                "--newline", "--progress", "--print", "after_move:FILE %(filepath)s",
                "--progress-template",
                "download:PROG %(progress.status)s %(progress.downloaded_bytes)s %(progress.speed)s",
                "--progress-template", "postprocess:POST"]
        if self.audio:
            args += ["-x", "--audio-format", "mp3", "--audio-quality", "0", "--embed-metadata"]
        else:
            args += ["--merge-output-format", "mp4"]

        err_path = os.path.join(temp, "stderr.txt")
        with open(err_path, "wb") as err_file:
            proc = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                    stderr=err_file, env=ENV, **SPAWN)
            self.attach(proc)
            path = self.follow(proc, total)
        if proc.wait() != 0 and not self.canceled:
            with open(err_path, encoding="utf-8", errors="replace") as handle:
                raise UserError(friendly(handle.read()))
        if not self.canceled and not (path and os.path.exists(path)):
            raise UserError("Download mukammal hua lekin file nahi mili.")
        if self.canceled:
            return None
        return move_unique(path, os.path.join(DOWNLOAD_ROOT, self.folder))

    def follow(self, proc, total):
        """yt-dlp ka output parh kar progress bhejo; final file ka path wapas karo."""
        path, finished, last, processing = None, 0, 0.0, False
        for raw in proc.stdout:
            line = raw.decode("utf-8", "replace").strip()
            if line.startswith("FILE "):
                path = line[5:]
            elif line.startswith("POST"):
                if not processing:
                    processing = True
                    self.emit("processing", percent=99)
            elif line.startswith("PROG "):
                status, done, speed = line.split()[1:4]
                done = int(float(done)) if done != "NA" else 0
                if status == "finished":  # video aur audio alag files hain: bytes jorte jao
                    finished += done
                    done = 0
                now = time.time()
                if now - last >= 0.5:
                    last = now
                    percent = min(99, round((finished + done) * 100 / total, 1)) if total else None
                    self.emit("downloading", percent=percent,
                              speed=None if speed == "NA" else int(float(speed)))
        return path


jobs = {}
finished_paths = {}
downloads = ThreadPoolExecutor(MAX_PARALLEL)
prefetches = ThreadPoolExecutor(2)
_look_lock = threading.Lock()


def look_ahead():
    with _look_lock:
        waiting = [job for job in list(jobs.values()) if not job.started and not job.canceled]
        for job in waiting[:LOOKAHEAD]:
            if not job.prefetched:
                job.prefetched = True
                prefetches.submit(job.prefetch)
lookups = ThreadPoolExecutor(4)


# ---------- Messaging ----------

_out_lock = threading.Lock()


def send(message):
    data = json.dumps(message).encode("utf-8")
    with _out_lock:
        try:
            sys.stdout.buffer.write(struct.pack("=I", len(data)) + data)
            sys.stdout.buffer.flush()
        except (BrokenPipeError, ValueError):
            pass


def read_message():
    header = sys.stdin.buffer.read(4)
    if len(header) < 4:
        return None
    return json.loads(sys.stdin.buffer.read(struct.unpack("=I", header)[0]))


def start_download(msg):
    job = Job(msg)
    jobs[job.id] = job
    job.emit("queued")
    downloads.submit(job.run)
    look_ahead()
    return {}


def cancel(msg):
    job = jobs.get(msg.get("jobId"))
    if job:
        job.cancel()
        if not job.proc:  # abhi queue me hai: UI ko foran batao
            job.emit("canceled")
    return {}


def reveal(msg):
    # Path extension se nahi aata: sirf hamari apni download ki hui file, warna folder.
    path = finished_paths.get(msg.get("jobId"))
    os.makedirs(DOWNLOAD_ROOT, exist_ok=True)
    found = bool(path) and os.path.exists(path)
    if WINDOWS:
        if found:
            subprocess.Popen('explorer /select,"%s"' % os.path.normpath(path))
        else:
            os.startfile(DOWNLOAD_ROOT)
    else:
        subprocess.run(["/usr/bin/open", "-R", path] if found else ["/usr/bin/open", DOWNLOAD_ROOT], check=False)
    return {}


def ping(_msg):
    tool("yt-dlp")
    tool("ffmpeg")
    return {"version": VERSION}


HANDLERS = {
    "ping": ping,
    "formats": lambda m: list_formats(check(VIDEO_ID, m.get("videoId"), "video ID")),
    "playlist": lambda m: list_playlist(
        check(LIST_ID, m.get("listId"), "playlist ID"),
        check(VIDEO_ID, m["videoId"], "video ID") if m.get("videoId") else None),
    "channel": lambda m: list_channel(
        check(CHANNEL, m.get("channel"), "channel"), m.get("tab"), m.get("start")),
    "download": start_download,
    "cancel": cancel,
    "reveal": reveal,
    "history": history,
}


def handle(msg):
    try:
        handler = HANDLERS.get(msg.get("type"))
        if not handler:
            raise UserError("Unknown request.")
        reply = {"ok": True, "data": handler(msg)}
    except Exception as error:
        reply = {"ok": False, "error": str(error) or type(error).__name__}
    send(dict(reply, reqId=msg.get("reqId")))


def main():
    while True:
        msg = read_message()
        if msg is None:
            break
        # Lambi lookups thread me; download/cancel tarteeb se, taake cancel pehle na pohnche.
        if msg.get("type") in ("formats", "playlist", "channel"):
            lookups.submit(handle, msg)
        else:
            handle(msg)
    # Chrome band ho gaya: chalte hue downloads bhi band karo.
    for job in list(jobs.values()):
        job.cancel()
    downloads.shutdown(wait=True)
    prefetches.shutdown(wait=True)
    os._exit(0)


if __name__ == "__main__":
    main()

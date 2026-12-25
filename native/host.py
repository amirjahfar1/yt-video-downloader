#!/usr/bin/python3
"""Chrome native messaging host: runs yt-dlp on request from the extension.

Protocol (4-byte length + JSON in both directions):
  request : {reqId, type: ping|formats|playlist|download|cancel|reveal, ...}
  response: {reqId, ok, data | error}
  event   : {event: "job", jobId, status, ...}

A video is named by its YouTube ID or, for other sites, by an https link. IDs and
links are validated here. Command-line arguments are never accepted, and file names
only to show a finished download inside the Downloads folder.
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
from urllib.parse import quote, urlsplit

VERSION = "2.2.0"
WINDOWS = os.name == "nt"
MAX_PARALLEL = 2
LOOKAHEAD = 4  # check this many queued videos ahead; more could get us blocked by YouTube
INFO_TTL = 3600
DOWNLOAD_ROOT = os.path.expanduser("~/Downloads/YouTube")
if WINDOWS:  # install.ps1 puts the tool folders on PATH in host.bat
    SEARCH_PATH = os.environ.get("PATH", "")
else:  # On Mac, Chrome passes a very short PATH, so set our own.
    SEARCH_PATH = os.pathsep.join([
        "/opt/homebrew/bin", "/usr/local/bin", "/opt/homebrew/opt/ffmpeg-full/bin",
        "/opt/homebrew/opt/ffmpeg/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"])
INSTALL_HELP = {
    "yt-dlp": "winget install yt-dlp.yt-dlp" if WINDOWS else "brew install yt-dlp",
    "ffmpeg": "winget install yt-dlp.FFmpeg" if WINDOWS else "brew install ffmpeg"}
UPDATE_HELP = "winget upgrade yt-dlp.yt-dlp" if WINDOWS else "brew upgrade yt-dlp"
# Own process group so stopping also stops ffmpeg; no console window on Windows.
SPAWN = {"creationflags": 0x08000000} if WINDOWS else {"start_new_session": True}
# Windows limits a full path to 260 characters.
MAX_TITLE, MAX_FOLDER = (80, 60) if WINDOWS else (140, 120)
ENV = dict(os.environ, PATH=SEARCH_PATH, PYTHONIOENCODING="utf-8", LC_ALL="en_US.UTF-8")

VIDEO_ID = re.compile(r"[\w-]{11}", re.ASCII)
LIST_ID = re.compile(r"[\w-]{2,64}", re.ASCII)
# @handle (may be non-Latin), or channel/UC..., c/name, user/name
CHANNEL = re.compile(r"@[\w.\-\u00b7\u200c\u200d]{1,100}|(?:channel|c|user)/[\w.\-]{1,100}")
CHANNEL_TABS = ("videos", "shorts", "streams")
CHANNEL_PAGE = 200
# Public host names only: no IP addresses, ports, logins or names inside the local network.
PUBLIC_HOST = re.compile(r"(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]")
PRIVATE_SUFFIXES = (".local", ".localhost", ".internal", ".lan", ".home", ".arpa", ".test")
SITES = [("instagram.com", "Instagram"), ("x.com", "X"), ("twitter.com", "X"), ("tiktok.com", "TikTok"),
         ("facebook.com", "Facebook"), ("fb.watch", "Facebook"), ("pin.it", "Pinterest"), ("linkedin.com", "LinkedIn"),
         ("dailymotion.com", "Dailymotion"), ("twitch.tv", "Twitch"), ("bilibili.com", "Bilibili"),
         ("bsky.app", "Bluesky"), ("reddit.com", "Reddit"), ("vimeo.com", "Vimeo")]
JOB_ID = re.compile(r"[\w-]{1,64}", re.ASCII)


class UserError(Exception):
    """An error that can be shown to the user as is."""


def check(pattern, value, name):
    if not isinstance(value, str) or not pattern.fullmatch(value):
        raise UserError("Invalid %s." % name)
    return value


def check_video(value):
    """A YouTube video ID, or an https link to a video on another site."""
    if isinstance(value, str) and VIDEO_ID.fullmatch(value):
        return value
    if isinstance(value, str) and len(value) <= 2000 and re.fullmatch(r"https://[\x21-\x7e]+", value):
        try:
            netloc = urlsplit(value).netloc.lower()
        except ValueError:
            netloc = ""
        if PUBLIC_HOST.fullmatch(netloc) and not netloc.endswith(PRIVATE_SUFFIXES):
            return value
    raise UserError("This is not a valid video link.")


def video_url(video):
    return video if video.startswith("https://") else "https://www.youtube.com/watch?v=" + video


def site_of(video):
    if not video.startswith("https://"):
        return "YouTube"
    host = urlsplit(video).netloc.lower()
    if re.search(r"(?:^|\.)pinterest\.[a-z.]+$", host):
        return "Pinterest"
    for domain, name in SITES:
        if host == domain or host.endswith("." + domain):
            return name
    return "Other videos"


def site_folder(video):
    return os.path.join(os.path.dirname(DOWNLOAD_ROOT), site_of(video))


def tool(name):
    path = shutil.which(name, path=SEARCH_PATH)
    if not path:
        raise UserError("%s is not installed. Run this in a terminal: %s" % (name, INSTALL_HELP.get(name, INSTALL_HELP["ffmpeg"])))
    return path


# ---------- yt-dlp ----------

ERRORS = [
    ("not a bot", "YouTube is blocking this connection for now (bot check). Try again later."),
    ("confirm your age", "This video is age-restricted and can't be downloaded without signing in."),
    ("private video", "This video is private."),
    ("members-only", "This video is for channel members only."),
    ("drm protected", "This video is DRM protected and can't be downloaded."),
    ("playlist does not exist", "Playlist not found, or it is private."),
    ("does not have a", "This channel tab has no videos. Open its Videos, Shorts or Live tab and try again."),
    ("video unavailable", "This video is unavailable."),
    ("http error 403", "The site refused the download (403). Run this in a terminal, then try again: " + UPDATE_HELP),
    ("ip address is blocked", "The site is blocking this video for your connection or country."),
    ("geo-restricted", "This video is not available in your country."),
    ("no video could be found", "There is no video in this post."),
    ("there is no video in this post", "There is no video in this post."),
    ("unable to obtain file audio codec", "This video has no sound."),
    ("unsupported url", "No video was found at this link, or the site is not supported."),
    ("http error 404", "This video was not found. It may have been deleted."),
    ("no space left", "The disk is full."),
    ("failed to resolve", "Check your internet connection."),
    # Last, because yt-dlp mentions cookies in many of the messages above too.
    ("--cookies", "This site only shows this video to signed-in users, so it can't be downloaded."),
]


def friendly(stderr):
    lowered = stderr.lower()
    for needle, text in ERRORS:
        if needle in lowered:
            return text
    lines = [line for line in stderr.splitlines() if line.startswith("ERROR:")]
    return (lines[-1][6:].strip() if lines else "yt-dlp failed.")[:300]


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
        raise UserError("The site took too long to respond. Please try again.")
    if proc.returncode != 0:
        raise UserError(friendly(err.decode("utf-8", "replace")))
    return json.loads(out)


_info_cache = {}
_info_lock = threading.Lock()
_video_locks = {}


def video_info(video_id, on_start=None):
    # One lookup per video: if a look-ahead is running, wait for it.
    with _info_lock:
        video_lock = _video_locks.setdefault(video_id, threading.Lock())
    with video_lock:
        with _info_lock:
            hit = _info_cache.get(video_id)
        if hit and time.time() - hit[0] < INFO_TTL:
            return hit[1]
        return fetch_info(video_id, on_start)


def fetch_info(video_id, on_start):
    # A post can hold several videos (an Instagram carousel, for example): keep up to 20.
    info = ytdlp_json(["--no-playlist", "-I", "1:20", video_url(video_id)], 90, on_start)
    if info.get("_type") == "playlist":
        info["entries"] = [entry for entry in info.get("entries") or [] if entry and entry.get("formats")]
        if not info["entries"]:
            raise UserError("There is no video in this post.")
        if len(info["entries"]) == 1:
            info = info["entries"][0]
    if info.get("is_live") or info.get("live_status") == "is_upcoming":
        raise UserError("Live and upcoming videos can't be downloaded. Try again after the stream ends.")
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
    """YouTube's own label (1080 etc.). For Shorts and ultra-wide videos the height differs from it."""
    match = re.match(r"(\d{3,4})p", fmt.get("format_note") or "")
    if match:
        return int(match.group(1))
    sides = [side for side in (fmt.get("width"), fmt.get("height")) if side]
    return min(sides) if sides else 0


def codec_rank(fmt):
    # H.264 plays everywhere; above it (1440p+) prefer AV1 over VP9.
    codec = fmt.get("vcodec") or "avc1"  # sites that don't name the codec serve plain H.264
    return 3 if codec.startswith("avc1") else 2 if codec.startswith("av01") else 1


def best_audio(info):
    pool = [f for f in info.get("formats", []) if f.get("vcodec") == "none" and f.get("ext") != "mhtml"]

    def score(f):
        return (f.get("language_preference") or -1,  # original language, not a dub
                (f.get("acodec") or "").startswith("mp4a"),
                "drc" not in f["format_id"],
                (f.get("audio_channels") or 2) <= 2,
                f.get("protocol") == "https",
                f.get("abr") or f.get("tbr") or 0)
    return max(pool, key=score) if pool else None


def best_videos(info):
    """{quality: the most suitable format for it}"""
    best = {}
    # YouTube names the quality on only some formats; share the name with others of the same size.
    named = {(f.get("width"), f.get("height")): quality_of(f) for f in info.get("formats", [])
             if f.get("width") and re.match(r"\d{3,4}p", f.get("format_note") or "")}
    for order, f in enumerate(info.get("formats", [])):  # yt-dlp lists the best last
        if f.get("vcodec") == "none" or f.get("ext") == "mhtml" or f.get("has_drm"):
            continue
        quality = named.get((f.get("width"), f.get("height"))) or quality_of(f)  # 0 when the site doesn't say
        score = ("watermark" not in (f.get("format_note") or "").lower(),
                 (f.get("dynamic_range") or "SDR") == "SDR", round(f.get("fps") or 0),
                 codec_rank(f), f.get("protocol") == "https", f.get("acodec") == "none",
                 f.get("tbr") or 0, order)
        if quality not in best or score > best[quality][0]:
            best[quality] = (score, f)
    if len(best) > 1:
        best.pop(0, None)
    return {quality: pair[1] for quality, pair in best.items()}


def needs_audio(video):
    # Neither codec named means one ordinary file with picture and sound.
    return video.get("acodec") == "none" or (video.get("acodec") is None and bool(video.get("vcodec")))


def pick(info, wanted, audio_only):
    """(format selector, total bytes, label)"""
    audio, duration = best_audio(info), info.get("duration")
    if audio_only:
        if not audio:  # no separate audio: take it out of the smallest complete file
            complete = [f for _q, f in sorted(best_videos(info).items()) if not needs_audio(f)]
            if not complete:
                raise UserError("This video has no sound.")
            return complete[0]["format_id"], size_of(complete[0], duration), "MP3"
        return audio["format_id"], size_of(audio, duration), "MP3"
    videos = best_videos(info)
    if not videos:
        raise UserError("No downloadable format was found for this video.")
    # The requested quality, else the best one below it, else the smallest.
    quality = max([q for q in videos if q <= wanted], default=min(videos))
    video = videos[quality]
    selector, total = video["format_id"], size_of(video, duration)
    if needs_audio(video) and audio:
        selector += "+" + audio["format_id"]
        total += size_of(audio, duration)
    return selector, total, "%dp" % quality if quality else "Original"


def list_formats(video_id):
    info = video_info(video_id)
    items = []
    for entry in info.get("entries") or [info]:
        videos, audio = best_videos(entry), best_audio(entry)
        items.append({
            "title": entry.get("title") or info.get("title") or "Video",
            "formats": [{"quality": quality, "fps": round(video.get("fps") or 0), "size": pick(entry, quality, False)[1]}
                        for quality, video in sorted(videos.items(), reverse=True)],
            "hasAudio": bool(audio) or any(not needs_audio(video) for video in videos.values()),
            "audioSize": size_of(audio, entry.get("duration"))})
    return {"videoId": video_id, "site": site_of(video_id), "title": items[0]["title"], "items": items}


def list_playlist(list_id, video_id):
    if list_id.startswith("RD") and video_id:  # a YouTube Mix never ends, so stop at 50
        args = ["-I", "1:50", "https://www.youtube.com/watch?v=%s&list=%s" % (video_id, list_id)]
    else:
        args = ["https://www.youtube.com/playlist?list=" + list_id]
    info = ytdlp_json(["--flat-playlist", "--yes-playlist"] + args, 180)
    videos = flat_videos(info)
    if not videos:
        raise UserError("No downloadable videos were found in this playlist.")
    return {"listId": list_id, "title": info.get("title") or list_id, "videos": videos}


def list_channel(channel, tab, start):
    """Channel videos, newest first, CHANNEL_PAGE at a time."""
    if tab not in CHANNEL_TABS or type(start) is not int or not 1 <= start <= 100000:
        raise UserError("Invalid channel request.")
    url = "https://www.youtube.com/%s/%s" % (quote(channel, safe="@/"), tab)
    info = ytdlp_json(["--flat-playlist", "-I", "%d:%d" % (start, start + CHANNEL_PAGE - 1), url], 180)
    videos = flat_videos(info)
    if not videos and start == 1:
        raise UserError("No downloadable videos were found on this channel.")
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
    """Never replaces an existing file: a new copy becomes "name (2).mp4"."""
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
    """IDs of videos already in the folder (file names contain [ID])."""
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
        self.video_id = check_video(msg.get("videoId"))
        item = msg.get("item")
        self.item = item if type(item) is int and 0 <= item < 20 else 0
        self.audio = msg.get("quality") == "mp3"
        self.quality = 0 if self.audio else msg.get("quality")
        if not self.audio and (type(self.quality) is not int or not 1 <= self.quality <= 9999):
            raise UserError("Invalid quality.")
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

    def info(self, on_start=None):
        info = video_info(self.video_id, on_start)
        entries = info.get("entries")
        return entries[min(self.item, len(entries) - 1)] if entries else info

    def prefetch(self):
        """Check the quality before its turn. If this fails, the download tries again itself."""
        try:
            if self.canceled or self.started:
                return
            label = pick(self.info(), self.quality, self.audio)[2]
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
                info = self.info(self.attach)
            if not self.canceled:
                temp = tempfile.mkdtemp(prefix="ytd-")
                path = self.download(info, temp)
            if self.canceled:
                self.emit("canceled")
            else:
                finished_paths[self.id] = path
                self.emit("done", percent=100, file=os.path.basename(path),
                          place="Downloads/" + "/".join(filter(None, [site_of(self.video_id), self.folder])))
        except Exception as error:  # every job error must reach the user
            if self.canceled:
                self.emit("canceled")
            else:
                self.emit("error", error=str(error) or type(error).__name__)
        finally:
            if temp:  # only the temp folder we created
                shutil.rmtree(temp, ignore_errors=True)
            jobs.pop(self.id, None)

    def download(self, info, temp):
        selector, total, label = pick(info, self.quality, self.audio)
        self.emit("downloading", percent=0, label=label, title=info.get("title"))
        info_file = os.path.join(temp, "info.json")
        with open(info_file, "w", encoding="utf-8") as handle:
            json.dump(info, handle)

        # Finish in temp, then move: no partial files, and nothing gets replaced.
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
            raise UserError("The download finished but the file is missing.")
        if self.canceled:
            return None
        return move_unique(path, os.path.join(site_folder(self.video_id), self.folder))

    def follow(self, proc, total):
        """Read yt-dlp's output, send progress, and return the final file path."""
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
                if status == "finished":  # video and audio are separate files: add up the bytes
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
        if not job.proc:  # still queued: tell the UI right away
            job.emit("canceled")
    return {}


def find_download(place, name):
    """Path of a finished download from its folder ("Downloads/X") and file name, or None.

    Only names below the Downloads folder count, so nothing else on the computer can be shown."""
    if not isinstance(place, str) or not isinstance(name, str) or not name:
        return None
    parts = place.split("/")[1:] + [name]
    if any(part in ("", ".", "..") or "/" in part or os.sep in part or "\0" in part for part in parts):
        return None
    downloads_dir = os.path.realpath(os.path.dirname(DOWNLOAD_ROOT))
    path = os.path.realpath(os.path.join(downloads_dir, *parts))
    return path if path.startswith(downloads_dir + os.sep) else None


def reveal(msg):
    """Open the folder with the file selected. If the file is gone, open its folder, else Downloads."""
    path = find_download(msg.get("place"), msg.get("file"))
    found = bool(path) and os.path.isfile(path)
    folder = os.path.dirname(path) if path else ""
    if not os.path.isdir(folder):
        folder = os.path.dirname(DOWNLOAD_ROOT)
        os.makedirs(folder, exist_ok=True)
    show_in_file_manager(path if found else folder, found)
    return {"found": found}


def show_in_file_manager(path, select):
    if not WINDOWS:
        subprocess.run(["/usr/bin/open"] + (["-R"] if select else []) + [path], check=False)
    elif select:
        subprocess.Popen('explorer /select,"%s"' % os.path.normpath(path))
    else:
        os.startfile(path)


def ping(_msg):
    tool("yt-dlp")
    tool("ffmpeg")
    return {"version": VERSION}


HANDLERS = {
    "ping": ping,
    "formats": lambda m: list_formats(check_video(m.get("videoId"))),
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
        # Slow lookups run in threads; download/cancel stay in order so a cancel can't arrive first.
        if msg.get("type") in ("formats", "playlist", "channel"):
            lookups.submit(handle, msg)
        else:
            handle(msg)
    # Chrome closed: stop running downloads too.
    for job in list(jobs.values()):
        job.cancel()
    downloads.shutdown(wait=True)
    prefetches.shutdown(wait=True)
    os._exit(0)


if __name__ == "__main__":
    main()

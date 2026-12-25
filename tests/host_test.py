"""Tests the helper over its real protocol: stdin/stdout, like Chrome does.

Run: python3 tests/host_test.py [unit|errors|offline|video|mp3|playlist|channel|lookahead|sites|cancel]
unit, errors and offline do not need YouTube. HOST_CMD tests an installed helper (host.bat).
The network tests can run in parallel as separate processes.
HOME is a temp folder, so nothing is written to the real Downloads.
"""
import importlib.util
import http.server
import json
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HOST = os.path.join(ROOT, "native", "host.py")
SHORT = "jNQXAC9IVRw"  # "Me at the zoo", 19 second
LONG = "aqz-KE-bpKQ"   # Big Buck Bunny, Creative Commons
MIX = "dQw4w9WgXcQ"    # this video has a YouTube Mix
sys.dont_write_bytecode = True


class Client:
    def __init__(self, home):
        self.home = home
        env = dict(os.environ, HOME=home, USERPROFILE=home)
        if os.name != "nt":
            env["PATH"] = "/usr/bin:/bin"  # a short PATH, like Chrome's
        command = [os.environ["HOST_CMD"]] if os.environ.get("HOST_CMD") else [sys.executable, HOST]
        self.proc = subprocess.Popen(command + ["chrome-extension://test/"], env=env,
                                     stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        self.messages, self.cond = [], threading.Condition()
        threading.Thread(target=self.reader, daemon=True).start()

    def reader(self):
        while True:
            header = self.proc.stdout.read(4)
            if len(header) < 4:
                return
            message = json.loads(self.proc.stdout.read(struct.unpack("=I", header)[0]))
            with self.cond:
                self.messages.append(message)
                self.cond.notify_all()

    def send(self, **message):
        data = json.dumps(message).encode()
        self.proc.stdin.write(struct.pack("=I", len(data)) + data)
        self.proc.stdin.flush()

    def wait(self, match, timeout=55):
        end = time.time() + timeout
        with self.cond:
            while True:
                for message in self.messages:
                    if match(message):
                        return message
                assert time.time() < end, "timeout; last messages: %s" % self.messages[-3:]
                self.cond.wait(0.5)

    def ask(self, req_id, **message):
        self.send(reqId=req_id, **message)
        return self.wait(lambda m: m.get("reqId") == req_id)

    def finish(self, job_id):
        return self.wait(lambda m: m.get("jobId") == job_id and m["status"] in ("done", "error", "canceled"))

    def files(self):
        return sorted(os.path.relpath(os.path.join(d, f), self.home)
                      for d, _, names in os.walk(os.path.join(self.home, "Downloads")) for f in names)

    def close(self):
        self.proc.stdin.close()
        assert self.proc.wait(15) == 0


def streams(path):
    out = subprocess.check_output([load_host().tool("ffprobe"), "-v", "error", "-show_entries",
                                   "stream=codec_name,codec_type,height", "-of", "json", path])
    return json.loads(out)["streams"]


def load_host():
    spec = importlib.util.spec_from_file_location("host", HOST)
    host = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(host)
    return host


def offline(_client):
    """Full download without YouTube: video + audio from a local server, merge, second copy, mp3, stop."""
    host, sent = load_host(), []
    host.send = sent.append
    with tempfile.TemporaryDirectory() as temp:
        host.DOWNLOAD_ROOT = os.path.join(temp, "Downloads", "YouTube")
        media = os.path.join(temp, "media")
        os.makedirs(media)
        ffmpeg = [host.tool("ffmpeg"), "-v", "error", "-f", "lavfi", "-i"]
        subprocess.check_call(ffmpeg + ["testsrc=s=640x360:d=2", "-pix_fmt", "yuv420p", os.path.join(media, "v.mp4")])
        subprocess.check_call(ffmpeg + ["sine=d=2", "-c:a", "aac", os.path.join(media, "a.m4a")])

        class Handler(http.server.SimpleHTTPRequestHandler):
            def __init__(self, *args):
                super().__init__(*args, directory=media)

            def log_message(self, *_args):
                pass

            def do_GET(self):
                if self.path != "/slow.mp4":
                    return super().do_GET()
                self.send_response(200)
                self.send_header("Content-Length", "50000000")
                self.end_headers()
                try:
                    while True:
                        self.wfile.write(b"0" * 20000)
                        time.sleep(0.05)
                except OSError:
                    pass
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        server.daemon_threads = True
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = "http://127.0.0.1:%d/" % server.server_port

        def info(video_id, title, name):
            size = 50000000 if name == "slow.mp4" else os.path.getsize(os.path.join(media, name))
            return {"id": video_id, "title": title, "duration": 2, "extractor": "youtube", "extractor_key": "Youtube",
                    "webpage_url": base, "formats": [
                        {"format_id": "v", "url": base + name, "ext": "mp4", "vcodec": "avc1", "acodec": "none",
                         "width": 640, "height": 360, "fps": 25, "protocol": "https", "filesize": size},
                        {"format_id": "a", "url": base + "a.m4a", "ext": "m4a", "vcodec": "none", "acodec": "mp4a.40.2",
                         "protocol": "https", "filesize": os.path.getsize(os.path.join(media, "a.m4a"))}]}
        title = 'Test: "\u0627\u0631\u062f\u0648" / video? ' + "long " * 60
        host._info_cache["aaaaaaaaaa1"] = (time.time(), info("aaaaaaaaaa1", title, "v.mp4"))
        host._info_cache["aaaaaaaaaa2"] = (time.time(), info("aaaaaaaaaa2", "Slow", "slow.mp4"))

        def job(job_id, video_id, quality):
            made = host.Job(dict(jobId=job_id, videoId=video_id, quality=quality, index=1, playlistTitle="List: " + "x" * 200))
            host.jobs[job_id] = made
            return made
        for job_id, quality, codecs in (("one", 1080, {"h264", "aac"}), ("two", 1080, {"h264", "aac"}), ("mp3", "mp3", {"mp3"})):
            job(job_id, "aaaaaaaaaa1", quality).run()
            assert sent[-1]["status"] == "done", sent[-3:]
            path = host.finished_paths[job_id]
            assert {s["codec_name"] for s in streams(path)} == codecs, streams(path)
        assert host.finished_paths["two"].endswith("] (2).mp4") and os.path.exists(host.finished_paths["one"])
        assert "\u0627\u0631\u062f\u0648" in os.path.basename(host.finished_paths["one"])
        assert host.history({})["videoIds"] == ["aaaaaaaaaa1"]

        # "Open folder" finds the file again from what the extension remembers, even in a new helper.
        shown = []
        host.show_in_file_manager = lambda path, select: shown.append((os.path.realpath(path), select))
        done = [m for m in sent if m["jobId"] == "two" and m["status"] == "done"][0]
        real = os.path.realpath(host.finished_paths["two"])
        host.finished_paths.clear()
        assert host.reveal(done) == {"found": True} and shown[-1] == (real, True), shown
        assert host.reveal(dict(done, file="gone.mp4")) == {"found": False} and shown[-1] == (os.path.dirname(real), False)
        downloads = os.path.realpath(os.path.join(temp, "Downloads"))
        for place, name in (("Downloads/../media", "v.mp4"), ("Downloads", "../media/v.mp4"), ("Downloads//etc", "hosts"), (None, None)):
            assert host.reveal({"place": place, "file": name}) == {"found": False} and shown[-1] == (downloads, False), (place, shown[-1])

        slow = job("slow", "aaaaaaaaaa2", 1080)
        worker = threading.Thread(target=slow.run)
        worker.start()
        end = time.time() + 30
        while not any(m["jobId"] == "slow" and (m.get("percent") or 0) > 0 for m in sent):
            assert time.time() < end, sent[-3:]
            time.sleep(0.1)
        slow.cancel()
        worker.join(15)
        assert not worker.is_alive() and sent[-1]["status"] == "canceled", sent[-1]
        assert slow.proc.poll() is not None
        names = [n for _d, _s, files in os.walk(host.DOWNLOAD_ROOT) for n in files]
        assert len(names) == 3, names
        server.shutdown()


def unit(_client):
    host = load_host()

    def video(fid, note, codec, w, h, fps=30, **extra):
        return dict({"format_id": fid, "format_note": note, "vcodec": codec, "acodec": "none", "width": w,
                     "height": h, "fps": fps, "ext": "mp4", "protocol": "https", "filesize": 100}, **extra)

    def audio(fid, lang=None, **extra):
        return dict({"format_id": fid, "vcodec": "none", "acodec": "mp4a.40.2", "ext": "m4a", "protocol": "https",
                     "filesize": 10, "abr": 128, "language_preference": lang}, **extra)
    info = {"duration": 10, "formats": [
        video("v1080", "1080p", "vp9", 1920, 800), video("a1080", "1080p", "avc1.6", 1920, 800),
        video("hdr", "1080p60 HDR", "av01", 1920, 800, 60, dynamic_range="HDR10"),
        video("v2160", "2160p", "vp9", 3840, 1600), video("x2160", "2160p", "av01.0", 3840, 1600),
        video("short", "", "avc1.6", 720, 1280), audio("dub", -1, abr=256), audio("orig", 10)]}
    assert host.pick(info, 1080, False) == ("a1080+orig", 110, "1080p")
    assert host.pick(info, 2160, False)[0] == "x2160+orig"
    assert host.pick(info, 1440, False)[2] == "1080p", "should fall back to the next lower quality"
    assert host.pick(info, 720, False)[0] == "short+orig", "vertical videos are labelled by their short side"
    hd = {"duration": 10, "formats": [video("p720", "720p", "avc1", 1280, 720), video("p480", "480p", "avc1", 854, 480)]}
    assert host.pick(hd, 1080, False)[::2] == ("p720", "720p"), "720p when there is no 1080p"
    assert host.pick(info, 144, False)[2] == "720p"
    assert host.pick(info, 0, True) == ("orig", 10, "MP3")
    wide = {"formats": [video("named", "2160p", "vp9", 3840, 1920), video("hls", "", "vp9", 3840, 1920, protocol="m3u8_native")]}
    assert list(host.best_videos(wide)) == [2160], "one row per size, also for wide videos"
    assert host.safe_folder("../../a/b:$HOME") == "_.._a_b__HOME"
    assert host.safe_folder("...") == "Playlist"

    # Other sites: links are checked, and files go into a folder per site.
    for good, site in (("https://www.instagram.com/reel/Abc/", "Instagram"), ("https://x.com/a/status/1", "X"),
                       ("https://www.pinterest.co.uk/pin/1/", "Pinterest"), ("https://notx.com/v", "Other videos"),
                       (SHORT, "YouTube")):
        assert host.site_of(host.check_video(good)) == site, good
    for bad in ("http://x.com/a", "https://127.0.0.1/v", "https://localhost/v", "https://printer.local/v", "https://x.com:8080/v",
                "https://user@x.com/v", "https://x.com/a b", "https://[::1]/v", "file:///etc/passwd", "--exec=x", "https://10.1/v", None):
        try:
            host.check_video(bad)
        except host.UserError:
            continue
        raise AssertionError("accepted %r" % bad)
    plain = {"formats": [dict(format_id=n, url="", ext="mp4", protocol="https") for n in ("sd", "hd")]}
    assert host.pick(plain, 9999, False) == ("hd", 0, "Original") and host.pick(plain, 0, True)[0] == "hd"
    marked = {"formats": [video("clean", "", "h264", 576, 1024, acodec="aac"),
                          video("logo", "watermarked", "avc1", 576, 1024, acodec="aac", tbr=9000)]}
    assert host.pick(marked, 9999, False)[0] == "clean"


def errors(client):
    assert client.ask(1, type="ping")["ok"]
    for n, bad in enumerate([
            dict(type="formats", videoId="--exec=touch"), dict(type="formats", videoId="abc"),
            dict(type="playlist", listId="x&y"),
            dict(type="channel", channel="@a/../../x", tab="videos", start=1),
            dict(type="channel", channel="@abc", tab="--exec", start=1), dict(type="nope"),
            dict(type="download", jobId="j", videoId=SHORT, quality="720; ls"),
            dict(type="download", jobId="../j", videoId=SHORT, quality=720)], start=2):
        assert not client.ask(n, **bad)["ok"], bad


def video(client):
    reply = client.ask(20, type="formats", videoId="aaaaaaaaaaa")
    assert not reply["ok"] and "available" in reply["error"], reply
    reply = client.ask(1, type="formats", videoId=SHORT)
    assert reply["ok"], reply["error"]
    data = reply["data"]
    assert data["items"][0]["formats"] and data["items"][0]["hasAudio"], data
    top = data["items"][0]["formats"][0]["quality"]
    client.send(reqId=2, type="download", jobId="v", videoId=SHORT, quality=top)
    done = client.finish("v")
    assert done["status"] == "done", done
    path = os.path.join(client.home, "Downloads/YouTube", done["file"])
    kinds = {s["codec_type"] for s in streams(path)}
    assert path.endswith(".mp4") and kinds == {"video", "audio"}, (path, kinds)
    assert client.files() == [os.path.relpath(path, client.home)], client.files()
    before = os.path.getmtime(path)
    client.send(reqId=3, type="download", jobId="again", videoId=SHORT, quality=top)
    again = client.finish("again")
    assert again["status"] == "done" and again["file"].endswith("] (2).mp4"), again
    assert len(client.files()) == 2 and os.path.getmtime(path) == before, "the first file must not change"
    assert client.ask(4, type="history")["data"]["videoIds"] == [SHORT]
    print("  ", done["file"])


def mp3(client):
    client.send(reqId=1, type="download", jobId="m", videoId=SHORT, quality="mp3",
                playlistTitle="Test / List", index=7)
    done = client.finish("m")
    assert done["status"] == "done" and done["file"].startswith("007 - "), done
    assert streams(os.path.join(client.home, "Downloads/YouTube/Test _ List", done["file"]))[0]["codec_name"] == "mp3"
    print("  ", client.files())


def playlist(client):
    data = client.ask(1, type="playlist", listId="PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI")["data"]
    assert data["title"] and len(data["videos"]) > 5, data
    mix = client.ask(2, type="playlist", listId="RD" + MIX, videoId=MIX)
    assert mix["ok"] and 1 < len(mix["data"]["videos"]) <= 50, mix
    assert not client.ask(3, type="playlist", listId="PLdoesnotexist0000")["ok"]
    print("   %s: %d videos; mix: %d" % (data["title"], len(data["videos"]), len(mix["data"]["videos"])))


def channel(client):
    first = client.ask(1, type="channel", channel="@BlenderOfficial", tab="videos", start=1)["data"]
    assert first["title"] == "Blender" and len(first["videos"]) > 150 and first["next"] == 201, first["title"]
    second = client.ask(2, type="channel", channel="@BlenderOfficial", tab="videos", start=201)["data"]
    assert second["videos"] and not {v["id"] for v in first["videos"]} & {v["id"] for v in second["videos"]}
    print("   %s: %d + %d videos" % (first["title"], len(first["videos"]), len(second["videos"])))


def lookahead(client):
    """Several jobs, like a playlist: all run on their own, with qualities checked ahead."""
    ids = [v["id"] for v in client.ask(1, type="playlist", listId="PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI")["data"]["videos"]]
    for n, vid in enumerate(ids[:5]):
        client.send(reqId=10 + n, type="download", jobId="p%d" % n, videoId=vid, quality=144, playlistTitle="L", index=n + 1)
    for n in range(5):
        assert client.finish("p%d" % n)["status"] == "done"
    states = {n: [(m["status"], m.get("label")) for m in client.messages if m.get("jobId") == "p%d" % n] for n in range(5)}
    checked = [n for n, s in states.items() if ("queued", "144p") in s]
    for n in checked:
        order = [status for status, _ in states[n]]
        assert "queued" not in order[order.index("preparing"):], states[n]
    assert set(checked) >= {3, 4}, states
    assert len(client.files()) == 5
    print("   checked ahead:", checked)


def sites(client):
    """Public posts on other sites. Each may disappear one day, so every result is listed."""
    posts = {"Instagram": "https://www.instagram.com/reel/CDUMkliABpa/", "Pinterest": "https://www.pinterest.com/pin/664281013778109217/",
             "TikTok": "https://www.tiktok.com/@patroxofficial/video/6742501081818877190", "X": "https://x.com/CTVJLaidlaw/status/1600649710662213632",
             "Facebook": "https://www.facebook.com/video.php?v=274175099429670", "Bluesky": "https://bsky.app/profile/bsky.app/post/3l3vgf77uco2g",
             "LinkedIn": "https://www.linkedin.com/posts/the-mathworks_2_what-is-mathworks-cloud-center-activity-7151241570371948544-4Gu7",
             "Twitch": "https://clips.twitch.tv/FaintLightGullWholeWheat"}
    for site, url in posts.items():
        client.send(reqId=site, type="download", jobId=site, videoId=url, quality=480)
    failed = []
    for site in posts:
        done = client.finish(site)
        ok = done["status"] == "done"
        path = os.path.join(client.home, "Downloads", site, done.get("file", ""))
        kinds = sorted(s["codec_type"] for s in streams(path)) if ok else done.get("error")
        print("  ", site, done.get("file"), kinds)
        if not ok or kinds != ["audio", "video"]:
            failed.append(site)
    assert not failed, failed


def cancel(client):
    for n in range(3):  # two run, the third stays queued
        client.send(reqId=n, type="download", jobId="c%d" % n, videoId=LONG, quality=[2160, 1440, 1080][n])
    first = client.wait(lambda m: m.get("jobId") == "c0" and (m.get("percent") or 0) > 0)
    for n in range(3):
        client.send(reqId=10 + n, type="cancel", jobId="c%d" % n)
    for n in range(3):
        assert client.finish("c%d" % n)["status"] == "canceled"
    client.close()
    assert client.files() == [], "no partial file may remain after a cancel: %s" % client.files()
    print("   cancel at %s%%" % first["percent"])


if __name__ == "__main__":
    tests = {f.__name__: f for f in (unit, errors, offline, video, mp3, playlist, channel, lookahead, sites, cancel)}
    for name in sys.argv[1:] or tests:
        with tempfile.TemporaryDirectory() as home:
            client = None if name in ("unit", "offline") else Client(home)
            started = time.time()
            tests[name](client)
            if client and not client.proc.stdin.closed:
                client.close()
            print("PASS %s (%.1fs)" % (name, time.time() - started))

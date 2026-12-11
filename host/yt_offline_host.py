#!/usr/bin/env python3
"""
YT Offline - Native Messaging host.

Chrome/Edge starts this script and talks to it over stdin/stdout using the
Native Messaging protocol (4-byte little-endian length + UTF-8 JSON).
All real work is done by yt-dlp (+ ffmpeg) running as a subprocess.

Messages from the extension:
  {"type": "ping"}
  {"type": "download", "id": "...", "url": "...", "format": "mp4"|"mp3"|"both",
   "quality": "360"|"480"|"720"|"1080"|"best", "playlist": bool, "outdir": "..."}
  {"type": "cancel", "id": "..."}
  {"type": "update"}             -> pip install -U yt-dlp
  {"type": "open_folder", "path": "..."}
  {"type": "self_update"}        -> download the latest extension + host from GitHub
                                    into ~/YTOffline (installed by get.sh / get.ps1)

Messages to the extension:
  {"type": "pong", ...versions...}
  {"type": "progress", "id", "stage", "percent", "speed", "eta", "title"}
  {"type": "file", "id", "path"}
  {"type": "done", "id", "ok": bool, "error"?: str, "files": [...]}
  {"type": "log", "text"}
  {"type": "self_updated", "ok", "version", "changed", "error"?}
"""
import json
import os
import queue
import re
import shutil
import struct
import subprocess
import sys
import threading
import time
from pathlib import Path

IS_WIN = sys.platform.startswith("win")

# Chrome on macOS launches hosts with a minimal PATH, so add the usual
# Homebrew/MacPorts locations to make ffmpeg and deno findable.
_extra = ["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin",
          str(Path.home() / ".deno" / "bin")]
# The installer records where it found ffmpeg / deno (the browser may have
# been started before they were installed, so its PATH can be stale).
try:
    _cfg = json.loads((Path(__file__).with_name("config.json")).read_text("utf-8"))
    _extra = list(_cfg.get("path_dirs", [])) + _extra
except Exception:  # noqa: BLE001
    pass
os.environ["PATH"] = os.pathsep.join(
    [os.environ.get("PATH", "")] + [p for p in _extra if os.path.isdir(p)])

HOST_VERSION = "1.4.0"  # keep in step with extension/manifest.json
DEFAULT_OUTDIR = str(Path.home() / "Downloads" / "YT-Offline")

_out_lock = threading.Lock()


def send(msg):
    data = json.dumps(msg, ensure_ascii=False).encode("utf-8")
    with _out_lock:
        sys.stdout.buffer.write(struct.pack("<I", len(data)))
        sys.stdout.buffer.write(data)
        sys.stdout.buffer.flush()


def read_message():
    raw = sys.stdin.buffer.read(4)
    if len(raw) < 4:
        return None
    (length,) = struct.unpack("<I", raw)
    return json.loads(sys.stdin.buffer.read(length).decode("utf-8"))


def ytdlp_cmd():
    """Prefer yt-dlp installed in the same Python (the installer's venv)."""
    try:
        import yt_dlp  # noqa: F401
        return [sys.executable, "-m", "yt_dlp"]
    except ImportError:
        exe = shutil.which("yt-dlp")
        if exe:
            return [exe]
    raise RuntimeError("ไม่พบ yt-dlp - กรุณารันสคริปต์ติดตั้งอีกครั้ง")


def _version(cmd):
    try:
        out = subprocess.run(cmd, capture_output=True, text=True, timeout=20,
                             **_no_window())
        return (out.stdout or out.stderr).strip().splitlines()[0]
    except Exception:
        return None


def _no_window():
    # Hide console windows that would flash on Windows.
    if IS_WIN:
        return {"creationflags": 0x08000000}  # CREATE_NO_WINDOW
    return {}


# ---------------------------------------------------------------------------
# yt-dlp argument building
# ---------------------------------------------------------------------------

def video_format(quality):
    """H.264 + AAC in MP4 plays on practically every car head unit / phone.
    Fall back to whatever is best if H.264 isn't offered."""
    h = "" if quality == "best" else f"[height<={int(quality)}]"
    return (f"bv*{h}[vcodec^=avc1]+ba[ext=m4a]/"
            f"b{h}[ext=mp4]/"
            f"bv*{h}+ba/b{h}/b")


def common_args(outdir, sub, playlist):
    base = Path(outdir) / sub
    if playlist:
        # .NB = cut to N *bytes*: Thai is 3 bytes/char and macOS allows
        # only 255 bytes per file name (incl. ".webp"/".temp" suffixes).
        tmpl = str(base / "%(playlist_title|Playlist).90B" /
                   "%(playlist_index|0)02d - %(title).150B.%(ext)s")
    else:
        tmpl = str(base / "%(title).170B.%(ext)s")
    return [
        "--newline", "--no-colors", "--progress",
        "--yes-playlist" if playlist else "--no-playlist",
        "--windows-filenames", "--trim-filenames", "150",
        "--no-overwrites", "--ignore-errors",
        "--embed-metadata",
        # Facebook titles start with "2.9K views · 21 reactions | ..." – drop it,
        # and collapse line breaks / runs of spaces.
        "--replace-in-metadata", "title", r"^(?=[^|]*\d)[^|]*·[^|]*\|\s*", "",
        "--replace-in-metadata", "title", r"\s+", " ",
        "-o", tmpl,
        "--progress-template",
        "download:@@P %(progress._percent_str)s|%(progress._speed_str)s|"
        "%(progress._eta_str)s|%(info.title)s",
        "--print", "after_move:@@F %(filepath)s",
        "--no-simulate",
    ]


def build_jobs(req):
    fmt = req.get("format", "mp4")
    quality = str(req.get("quality", "720"))
    playlist = bool(req.get("playlist"))
    outdir = req.get("outdir") or DEFAULT_OUTDIR
    url = req["url"]
    jobs = []
    if fmt in ("mp4", "both"):
        jobs.append(("MP4", common_args(outdir, "MP4", playlist) + [
            "-f", video_format(quality),
            "--merge-output-format", "mp4",
            "--remux-video", "mp4",
            "--embed-thumbnail", "--convert-thumbnails", "jpg",
            url,
        ]))
    if fmt in ("mp3", "both"):
        jobs.append(("MP3", common_args(outdir, "MP3", playlist) + [
            "-f", "ba/b",
            "-x", "--audio-format", "mp3", "--audio-quality", "0",
            # Square cover art looks right on car displays / music apps.
            "--embed-thumbnail", "--convert-thumbnails", "jpg",
            "--ppa", "ThumbnailsConvertor:-vf crop=ih:ih",
            url,
        ]))
    return jobs


# ---------------------------------------------------------------------------
# Download worker (one at a time, queued)
# ---------------------------------------------------------------------------

_jobs = queue.Queue()
_current = {"id": None, "proc": None, "cancelled": set()}

PCT_RE = re.compile(r"([\d.]+)%")


BOT_RE = re.compile(r"not a bot|Sign in to confirm|HTTP Error 429|HTTP Error 403", re.I)
RETRY_DELAYS = [3, 8]
NAME_TOO_LONG_RE = re.compile(r"File name too long|Errno (36|63)|ENAMETOOLONG", re.I)
SHORT_NAME = "%(title).60B [%(id)s].%(ext)s"  # seconds to wait before attempt 2 and 3

BOT_HINT = ("YouTube สงสัยว่าเป็นบอท (ลองใหม่อัตโนมัติแล้วยังไม่ผ่าน) – "
            "ไปที่ ตั้งค่า → ใช้คุกกี้ YouTube จากเบราว์เซอร์ แล้วกดลองใหม่")


def run_stage(jid, stage, cmd, files):
    """Run one yt-dlp command. Returns list of error lines."""
    errors = []
    proc = subprocess.Popen(
        cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        stdin=subprocess.DEVNULL, text=True, encoding="utf-8",
        errors="replace", bufsize=1, **_no_window())
    _current["proc"] = proc
    for line in proc.stdout:
        line = line.rstrip("\r\n")
        if line.startswith("@@P "):
            pct, speed, eta, title = (line[4:].split("|", 3) + ["", "", ""])[:4]
            m = PCT_RE.search(pct)
            send({"type": "progress", "id": jid, "stage": stage,
                  "percent": float(m.group(1)) if m else None,
                  "speed": speed.strip(), "eta": eta.strip(),
                  "title": title.strip()})
        elif line.startswith("@@F "):
            path = line[4:].strip()
            files.append(path)
            send({"type": "file", "id": jid, "path": path})
        elif line.startswith("[ExtractAudio]") or line.startswith("[Merger]"):
            send({"type": "progress", "id": jid, "stage": stage,
                  "percent": 100, "speed": "", "eta": "กำลังแปลงไฟล์…"})
        elif "ERROR:" in line:
            errors.append(line.split("ERROR:", 1)[1].strip())
        elif NAME_TOO_LONG_RE.search(line) or re.match(r"(OS|Permission|FileNotFound)Error:", line):
            errors.append(re.sub(r"^\w+Error:\s*", "", line))  # crash without an ERROR: line
        elif line.startswith("WARNING:"):
            send({"type": "log", "id": jid, "text": line})
    proc.wait()
    _current["proc"] = None
    return errors


def run_download(req):
    jid = req["id"]
    files, errors = [], []
    try:
        jobs = build_jobs(req)
        base = ytdlp_cmd()
    except Exception as e:  # noqa: BLE001
        send({"type": "done", "id": jid, "ok": False, "error": str(e), "files": []})
        return

    cookies = req.get("cookies")
    if cookies:
        base = base + ["--cookies-from-browser", cookies]

    bot_blocked = False
    for stage, args in jobs:
        for attempt in range(len(RETRY_DELAYS) + 1):
            if jid in _current["cancelled"]:
                break
            if attempt:
                wait = RETRY_DELAYS[attempt - 1]
                send({"type": "progress", "id": jid, "stage": stage, "percent": 0,
                      "speed": "", "eta": f"YouTube บล็อกชั่วคราว ลองใหม่ครั้งที่ {attempt + 1} ใน {wait} วิ…"})
                time.sleep(wait)
            else:
                send({"type": "progress", "id": jid, "stage": stage, "percent": 0})
            before = len(files)
            errs = run_stage(jid, stage, base + args, files)
            errors += errs
            # File name still too long for the disk (very long titles):
            # retry once with a short "title [id]" name.
            if len(files) == before and any(NAME_TOO_LONG_RE.search(e) for e in errs) \
                    and "-o" in args and not args[args.index("-o") + 1].endswith(SHORT_NAME):
                i = args.index("-o")
                args = args[:i + 1] + [str(Path(args[i + 1]).parent / SHORT_NAME)] + args[i + 2:]
                send({"type": "progress", "id": jid, "stage": stage, "percent": 0,
                      "speed": "", "eta": "ชื่อไฟล์ยาวเกิน – ลองใหม่ด้วยชื่อสั้น…"})
                errs = run_stage(jid, stage, base + args, files)
                errors += errs
            # Retry only when nothing was saved and YouTube blocked us.
            bot_blocked = len(files) == before and any(BOT_RE.search(e) for e in errs)
            if not bot_blocked:
                break

    cancelled = jid in _current["cancelled"]
    _current["cancelled"].discard(jid)
    ok = bool(files) and not cancelled
    msg = {"type": "done", "id": jid, "ok": ok, "files": files}
    if cancelled:
        msg["error"] = "ยกเลิกแล้ว"
    elif bot_blocked:
        msg["error"] = BOT_HINT if not cookies else (
            "YouTube ยังบล็อกอยู่ แม้ใช้คุกกี้แล้ว – ลองเปิดคลิปนี้ในเบราว์เซอร์ให้เล่นได้ก่อน แล้วรอสักพักค่อยลองใหม่")
    elif errors and not ok:
        msg["error"] = errors[-1]
        if not cookies and re.search(r"log ?in|cookies|Cannot parse data|private", errors[-1], re.I):
            msg["error"] += "\n→ คลิปนี้อาจต้องล็อกอิน: เปิด ตั้งค่า → ใช้คุกกี้จากเบราว์เซอร์ แล้วกดลองใหม่"
    elif not files:
        msg["error"] = "ไม่ได้ไฟล์ (อาจโหลดไว้แล้ว หรือวิดีโอไม่รองรับ)"
    send(msg)


def worker():
    while True:
        req = _jobs.get()
        if req is None:
            return
        _current["id"] = req["id"]
        try:
            run_download(req)
        except Exception as e:  # noqa: BLE001
            send({"type": "done", "id": req["id"], "ok": False,
                  "error": f"{type(e).__name__}: {e}", "files": []})
        _current["id"] = None


# ---------------------------------------------------------------------------
# Other commands
# ---------------------------------------------------------------------------

def do_ping():
    try:
        yv = _version(ytdlp_cmd() + ["--version"])
    except Exception:
        yv = None
    send({"type": "pong",
          "host_version": HOST_VERSION,
          "ytdlp": yv,
          "ffmpeg": _version(["ffmpeg", "-version"]),
          "deno": _version(["deno", "--version"]),
          "python": sys.version.split()[0],
          "outdir": DEFAULT_OUTDIR})


def do_update():
    send({"type": "log", "text": "กำลังอัปเดต yt-dlp…"})
    r = subprocess.run(
        [sys.executable, "-m", "pip", "install", "-U", "--quiet",
         "yt-dlp[default]"],
        capture_output=True, text=True, **_no_window())
    ok = r.returncode == 0
    send({"type": "updated", "ok": ok,
          "error": None if ok else (r.stderr or r.stdout)[-500:]})
    do_ping()


# ---------------------------------------------------------------------------
# Self update: ~/YTOffline holds the extension the browser loads (Load unpacked)
# plus a copy of host/. New versions come straight from the GitHub repo.
# ---------------------------------------------------------------------------
REPO = "kengamp2555/yt-offline"
APP_DIR = Path.home() / "YTOffline"
_update_lock = threading.Lock()


def _http(url, accept=None, timeout=30):
    import ssl
    import urllib.request
    try:
        import certifi  # comes with yt-dlp[default]; python.org builds lack CA certs
        ctx = ssl.create_default_context(cafile=certifi.where())
    except Exception:  # noqa: BLE001
        ctx = ssl.create_default_context()
    req = urllib.request.Request(url, headers={"User-Agent": "yt-offline-updater",
                                               **({"Accept": accept} if accept else {})})
    with urllib.request.urlopen(req, timeout=timeout, context=ctx) as r:  # noqa: S310
        return r.read()


def _manifest_version(path):
    try:
        return json.loads(Path(path).read_text("utf-8")).get("version", "")
    except Exception:  # noqa: BLE001
        return ""


def do_self_update():
    if not _update_lock.acquire(blocking=False):
        return
    try:
        ext_dir = APP_DIR / "extension"
        if not (ext_dir / "manifest.json").exists():
            send({"type": "self_updated", "ok": False, "error": "not_installed"})
            return
        import io
        import tempfile
        import zipfile
        # latest commit id -> immutable archive URL (no stale CDN cache)
        try:
            sha = _http(f"https://api.github.com/repos/{REPO}/commits/main",
                        accept="application/vnd.github.sha", timeout=15).decode().strip()
        except Exception:  # noqa: BLE001
            sha = ""
        if not re.fullmatch(r"[0-9a-f]{40}", sha):
            sha = "main"
        current = _manifest_version(ext_dir / "manifest.json")
        remote = json.loads(_http(f"https://raw.githubusercontent.com/{REPO}/{sha}/extension/manifest.json",
                                  timeout=15)).get("version", "")
        changed = False
        if remote and remote != current:
            data = _http(f"https://codeload.github.com/{REPO}/zip/{sha}", timeout=120)
            with tempfile.TemporaryDirectory() as tmp:
                zipfile.ZipFile(io.BytesIO(data)).extractall(tmp)
                root = next(Path(tmp).iterdir())
                new_ext = root / "extension"
                if _manifest_version(new_ext / "manifest.json") != remote:
                    raise RuntimeError("downloaded files do not match the new version")
                # host first (takes effect the next time the browser starts the helper)
                shutil.copytree(root / "host", APP_DIR / "host", dirs_exist_ok=True)
                shutil.copy2(root / "host" / "yt_offline_host.py", Path(__file__).with_name("yt_offline_host.py"))
                for extra in ("README.md", "index.html", "get.sh", "get.ps1"):
                    if (root / extra).exists():
                        shutil.copy2(root / extra, APP_DIR / extra)
                # extension: everything, manifest.json last (the extension reloads when it sees it)
                for item in new_ext.iterdir():
                    if item.name == "manifest.json":
                        continue
                    if item.is_dir():
                        shutil.copytree(item, ext_dir / item.name, dirs_exist_ok=True)
                    else:
                        shutil.copy2(item, ext_dir / item.name)
                shutil.copy2(new_ext / "manifest.json", ext_dir / "manifest.json")
            changed = True
            with open(APP_DIR / "update.log", "a", encoding="utf-8") as f:
                f.write(f"{time.strftime('%Y-%m-%d %H:%M:%S')} {current or 'none'} -> {remote}\n")
        send({"type": "self_updated", "ok": True, "changed": changed,
              "version": _manifest_version(ext_dir / "manifest.json")})
    except Exception as e:  # noqa: BLE001
        send({"type": "self_updated", "ok": False, "error": str(e)[:300]})
    finally:
        _update_lock.release()


def do_open_folder(path):
    path = path or DEFAULT_OUTDIR
    if os.path.isfile(path):
        # Show the file selected in Explorer / Finder.
        if IS_WIN:
            subprocess.Popen(["explorer", "/select,", os.path.normpath(path)])
        elif sys.platform == "darwin":
            subprocess.Popen(["open", "-R", path])
        else:
            subprocess.Popen(["xdg-open", os.path.dirname(path)])
        return
    os.makedirs(path, exist_ok=True)
    if IS_WIN:
        os.startfile(path)  # noqa: S606
    elif sys.platform == "darwin":
        subprocess.Popen(["open", path])
    else:
        subprocess.Popen(["xdg-open", path])


def do_cancel(jid):
    _current["cancelled"].add(jid)
    proc = _current["proc"]
    if _current["id"] == jid and proc and proc.poll() is None:
        proc.terminate()


def main():
    threading.Thread(target=worker, daemon=True).start()
    while True:
        msg = read_message()
        if msg is None:  # browser closed the port
            break
        t = msg.get("type")
        try:
            if t == "ping":
                do_ping()
            elif t == "download":
                _jobs.put(msg)
            elif t == "cancel":
                do_cancel(msg.get("id"))
            elif t == "update":
                threading.Thread(target=do_update, daemon=True).start()
            elif t == "open_folder":
                do_open_folder(msg.get("path"))
            elif t == "self_update":
                threading.Thread(target=do_self_update, daemon=True).start()
        except Exception as e:  # noqa: BLE001
            send({"type": "log", "text": f"error: {e}"})
    proc = _current["proc"]
    if proc and proc.poll() is None:
        proc.terminate()


if __name__ == "__main__":
    main()

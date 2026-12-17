#!/usr/bin/env python3
"""自用的动作生成 Web 入口（单个动作：参考图 → 视频 → .pet）。

用法
----
    python3 tools/web/server.py [--port 8770]

流程：选宠物类型与动作 → 上传照片 → 生成该动作参考图 → 生成该动作视频
      → 导出该动作的 .pet 文件（桌面端导入时在本机转码为逐帧 WebP）。

说明
----
- 只在本机 127.0.0.1 上运行、只给自己用：没有账号、没有积分、没有鉴权。
- 每次只处理一个动作，方便在 prompts/animations.json 中继续添加其他动作提示词。
- .pet（schema 3）内部只有 action.json + video.mp4：绿幕 H.264 视频、
  服务端探测的抠像参数、默认 trigger 与转码配置；全部重计算在桌面端完成。
- 一次只跑一个生成任务（串行队列），避免同时打满百炼配额。
"""
import argparse
import json
import os
import queue
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import urllib.parse
import uuid
import zipfile
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
STATIC = HERE / "static"
SESSIONS = HERE / ".sessions"
SPEC = json.loads((ROOT / "prompts" / "animations.json").read_text(encoding="utf-8"))

# 生成脚本依赖 ffmpeg/ffprobe；本机它们只装在 ~/.local/bin。
ENV = dict(os.environ)
ENV["PATH"] = str(Path.home() / ".local" / "bin") + os.pathsep + ENV.get("PATH", "")
ENV["PYTHONUNBUFFERED"] = "1"

# 动作视频（.pet 的唯一载体）与生成中间产物目录。
VIDEOS_DIR = ROOT / "assets" / "videos"

# 每个动作在 .pet action.json 里的默认 trigger（未绑定该 trigger 时导入自动绑定）。
DEFAULT_TRIGGERS = {
    "idle_day_nest": "idle",
    "click_roll_belly": "singleClick",
    "meal_time": "lunch",
}

# 允许通过 /api/file 读取的目录（相对仓库根）。
ALLOW_DIRS = (
    "assets",
    "packs/dist",
    "desktop/src-tauri/target/release/bundle",
    "tools/web/.sessions",
)


# ---------------------------------------------------------------- 任务队列

class Job:
    """一个串行执行的生成任务；前端轮询 /api/job/<id> 拿状态与日志。"""

    def __init__(self, kind, title, fn):
        self.id = uuid.uuid4().hex[:12]
        self.kind = kind
        self.title = title
        self.fn = fn
        self.state = "queued"  # queued | running | done | error
        self.steps = []        # [{"name": str, "state": "running|done|error"}]
        self.logs = []
        self.data = {}
        self.error = None

    def log(self, line):
        self.logs.append(line)
        if len(self.logs) > 1500:
            del self.logs[:500]

    def step(self, name):
        self.steps.append({"name": name, "state": "running"})
        self.log(f"▶ {name}")
        return self.steps[-1]

    @staticmethod
    def _close(step, state, job, err=None):
        step["state"] = state
        if err:
            job.error = err
            job.log(f"❌ {err}")

    def ok(self, step):
        self._close(step, "done", self, None)

    def fail(self, step, err):
        self._close(step, "error", self, err)

    def snapshot(self):
        return {
            "id": self.id, "kind": self.kind, "title": self.title,
            "state": self.state, "steps": self.steps, "logs": self.logs,
            "data": self.data, "error": self.error,
        }


JOBS = {}
_Q = queue.Queue()


def _worker():
    while True:
        job = _Q.get()
        job.state = "running"
        try:
            job.fn(job)
            job.state = "done"
        except Exception as e:  # noqa: BLE001 — 任何失败都要回显给用户
            job.state = "error"
            job.error = job.error or str(e)
            job.log(f"❌ {e}")
        finally:
            _Q.task_done()


threading.Thread(target=_worker, daemon=True).start()


def submit(kind, title, fn):
    job = Job(kind, title, fn)
    JOBS[job.id] = job
    _Q.put(job)
    return job


def run_cmd(job, cmd, cwd=ROOT):
    """跑一条外部命令，把输出实时并入 job 日志。"""
    job.log("$ " + " ".join(str(c) for c in cmd))
    p = subprocess.Popen(
        [str(c) for c in cmd], cwd=str(cwd), env=ENV,
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1,
    )
    for line in p.stdout:
        line = line.rstrip()
        if line:
            job.log(line)
    if p.wait() != 0:
        raise RuntimeError(f"命令失败（exit {p.returncode}）：{cmd[0]}")


# ---------------------------------------------------------------- 清单辅助

def short_name(name):
    return re.sub(r"（[^）]*）", "", name).strip()


def video_path(species, action_id):
    return VIDEOS_DIR / f"{species}_{action_id}.mp4"


def pet_path(species, action_id):
    return ROOT / "packs" / "dist" / f"{species}_{action_id}.pet"


def actions_of(species):
    return SPEC["species"][species]["animations"]


def action_spec(species, action_id):
    for a in actions_of(species):
        if a["id"] == action_id:
            return a
    raise KeyError(action_id)


def url_of(path):
    """把仓库内路径转成 /api/file?path=... 的 URL；不存在返回 None。"""
    p = Path(path)
    if not p.is_file():
        return None
    rel = p.resolve().relative_to(ROOT)
    return "/api/file?path=" + urllib.parse.quote(str(rel))


def _parse_fraction(value, default=30.0):
    try:
        num, den = str(value).split("/", 1)
        num, den = float(num), float(den)
        return num / den if den else default
    except (ValueError, ZeroDivisionError):
        try:
            return float(value)
        except (TypeError, ValueError):
            return default


def probe_video(path):
    """用 ffprobe 读取动作视频的宽高 / 帧率 / 帧数，换算逐帧时长元数据。"""
    out = subprocess.check_output([
        "ffprobe", "-v", "error", "-select_streams", "v:0",
        "-show_entries",
        "stream=width,height,r_frame_rate,nb_frames,duration:format=duration",
        "-of", "json", str(path),
    ], env=ENV, text=True)
    data = json.loads(out)
    st = (data.get("streams") or [{}])[0]
    width = int(st.get("width") or 0)
    height = int(st.get("height") or 0)
    if width <= 0 or height <= 0:
        raise RuntimeError(f"无法读取视频尺寸：{path}")
    fps = _parse_fraction(st.get("r_frame_rate"))
    nb = st.get("nb_frames")
    dur_s = st.get("duration") or (data.get("format") or {}).get("duration") or 0
    if nb not in (None, "", "N/A"):
        frames = int(nb)
    else:
        frames = round(float(dur_s) * fps)
    if frames <= 0:
        raise RuntimeError(f"无法读取视频帧数：{path}")
    duration_ms = round(frames * 1000.0 / fps)
    return {
        "width": width, "height": height,
        "fps": round(fps, 3), "durationMs": duration_ms,
    }


def detect_key_params(path):
    """复刻 keyout.sh 的自动抠像参数探测，只输出参数、不做视频转码。"""
    raw = subprocess.check_output([
        "ffmpeg", "-v", "error", "-i", str(path), "-frames:v", "1",
        "-vf", "crop=60:60:0:0,scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
    ], env=ENV)
    if len(raw) < 3:
        raise RuntimeError(f"无法探测绿幕背景色：{path}")
    key = "0x%02X%02X%02X" % (raw[0], raw[1], raw[2])
    sim = 0.08
    gray = subprocess.check_output([
        "ffmpeg", "-v", "error", "-i", str(path), "-frames:v", "10",
        "-vf", f"chromakey={key}:{sim}:0.20,scale=240:240,format=yuva420p,alphaextract,format=gray",
        "-f", "rawvideo", "-pix_fmt", "gray", "-",
    ], env=ENV)
    total = len(gray) or 1
    semi = sum(1 for x in gray if 40 < x <= 200) / total * 100
    blend = 0.20 if semi <= 1.5 else 0.12
    return {
        "keyColor": key, "similarity": sim, "blend": blend,
        "despill": "green", "watermarkMask": False,
    }


def make_preview(src, out, color):
    """生成棋盘格叠加的绿幕抠像预览（供页面展示，不是动作包内容）。"""
    key, sim, blend = color["keyColor"], color["similarity"], color["blend"]
    checker = (
        "color=c=gray:s=720x720:r=30,format=rgb24,geq="
        "r='if(mod(floor(X/45)+floor(Y/45),2),210,150)':"
        "g='if(mod(floor(X/45)+floor(Y/45),2),210,150)':"
        "b='if(mod(floor(X/45)+floor(Y/45),2),210,150)'"
    )
    fc = (
        f"[0:v]chromakey={key}:{sim}:{blend},despill=type=green,"
        "scale=720:720,format=yuva420p[key];"
        "[1:v][key]overlay=shortest=1,format=yuv420p[out]"
    )
    subprocess.run([
        "ffmpeg", "-y", "-loglevel", "error", "-i", str(src),
        "-f", "lavfi", "-i", checker, "-filter_complex", fc,
        "-map", "[out]", "-c:v", "libx264", "-crf", "18",
        "-pix_fmt", "yuv420p", "-an", str(out),
    ], env=ENV, check=True)


def build_action_manifest(species, action_id, frame_size=480, quality=80):
    a = action_spec(species, action_id)
    trigger = a.get("defaultTrigger") or DEFAULT_TRIGGERS.get(action_id, "manual")
    return {
        "schema": 3,
        "id": f"{species}_{action_id}",
        "name": short_name(a["name"]),
        "species": species,
        "author": "animapet",
        "version": "1.0.0",
        "trigger": trigger,
        "loop": bool(a.get("loop", True)),
        "render": {"frameSize": frame_size, "quality": quality},
        "files": {"video": "video.mp4"},
    }


def status_of(species):
    if species not in SPEC["species"]:
        raise KeyError(species)
    sp = SPEC["species"][species]
    acts = []
    for a in sp["animations"]:
        aid = a["id"]
        pet_file = pet_path(species, aid)
        pet = None
        if pet_file.is_file():
            pet = {"url": url_of(pet_file), "size": pet_file.stat().st_size}
            try:
                with zipfile.ZipFile(pet_file) as z:
                    meta = json.loads(z.read("action.json"))
                pet["trigger"] = meta.get("trigger")
                pet["render"] = meta.get("render")
                pet["name"] = meta.get("name")
            except Exception:  # noqa: BLE001
                pass
        acts.append({
            "id": aid,
            "name": short_name(a["name"]),
            "trigger": a.get("defaultTrigger") or DEFAULT_TRIGGERS.get(aid, "manual"),
            "ref": url_of(ROOT / a["referenceImage"]),
            "video": url_of(video_path(species, aid)),
            "preview": url_of(ROOT / "assets" / f"{species}_{aid}.preview.mp4"),
            "pet": pet,
        })
    master = sp.get("masterReferenceImage")
    out = {
        "species": species,
        "label": sp.get("labelZh", species),
        "master": url_of(ROOT / master) if master else None,
        "actions": acts,
        "dmg": None,
    }
    dmgs = sorted((ROOT / "desktop/src-tauri/target/release/bundle/dmg").glob("*.dmg"))
    if dmgs:
        out["dmg"] = {"url": url_of(dmgs[-1]), "name": dmgs[-1].name,
                      "size": dmgs[-1].stat().st_size}
    return out


# ---------------------------------------------------------------- 任务实现

def job_refimg(job, species, photo, force=True, action=None):
    """生成单个动作的绿幕参考图（必要时先生成主参考图）。"""
    if not action:
        raise RuntimeError("缺少动作 id")
    anim = action_spec(species, action)
    sp = SPEC["species"][species]
    label = short_name(anim["name"])
    cmd = [sys.executable, "-u", "scripts/gen_refimg.py",
           "--species", species, "--source", photo]
    # 某些动作的主参考图作为输入源：主参考图缺失或比上传照片旧时先重新生成。
    src_rel = anim.get("referenceImageSource")
    if src_rel and src_rel == sp.get("masterReferenceImage"):
        master = ROOT / src_rel
        stale = (not master.is_file()) or master.stat().st_mtime < Path(photo).stat().st_mtime
        if stale:
            cmd.append("master")
    cmd.append(action)
    if force:
        cmd.append("--force")

    st = job.step(f"生成参考图 · {label}")
    try:
        run_cmd(job, cmd)
    except Exception as e:  # noqa: BLE001
        job.fail(st, str(e))
        raise
    job.ok(st)
    job.data["refs"] = [{
        "name": label,
        "url": url_of(ROOT / anim["referenceImage"]),
    }]


def job_video(job, species, action, min_frames):
    """单个动作：图生视频 → 无缝循环裁切 → 导出绿幕视频 + 抠像参数探测 + 预览。"""
    anim = action_spec(species, action)
    aid = anim["id"]
    label = short_name(anim["name"])
    raw = ROOT / "assets" / "raw" / f"{species}_{aid}.mp4"
    cut = ROOT / "assets" / "raw" / f"{species}_{aid}.cut.mp4"
    vp = video_path(species, aid)
    preview = ROOT / "assets" / f"{species}_{aid}.preview.mp4"
    VIDEOS_DIR.mkdir(parents=True, exist_ok=True)

    st = job.step(f"生成动作视频 · {label}")
    try:
        run_cmd(job, [sys.executable, "scripts/gen_video.py",
                      "--species", species, aid, "--force"])
    except Exception as e:  # noqa: BLE001
        job.fail(st, str(e))
        raise
    job.ok(st)

    st = job.step(f"循环裁切 · {label}")
    try:
        run_cmd(job, [sys.executable, "scripts/loopcut.py", str(raw),
                      "--apply", str(cut), "--min-frames", str(min_frames)])
    except Exception as e:  # noqa: BLE001
        job.fail(st, str(e))
        raise
    job.ok(st)

    st = job.step(f"导出动作视频 · {label}")
    try:
        shutil.copy2(cut, vp)
        meta = probe_video(vp)
        color = detect_key_params(vp)
        make_preview(vp, preview, color)
        job.log(
            f"视频 {meta['width']}x{meta['height']} @ {meta['fps']}fps · "
            f"{meta['durationMs']}ms · 抠像 {color['keyColor']} blend={color['blend']}"
        )
    except Exception as e:  # noqa: BLE001
        job.fail(st, str(e))
        raise
    job.ok(st)
    job.data["video"] = {
        "id": aid, "name": label,
        "url": url_of(vp), "preview": url_of(preview),
    }


def job_pet(job, species, action, frame_size=480, quality=80):
    """导出单个动作的 .pet（schema 3：action.json + video.mp4）；转码在桌面端完成。"""
    anim = action_spec(species, action)
    aid = anim["id"]
    label = short_name(anim["name"])
    src = video_path(species, aid)
    if not src.is_file():
        raise RuntimeError(f"缺少动作视频 {src.relative_to(ROOT)}，请先生成动作视频")

    staging = Path(tempfile.mkdtemp(prefix="animapet_pet_"))
    step = job.step(f"准备 {label} 的 .pet 内容")
    manifest = build_action_manifest(species, aid, frame_size, quality)
    try:
        meta = probe_video(src)
        color = detect_key_params(src)
        manifest["video"] = {**meta, "color": color}
        shutil.copy2(src, staging / "video.mp4")
        (staging / "action.json").write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        job.log(
            f"action.json：id={manifest['id']} trigger={manifest['trigger']} "
            f"render={manifest['render']} key={color['keyColor']} blend={color['blend']}"
        )
    except Exception as e:  # noqa: BLE001
        job.fail(step, str(e))
        shutil.rmtree(staging, ignore_errors=True)
        raise
    job.ok(step)

    out_path = pet_path(species, aid)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    step = job.step(f"导出 .pet（默认转码 {frame_size}px · q{quality}）")
    try:
        tmp = out_path.with_name(out_path.name + ".tmp")
        with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as z:
            for p in sorted(staging.rglob("*")):
                if p.is_file():
                    z.write(p, p.relative_to(staging).as_posix())
        tmp.replace(out_path)
        job.log(f"已写出 {out_path.relative_to(ROOT)} ({out_path.stat().st_size // 1024} KB)")
    except Exception as e:  # noqa: BLE001
        job.fail(step, str(e))
        raise
    finally:
        shutil.rmtree(staging, ignore_errors=True)
    job.ok(step)
    job.data["pet"] = {"url": url_of(out_path), "size": out_path.stat().st_size}
    job.data["frameSize"] = frame_size
    job.data["quality"] = quality


# ---------------------------------------------------------------- HTTP

MIME = {
    ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
    ".mp4": "video/mp4", ".mov": "video/quicktime", ".zip": "application/zip",
    ".dmg": "application/octet-stream", ".webp": "image/webp",
    ".pet": "application/x-xiaochong-pet",
}


def parse_multipart(body, boundary):
    """极简 multipart/form-data 解析：只处理文本字段与单个文件字段。"""
    out = {}
    for part in body.split(b"--" + boundary):
        part = part.strip(b"\r\n")
        if not part or part == b"--" or b"\r\n\r\n" not in part:
            continue
        head, data = part.split(b"\r\n\r\n", 1)
        if data.endswith(b"\r\n"):
            data = data[:-2]
        name = fname = None
        for line in head.split(b"\r\n"):
            if line.lower().startswith(b"content-disposition"):
                m = re.search(rb'name="([^"]*)"', line)
                if m:
                    name = m.group(1).decode()
                m = re.search(rb'filename="([^"]*)"', line)
                if m:
                    fname = m.group(1).decode()
        if name:
            out[name] = (fname, data) if fname is not None else data.decode("utf-8", "replace")
    return out


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):  # 安静一点
        pass

    # ---- helpers
    def send_bytes(self, data, ctype, status=200, extra=None):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def send_json(self, obj, status=200):
        self.send_bytes(json.dumps(obj, ensure_ascii=False).encode(), MIME[".json"], status)

    def send_file(self, path):
        path = Path(path)
        size = path.stat().st_size
        ctype = MIME.get(path.suffix.lower(), "application/octet-stream")
        rng = self.headers.get("Range")
        start, end = 0, size - 1
        if rng and rng.startswith("bytes="):
            m = re.match(r"bytes=(\d*)-(\d*)", rng)
            if m:
                if m.group(1):
                    start = int(m.group(1))
                if m.group(2):
                    end = min(int(m.group(2)), size - 1)
            self.send_response(206)
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        else:
            self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(end - start + 1))
        self.send_header("Accept-Ranges", "bytes")
        if path.suffix.lower() in (".zip", ".dmg", ".pet"):
            self.send_header("Content-Disposition", f'attachment; filename="{path.name}"')
        self.end_headers()
        if self.command == "HEAD":
            return
        with path.open("rb") as f:
            f.seek(start)
            remaining = end - start + 1
            while remaining > 0:
                chunk = f.read(min(1 << 20, remaining))
                if not chunk:
                    break
                self.wfile.write(chunk)
                remaining -= len(chunk)

    def body(self):
        n = int(self.headers.get("Content-Length") or 0)
        return self.rfile.read(n) if n else b""

    def json_body(self):
        raw = self.body()
        return json.loads(raw) if raw else {}

    # ---- routing
    def do_GET(self):
        self.route()

    def do_HEAD(self):
        self.route()

    def do_POST(self):
        try:
            path = urllib.parse.urlparse(self.path).path
            if path == "/api/upload":
                return self.api_upload()
            if path == "/api/refimg":
                return self.api_refimg()
            if path == "/api/video":
                return self.api_video()
            if path == "/api/pet":
                return self.api_pet()
            return self.send_json({"error": "unknown api"}, 404)
        except Exception as e:  # noqa: BLE001
            self.send_json({"error": str(e)}, 500)

    def route(self):
        try:
            u = urllib.parse.urlparse(self.path)
            path, q = u.path, urllib.parse.parse_qs(u.query)

            if path == "/api/species":
                out = [{"id": s, "label": v.get("labelZh", s),
                        "actions": [{"id": a["id"], "name": short_name(a["name"])}
                                    for a in v["animations"]]}
                       for s, v in SPEC["species"].items()]
                return self.send_json(out)

            if path == "/api/status":
                return self.send_json(status_of(q.get("species", ["cat"])[0]))

            if path == "/api/file":
                return self.serve_repo_file(q.get("path", [""])[0])

            if path.startswith("/api/job/"):
                job = JOBS.get(path.rsplit("/", 1)[-1])
                return self.send_json(job.snapshot() if job else {"error": "not found"},
                                      200 if job else 404)

            if path.startswith("/api/photo/"):
                sid = path.rsplit("/", 1)[-1]
                return self.serve_photo(sid)

            if path == "/api/actions":
                sp = SPEC["species"].get(q.get("species", ["cat"])[0])
                return self.send_json([{"id": a["id"], "name": short_name(a["name"])}
                                       for a in sp["animations"]] if sp else [])

            if path.startswith("/api/"):
                return self.send_json({"error": "unknown api"}, 404)

            return self.serve_static(path)
        except KeyError as e:
            self.send_json({"error": f"unknown species {e}"}, 400)
        except Exception as e:  # noqa: BLE001
            self.send_json({"error": str(e)}, 500)

    def serve_static(self, path):
        rel = "index.html" if path in ("/", "") else path.lstrip("/")
        target = (STATIC / rel).resolve()
        if not str(target).startswith(str(STATIC)) or not target.is_file():
            return self.send_json({"error": "not found"}, 404)
        self.send_bytes(target.read_bytes(),
                        MIME.get(target.suffix.lower(), "application/octet-stream"))

    def serve_repo_file(self, rel):
        target = (ROOT / rel).resolve()
        allowed = any(str(target).startswith(str((ROOT / d).resolve())) for d in ALLOW_DIRS)
        if not allowed or not target.is_file():
            return self.send_json({"error": "not found"}, 404)
        self.send_file(target)

    def serve_photo(self, sid):
        d = SESSIONS / re.sub(r"[^0-9a-f]", "", sid)
        if not d.is_dir():
            return self.send_json({"error": "not found"}, 404)
        for f in d.iterdir():
            if f.name.startswith("source"):
                return self.send_file(f)
        return self.send_json({"error": "not found"}, 404)

    # POST /api/upload  (multipart: species, photo)
    def api_upload(self):
        ctype = self.headers.get("Content-Type", "")
        m = re.search(r"boundary=([^;]+)", ctype)
        if not m:
            return self.send_json({"error": "需要 multipart/form-data"}, 400)
        form = parse_multipart(self.body(), m.group(1).strip('"').encode())
        species = form.get("species", "cat")
        photo = form.get("photo")
        if not isinstance(photo, tuple) or not photo[1]:
            return self.send_json({"error": "没有收到图片"}, 400)
        fname, data = photo
        ext = Path(fname or "").suffix.lower() or ".jpg"
        if ext not in (".jpg", ".jpeg", ".png", ".webp", ".heic", ".bmp"):
            return self.send_json({"error": f"不支持的图片格式 {ext}"}, 400)
        sid = uuid.uuid4().hex[:16]
        d = SESSIONS / sid
        d.mkdir(parents=True, exist_ok=True)
        path = d / f"source{ext}"
        path.write_bytes(data)
        return self.send_json({"session": sid, "species": species,
                               "photo": f"/api/photo/{sid}",
                               "abs": str(path)})

    def api_refimg(self):
        b = self.json_body()
        species = b.get("species", "cat")
        if species not in SPEC["species"]:
            return self.send_json({"error": f"unknown species {species}"}, 400)
        action = b.get("action")
        if not isinstance(action, str) or not action:
            return self.send_json({"error": "请选择动作"}, 400)
        if action not in {a["id"] for a in actions_of(species)}:
            return self.send_json({"error": f"unknown action {action}"}, 400)

        sid = b.get("session")
        photo_url = b.get("photo")
        if not sid and isinstance(photo_url, str):
            match = re.fullmatch(r"/api/photo/([0-9a-f]{16})", photo_url)
            sid = match.group(1) if match else None
        if not isinstance(sid, str) or not re.fullmatch(r"[0-9a-f]{16}", sid):
            return self.send_json({"error": "请先上传照片"}, 400)

        session_dir = SESSIONS / sid
        photos = list(session_dir.glob("source.*")) if session_dir.is_dir() else []
        if len(photos) != 1 or not photos[0].is_file():
            return self.send_json({"error": "上传照片已失效，请重新上传"}, 400)
        photo = str(photos[0].resolve())

        job = submit(
            "refimg",
            f"生成参考图 · {short_name(action_spec(species, action)['name'])}",
            lambda j: job_refimg(j, species, photo, force=b.get("force", True), action=action),
        )
        return self.send_json({"job": job.id})

    def api_video(self):
        b = self.json_body()
        species = b.get("species", "cat")
        if species not in SPEC["species"]:
            return self.send_json({"error": f"unknown species {species}"}, 400)
        action = b.get("action")
        if not isinstance(action, str) or action not in {a["id"] for a in actions_of(species)}:
            return self.send_json({"error": f"unknown action {action}"}, 400)
        job = submit(
            "video",
            f"生成动作视频 · {short_name(action_spec(species, action)['name'])}",
            lambda j: job_video(j, species, action, int(b.get("minFrames", 90))),
        )
        return self.send_json({"job": job.id})

    def api_pet(self):
        b = self.json_body()
        species = b.get("species", "cat")
        if species not in SPEC["species"]:
            return self.send_json({"error": f"unknown species {species}"}, 400)
        action = b.get("action")
        if not isinstance(action, str) or action not in {a["id"] for a in actions_of(species)}:
            return self.send_json({"error": f"unknown action {action}"}, 400)
        try:
            frame_size = int(b.get("frameSize", 480))
            quality = int(b.get("quality", 80))
        except (TypeError, ValueError):
            return self.send_json({"error": "帧边长与逐帧质量必须是整数"}, 400)
        if not 64 <= frame_size <= 1024:
            return self.send_json({"error": "帧边长需在 64-1024 之间"}, 400)
        if not 1 <= quality <= 100:
            return self.send_json({"error": "逐帧质量需在 1-100 之间"}, 400)
        job = submit(
            "pet",
            f"导出 .pet · {short_name(action_spec(species, action)['name'])}",
            lambda j: job_pet(j, species, action, frame_size, quality),
        )
        return self.send_json({"job": job.id})

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default="127.0.0.1", help="监听地址（Docker 容器内用 0.0.0.0）")
    ap.add_argument("--port", type=int, default=8770)
    args = ap.parse_args()
    SESSIONS.mkdir(parents=True, exist_ok=True)
    srv = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"Animapet 自用生成入口：http://{args.host}:{args.port}/")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()

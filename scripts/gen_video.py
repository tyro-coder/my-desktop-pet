#!/usr/bin/env python3
"""gen_video.py — 直接用 DashScope「图生视频(异步)」REST 生成绿幕原始片段。

为什么不用 `bl video generate`
----------------------------
`bl video generate` 没有暴露 DashScope 的 `parameters.audio` 开关，而
wan2.6-i2v-flash 的 `audio` 默认是 true（生成有声视频，720P 有声 0.3 元/秒）。
本项目交付的是无声循环动画（后续 scripts/keyout.sh 用 `-an` 丢弃音轨），有声档
每段都白付一倍的钱。本脚本显式传 `audio=false`，落到无声档（720P 0.15 元/秒）。

用法
----
  gen_video.py [--species cat|dog] [action_id ...]
        # 省略 action_id 则生成该物种在 animations.json 里的全部动作
        # 省略 --species 默认 cat（保持旧行为）
输出
----
  assets/raw/<species>_<id>.mp4    # 960x960、无音轨的绿幕原始片段（待 loopcut + keyout）
"""
import base64
import json
import mimetypes
import os
import shutil
import sys
import time
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CFG = os.environ.get("BAILIAN_CONFIG", os.path.expanduser("~/.bailian/config.json"))
POLL_INTERVAL = 10
POLL_TIMEOUT = 15 * 60


def load_cfg():
    # Docker/服务器部署可直接注入环境变量；否则回落到 ~/.bailian/config.json。
    key = os.environ.get("BAILIAN_API_KEY")
    base = os.environ.get("BAILIAN_BASE_URL")
    if not key or not base:
        d = json.load(open(CFG, encoding="utf-8"))
        key = key or d["api_key"]
        base = base or d["base_url"]
    base = base.rstrip("/")
    if not base.endswith("/api/v1"):
        base += "/api/v1"
    return key, base


def data_uri(path):
    mt = mimetypes.guess_type(path)[0] or "image/png"
    with open(path, "rb") as f:
        return f"data:{mt};base64," + base64.b64encode(f.read()).decode()


def _call(req):
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        raise SystemExit(f"HTTP {e.code}: {e.read().decode(errors='replace')[:1000]}")


def post_json(url, key, payload):
    return _call(urllib.request.Request(
        url, data=json.dumps(payload).encode(), method="POST",
        headers={"Authorization": f"Bearer {key}",
                 "Content-Type": "application/json",
                 "X-DashScope-Async": "enable"}))


def get_json(url, key):
    return _call(urllib.request.Request(url, headers={"Authorization": f"Bearer {key}"}))


def main():
    key, base = load_cfg()
    spec = json.load(open(os.path.join(ROOT, "prompts/animations.json"), encoding="utf-8"))
    v, neg = spec["video"], spec["globalNegative"]

    args = sys.argv[1:]
    species = "cat"
    if "--species" in args:
        i = args.index("--species")
        species = args[i + 1]
        del args[i:i + 2]
    force = "--force" in args
    args = [a for a in args if a != "--force"]
    if species not in spec["species"]:
        raise SystemExit(f"unknown species '{species}', expected one of {list(spec['species'])}")
    sp = spec["species"][species]
    want = set(args)
    raw_dir = os.path.join(ROOT, "assets/raw")
    os.makedirs(raw_dir, exist_ok=True)

    for anim in sp["animations"]:
        aid = anim["id"]
        if want and aid not in want:
            continue
        img = os.path.join(ROOT, anim["referenceImage"])
        if not os.path.exists(img):
            raise SystemExit(f"[gen] {aid}: reference image not found: {img}")
        out = os.path.join(raw_dir, f"{sp['id']}_{aid}.mp4")
        if os.path.exists(out) and not force:
            print(f"[gen] {aid}: exists, skip ({out})")
            continue
        payload = {
            "model": v["model"],
            "input": {"prompt": anim["prompt"],
                      "negative_prompt": neg + anim.get("negativeExtra", ""),
                      "img_url": data_uri(img)},
            "parameters": {"resolution": v["resolution"], "duration": v["durationSeconds"],
                           "prompt_extend": False, "audio": False, "watermark": False},
        }
        print(f"[gen] {aid}: create task — {v['model']} {v['resolution']} {v['durationSeconds']}s audio=false")
        task_id = post_json(f"{base}/services/aigc/video-generation/video-synthesis", key, payload)["output"]["task_id"]
        print(f"[gen] {aid}: task {task_id}")

        deadline = time.time() + POLL_TIMEOUT
        while True:
            time.sleep(POLL_INTERVAL)
            try:
                st = get_json(f"{base}/tasks/{task_id}", key)
            except (urllib.error.URLError, TimeoutError, OSError) as e:
                print(f"[gen] {aid}: poll error ({e}), retry ...")
                if time.time() > deadline:
                    raise SystemExit(f"[gen] {aid}: poll timeout (task {task_id})")
                continue
            status = st["output"]["task_status"]
            if status == "SUCCEEDED":
                url = st["output"]["video_url"]
                break
            if status != "RUNNING" and status != "PENDING":
                raise SystemExit(f"[gen] {aid}: {status} -> {json.dumps(st, ensure_ascii=False)[:800]}")
            if time.time() > deadline:
                raise SystemExit(f"[gen] {aid}: poll timeout (task {task_id})")
            print(f"[gen] {aid}: {status} ...")

        for attempt in range(1, 6):
            try:
                with urllib.request.urlopen(url, timeout=300) as r, open(out, "wb") as f:
                    shutil.copyfileobj(r, f)
                break
            except (urllib.error.URLError, TimeoutError, OSError) as e:
                if attempt == 5:
                    raise
                print(f"[gen] {aid}: download error ({e}), retry {attempt}/5 ...")
                time.sleep(5)
        print(f"[gen] {aid}: saved {out} ({os.path.getsize(out)//1024} KB)")


if __name__ == "__main__":
    main()

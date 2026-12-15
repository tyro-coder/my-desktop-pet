#!/usr/bin/env python3
"""gen_refimg.py — 从原始照片图生图，产出每个动作的「绿幕参考图」（即图生视频首帧）。

为什么要有这个脚本
------------------
animations.json 里每个动作只记录了 referenceImage（绿幕参考图路径）+ prompt（动作视频提示词），
但「怎么从用户原始照片生成这张参考图」这一步没有固化（猫的参考图当时是在别的机器上用
`bl image edit` 手工出的，命令未记录）。本脚本把这一步固化下来：

  sourcePhoto（真实照片） --图生图--> 绿幕参考图（第一帧） --图生视频--> 动作片段

调用 DashScope 同步多模态接口（model=wan2.6-image，parameters.enable_interleave=false 即图像编辑
模式），把返回的绿幕 PNG 下载到该动作的 referenceImage 路径。

用法
----
  gen_refimg.py [--species cat|dog] [action_id ...] [--force] [--source PATH]
      # 省略 action_id 则生成该物种下所有带 referenceImagePrompt 的动作
      # 特殊 action_id "master"：只生成物种级主参考图（species.masterReferenceImage）
      # --force 覆盖已存在的参考图（默认已存在则跳过）
      # --source PATH 用指定照片替代 spec 里的 sourcePhoto（供自用网页入口上传图片后调用）

输入图选择
----------
  默认以 species.sourcePhoto（原始照片）为图生图输入。若某动作声明了 referenceImageSource，
  则改用该图作为输入——用于「两步锚定」：先由原始照片生成一张姿态变化很小的主参考图
  （species.masterReferenceImage / masterReferencePrompt），再以它作为输入生成姿态大改的
  参考图（如仰躺露肚皮），从而最大限度锁住形象、减少漂移与多肢。

输出
----
  写入 animations.json 里各动作的 referenceImage 路径（如 assets/ref/dogv3_nest_001.png）
  生成后会调用 pad_refimg() 兜底：把主体等比缩放并居中到绿幕画布上，默认只缩小、保证四周
  至少 20% 绿边（可选 referenceMargin 改目标边距，referenceExact=true 时允许放大以填满目标框），
  避免图生视频时肢体/尾巴被画面边缘截断（形象不变，仅改变大小与绿边）。
"""
import base64
import json
import mimetypes
import os
import sys
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CFG = os.environ.get("BAILIAN_CONFIG", os.path.expanduser("~/.bailian/config.json"))
MODEL = "wan2.6-image"
SIZE = "1280*1280"  # 强制正方形输出；缺省 "1K" 会跟随输入图宽高比（原始照片多为 4:3）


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
    mt = mimetypes.guess_type(path)[0] or "image/jpeg"
    with open(path, "rb") as f:
        return f"data:{mt};base64," + base64.b64encode(f.read()).decode()


def _call(req):
    try:
        with urllib.request.urlopen(req, timeout=300) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        raise SystemExit(f"HTTP {e.code}: {e.read().decode(errors='replace')[:1000]}")


def post_json(url, key, payload):
    return _call(urllib.request.Request(
        url, data=json.dumps(payload).encode(), method="POST",
        headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"}))


def first_image_url(resp):
    choices = resp.get("output", {}).get("choices") or []
    for ch in choices:
        for item in ch.get("message", {}).get("content", []):
            if item.get("image"):
                return item["image"]
    raise SystemExit(f"no image in response: {json.dumps(resp, ensure_ascii=False)[:800]}")


def pad_refimg(path, margin=0.20, exact=False):
    """保证绿幕参考图的非绿主体四周至少有 `margin` 的纯绿留白。

    为什么需要：模型并不总会遵守提示词里的“四周留 20% 绿边”，一旦主体贴边，图生视频
    时肢体/尾巴一伸展就会被画面边缘截断（上一版就是因此重做的）。这里用确定性后处理兜底：
    把主体等比缩放（默认只缩小；exact=True 时也允许放大，使主体刚好填满 (1-2*margin) 的目标框）
    并居中贴到绿幕画布上，形象 100% 不变，仅改变大小与绿边。已是目标边距时不改动。
    返回 True 表示已重新保存。
    """
    from PIL import Image
    import numpy as np
    im = Image.open(path).convert("RGB")
    a = np.asarray(im)
    H, W = a.shape[:2]
    corners = np.stack([a[0, 0], a[0, -1], a[-1, 0], a[-1, -1]]).astype(np.int16)
    key = np.median(corners, 0).astype(np.int16)          # 背景绿取自四角中位色
    dist = np.abs(a.astype(np.int16) - key).sum(2)
    ys, xs = np.where(dist > 90)                           # 远离背景色 = 主体
    if len(ys) == 0:
        return False
    x0, x1, y0, y1 = int(xs.min()), int(xs.max()) + 1, int(ys.min()), int(ys.max()) + 1
    tgt = int(round((1 - 2 * margin) * min(W, H)))
    s = min(tgt / (x1 - x0), tgt / (y1 - y0))
    if not exact:
        s = min(s, 1.0)                                    # 默认只缩小，绝不放大
    if abs(s - 1.0) < 1e-3:
        return False                                       # 已是目标边距，无需处理
    resample = getattr(Image, "Resampling", Image).LANCZOS
    roi = im.crop((x0, y0, x1, y1))
    roi = roi.resize((max(1, round(roi.width * s)), max(1, round(roi.height * s))), resample)
    canvas = Image.new("RGB", (W, H), tuple(int(v) for v in key))
    canvas.paste(roi, ((W - roi.width) // 2, (H - roi.height) // 2))
    canvas.save(path)
    return True


def resolve(path):
    """Turn a repo-relative path into an absolute one; absolute paths pass through."""
    return path if os.path.isabs(path) else os.path.join(ROOT, path)


def flatten_bg(path, thresh=90, target=(0, 255, 0)):
    """把绿幕背景统一压成纯绿（#00FF00）。

    为什么需要：wan2.6-image 在「图像编辑」模式下，主体周围常残留一块深浅与四角
    背景绿不同的矩形/拼板（模型是「贴图」式合成，实测差可达 30/255）。chromakey 只
    认一个 key 色，抠不掉这块矩形，最终成片上会留下一个淡绿色方块。这里从四角做
    flood fill：把与角落背景绿相近（绝对差之和 <= thresh）、且与画面边缘连通的像素
    统一涂成纯绿；主体、小球等与边缘不连通的独立色块不受影响。返回 True 表示确已改写。
    """
    from PIL import Image, ImageDraw
    im = Image.open(path).convert("RGB")
    W, H = im.size
    before = im.getpixel((0, 0))
    for xy in ((0, 0), (W - 1, 0), (0, H - 1), (W - 1, H - 1)):
        ImageDraw.floodfill(im, xy, tuple(int(v) for v in target), thresh=thresh)
    changed = im.getpixel((0, 0)) != before
    if changed:
        im.save(path)
    return changed


def gen_one(key, base, src_path, prompt, out, label, margin=0.20, exact=False):
    """图生图：以 src_path 为输入图、prompt 为指令生成一张图到 out，再兜底补边。"""
    os.makedirs(os.path.dirname(out), exist_ok=True)
    payload = {
        "model": MODEL,
        "input": {"messages": [{"role": "user", "content": [
            {"image": data_uri(src_path)},
            {"text": prompt},
        ]}]},
        "parameters": {"prompt_extend": False, "watermark": False,
                       "n": 1, "enable_interleave": False, "size": SIZE},
    }
    print(f"[ref] {label}: create task — {MODEL} size={SIZE} "
          f"(img2img from {os.path.relpath(src_path, ROOT)})")
    resp = post_json(f"{base}/services/aigc/multimodal-generation/generation", key, payload)
    if resp.get("code"):
        raise SystemExit(f"[ref] {label}: {resp['code']} -> {resp.get('message')}")
    url = first_image_url(resp)
    with urllib.request.urlopen(url, timeout=300) as r, open(out, "wb") as f:
        f.write(r.read())
    padded = pad_refimg(out, margin, exact)
    flat = flatten_bg(out)
    print(f"[ref] {label}: saved {out} ({os.path.getsize(out)//1024} KB)"
          + (f"  [fitted to {margin:.0%} margin]" if padded else "")
          + ("  [bg flattened]" if flat else ""))


def main():
    key, base = load_cfg()
    spec = json.load(open(os.path.join(ROOT, "prompts/animations.json"), encoding="utf-8"))

    args = sys.argv[1:]
    force = "--force" in args
    args = [a for a in args if a != "--force"]
    source = None
    if "--source" in args:
        i = args.index("--source")
        source = args[i + 1]
        del args[i:i + 2]
    species = "cat"
    if "--species" in args:
        i = args.index("--species")
        species = args[i + 1]
        del args[i:i + 2]
    if species not in spec["species"]:
        raise SystemExit(f"unknown species '{species}', expected one of {list(spec['species'])}")
    sp = spec["species"][species]
    want = set(args)  # 动作 id；特殊 id "master" 表示只生成物种级主参考图

    base_src = source or sp.get("sourcePhoto")
    src = resolve(base_src) if base_src else None
    if src and not os.path.exists(src):
        raise SystemExit(f"source photo not found: {src}")

    # 1) 物种级「主参考图」（可选）：由原始照片图生图得到，姿态变化小、形象最接近照片，
    #    供各动作的 referenceImageSource 作为锚定输入，避免直接大改姿态导致形象漂移。
    if sp.get("masterReferenceImage") and (not want or "master" in want):
        if not src:
            raise SystemExit(f"species '{species}' 没有 sourcePhoto（生成 master 需要原始照片），请用 --source 指定")
        out = os.path.join(ROOT, sp["masterReferenceImage"])
        if os.path.exists(out) and not force:
            print(f"[ref] master: exists, skip ({sp['masterReferenceImage']})")
        else:
            gen_one(key, base, src, sp["masterReferencePrompt"], out, "master")

    # 2) 各动作参考图：默认以原始照片为输入图；若动作声明了 referenceImageSource 则改用它（锚定）。
    for anim in sp["animations"]:
        aid = anim["id"]
        if want and aid not in want:
            continue
        prompt = anim.get("referenceImagePrompt")
        if not prompt:
            print(f"[ref] {aid}: no referenceImagePrompt, skip")
            continue
        out = os.path.join(ROOT, anim["referenceImage"])
        if os.path.exists(out) and not force:
            print(f"[ref] {aid}: exists, skip ({anim['referenceImage']})")
            continue
        src_rel = anim.get("referenceImageSource") or base_src
        if not src_rel:
            raise SystemExit(f"[ref] {aid}: 既无 referenceImageSource，species 也无 sourcePhoto，请用 --source 指定输入照片")
        src_path = resolve(src_rel)
        if not os.path.exists(src_path):
            raise SystemExit(f"[ref] {aid}: source not found: {src_path}")
        gen_one(key, base, src_path, prompt, out, aid,
                margin=anim.get("referenceMargin", 0.20),
                exact=anim.get("referenceExact", False))


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""从动作包 (.pack.zip) 提取「切换测试」所需素材。

产物（默认写入 ./out，已被 .gitignore 忽略）:
  out/<name>.webp              原始动画 WebP（供模式 A：<img> 播放对照）
  out/frames/<name>/*.png      逐帧合成后的 RGBA PNG（供模式 B/C：预解码帧渲染）
  out/frames/<name>.json       { width, height, frameCount, fps, durationsMs[] }

依赖: Pillow（读动画 WebP 时会正确合成各帧的 dispose/blend，输出为完整画面）。

用法:
  python3 extract_frames.py                       # 默认 cat_idle 包, 256px
  python3 extract_frames.py --size 720            # 满分辨率（解码更重, 用于压力测试）
  python3 extract_frames.py --pack ../../packs/dist/dog_pet.pack.zip
"""
import argparse
import json
import shutil
import sys
import tempfile
import zipfile
from pathlib import Path

from PIL import Image

HERE = Path(__file__).resolve().parent
DEFAULT_PACK = HERE / ".." / ".." / "packs" / "dist" / "cat_idle.pack.zip"


def extract_pack(pack: Path, out: Path, size: int) -> list[dict]:
    out.mkdir(parents=True, exist_ok=True)
    (out / "frames").mkdir(parents=True, exist_ok=True)

    tmp = Path(tempfile.mkdtemp(prefix="pack_"))
    try:
        with zipfile.ZipFile(pack) as z:
            z.extractall(tmp)

        webps = sorted((tmp / "assets").glob("*.webp"))
        if not webps:
            sys.exit(f"压缩包内没有 webp: {pack}")

        meta: list[dict] = []
        for src in webps:
            name = src.stem
            # 模式 A 直接播放原始文件
            shutil.copy2(src, out / f"{name}.webp")

            # 模式 B/C 逐帧 PNG
            fdir = out / "frames" / name
            if fdir.exists():
                shutil.rmtree(fdir)
            fdir.mkdir(parents=True)

            im = Image.open(src)
            n = getattr(im, "n_frames", 1)
            durations: list[int] = []
            for i in range(n):
                im.seek(i)
                durations.append(int(im.info.get("duration", 33)))
                frame = im.convert("RGBA")
                if size and (frame.width != size or frame.height != size):
                    frame = frame.resize((size, size), Image.LANCZOS)
                frame.save(fdir / f"{i:04d}.png")

            fps = round(1000 / (sum(durations) / len(durations)), 2) if durations else 0
            info = {
                "name": name,
                "width": size,
                "height": size,
                "frameCount": n,
                "fps": fps,
                "durationsMs": durations,
                "sourceBytes": src.stat().st_size,
            }
            (out / "frames" / f"{name}.json").write_text(
                json.dumps(info, ensure_ascii=False), encoding="utf-8"
            )
            meta.append(info)
            print(
                f"  {name}: {n} 帧, {size}x{size}, "
                f"{src.stat().st_size / 1024:.0f}KB, ~{fps}fps"
            )

        (out / "manifest.json").write_text(
            json.dumps({"actions": meta, "frameSize": size}, ensure_ascii=False),
            encoding="utf-8",
        )
        return meta
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--pack", type=Path, default=DEFAULT_PACK)
    ap.add_argument("--out", type=Path, default=HERE / "out")
    ap.add_argument("--size", type=int, default=256, help="每帧 PNG 边长（默认 256）")
    args = ap.parse_args()

    pack = args.pack.resolve()
    if not pack.is_file():
        sys.exit(f"找不到动作包: {pack}")
    print(f"从 {pack.name} 提取 -> {args.out} (帧尺寸 {args.size}px)")
    meta = extract_pack(pack, args.out, args.size)
    total = sum(m["frameCount"] for m in meta)
    approx = total * meta[0]["width"] ** 2 * 4 / 1048576 if meta else 0
    print(f"完成: {len(meta)} 个动作, {total} 帧, 预解码约需 {approx:.0f}MB 显存/内存")


if __name__ == "__main__":
    main()

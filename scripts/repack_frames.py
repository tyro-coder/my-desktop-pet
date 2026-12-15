#!/usr/bin/env python3
"""把动作包升级为「逐帧载体」：在保留动画 WebP 的同时，附上预解码帧。

为什么要有这个脚本:
  tools/webp-test/switch.html 的对比测试表明，切动作的卡顿来自 <img> 对动画
  WebP 的重新解码。方案 D（WebGL 预解码纹理）切换零解码、稳态帧率最好，
  但需要逐帧素材 + 每帧时长。本脚本把现有包升级成这种双载体格式：

    assets/<clip>.webp                    原动画 WebP（保留，作为 <img> 回退载体）
    assets/frames/<actionId>/NNNN.webp    逐帧静止 WebP（带 alpha，供 WebGL 上传纹理）
    pack.json  actions[] 增补:
        files.frames   = "assets/frames/<actionId>"
        durationsMs    = [33, 33, ...]      每帧时长（来自动画 WebP 自身声明）
        frameSize      = N                 帧边长（正方形）

  帧尺寸默认 320：桌宠最大显示 300 逻辑像素，320 已覆盖；纹理内存约为
  帧数 x 边长² x 4 字节（320² 约 0.4MB/帧），是 WebGL 方案的主要开销。

用法:
  python3 scripts/repack_frames.py                          # 升级 packs/dist 下全部包
  python3 scripts/repack_frames.py --pack packs/dist/cat_idle.pack.zip
  python3 scripts/repack_frames.py --frame-size 512 --quality 80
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
ROOT = HERE.parent
DIST = ROOT / "packs" / "dist"


def pad4(i: int) -> str:
    return f"{i:04d}"


def upgrade_pack(pack: Path, out: Path, frame_size: int, quality: int) -> dict:
    tmp = Path(tempfile.mkdtemp(prefix="repack_"))
    try:
        if pack.is_dir():
            shutil.copytree(pack, tmp / "pack")
        else:
            with zipfile.ZipFile(pack) as z:
                z.extractall(tmp / "pack")
        root = tmp / "pack"
        if not (root / "pack.json").is_file() and any(
            p.join("pack.json").is_file() for p in root.iterdir() if p.is_dir()
        ):
            root = next(p for p in root.iterdir() if p.is_dir())

        manifest = json.loads((root / "pack.json").read_text(encoding="utf-8"))
        stats = {"id": manifest["id"], "actions": []}
        total_frames = 0
        total_frame_bytes = 0
        for action in manifest["actions"]:
            webp_rel = action["files"]["webp"]
            src = root / webp_rel
            frames_dir_rel = f"assets/frames/{action['id']}"
            frames_dir = root / frames_dir_rel
            if frames_dir.exists():
                shutil.rmtree(frames_dir)
            frames_dir.mkdir(parents=True)

            im = Image.open(src)
            n = getattr(im, "n_frames", 1)
            durations: list[int] = []
            for i in range(n):
                im.seek(i)
                durations.append(int(im.info.get("duration", 33)))
                frame = im.convert("RGBA")
                if frame.width != frame_size or frame.height != frame_size:
                    frame = frame.resize((frame_size, frame_size), Image.LANCZOS)
                dest = frames_dir / f"{pad4(i)}.webp"
                frame.save(dest, "WEBP", quality=quality, method=6)
                total_frame_bytes += dest.stat().st_size
            im.close()

            action["files"]["frames"] = frames_dir_rel
            action["durationsMs"] = durations
            action["frameSize"] = frame_size
            total_frames += n
            stats["actions"].append({"id": action["id"], "frames": n})

        (root / "pack.json").write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
        )

        out.parent.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
            for p in sorted(root.rglob("*")):
                if p.is_file():
                    z.write(p, p.relative_to(root).as_posix())

        vram = total_frames * frame_size * frame_size * 4 / 1048576
        stats.update(
            frames=total_frames,
            frameBytes=total_frame_bytes,
            vramMB=round(vram),
        )
        return stats
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--pack", type=Path, default=None, help="单个包（zip 或目录）；缺省处理 packs/dist 全部包")
    ap.add_argument("--out", type=Path, default=None, help="输出 zip 路径（默认写回同名 .pack.zip）")
    ap.add_argument("--frame-size", type=int, default=320, help="帧边长（默认 320，覆盖 300px 最大显示档）")
    ap.add_argument("--quality", type=int, default=80, help="逐帧静止 WebP 质量（默认 80）")
    args = ap.parse_args()

    packs: list[Path]
    if args.pack:
        packs = [args.pack.resolve()]
    else:
        packs = sorted(DIST.glob("*.pack.zip"))
        if not packs:
            sys.exit(f"packs/dist 下没有 .pack.zip：{DIST}")

    for pack in packs:
        out = args.out or (DIST / f"{pack.stem.split('.pack')[0]}.pack.zip")
        stats = upgrade_pack(pack, out, args.frame_size, args.quality)
        print(
            f"{pack.name} -> {out.name}: {len(stats['actions'])} 动作 / {stats['frames']} 帧, "
            f"帧载体 {stats['frameBytes'] / 1048576:.1f}MB, 预估纹理显存 ~{stats['vramMB']}MB"
        )


if __name__ == "__main__":
    main()

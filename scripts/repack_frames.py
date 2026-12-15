#!/usr/bin/env python3
"""把动作包转换为「逐帧载体」：只保留逐帧静止 WebP，去掉整段动画 WebP。

为什么要有这个脚本:
  tools/webp-test/switch.html 的对比测试表明，切动作的卡顿来自 <img> 对动画
  WebP 的重新解码。方案 D（WebGL 预解码纹理）切换零解码、稳态帧率最好，
  但需要逐帧素材 + 每帧时长。本脚本把现有包转换成纯逐帧格式：

    assets/frames/<actionId>/NNNN.webp    逐帧静止 WebP（带 alpha，供 WebGL 上传纹理）
    pack.json  actions[]:
        files.frames   = "assets/frames/<actionId>"
        durationsMs    = [33, 33, ...]      每帧时长（来自动画 WebP 自身声明）
        frameSize      = N                 帧边长（正方形）

  输入包里的整段动画 WebP（files.webp）在生成逐帧图后会被移除，不再打进
  输出包，避免整段动画与逐帧素材重复占用体积。仓库 assets/ 下的动画 WebP
  源素材不会被删除。

  帧尺寸默认 320：桌宠最大显示 300 逻辑像素，320 已覆盖；纹理内存约为
  帧数 x 边长² x 4 字节（320² 约 0.4MB/帧），是 WebGL 方案的主要开销。

用法:
  python3 scripts/repack_frames.py                          # 转换 packs/dist 下全部包
  python3 scripts/repack_frames.py --pack packs/dist/cat_idle.pack.zip
  python3 scripts/repack_frames.py --pack path/to/pack_dir  # 原地转换目录（如已安装的动作包）
  python3 scripts/repack_frames.py --pack path/to/pack_dir --out out.zip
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


def _locate_root(base: Path) -> Path:
    """包里可能套了一层目录，统一找到真正持有 pack.json 的那一层。"""
    if (base / "pack.json").is_file():
        return base
    subs = [p for p in base.iterdir() if p.is_dir() and (p / "pack.json").is_file()]
    if len(subs) == 1:
        return subs[0]
    return base


def _extract(pack: Path, dest: Path) -> Path:
    if pack.is_dir():
        shutil.copytree(pack, dest)
    else:
        with zipfile.ZipFile(pack) as z:
            z.extractall(dest)
    return _locate_root(dest)


def _write_zip(root: Path, out: Path) -> None:
    out.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for p in sorted(root.rglob("*")):
            if p.is_file():
                z.write(p, p.relative_to(root).as_posix())


def upgrade_root(
    root: Path, frame_size: int, quality: int, log=None
) -> dict:
    """原地把 `root` 目录里的包转换为纯逐帧载体，返回统计信息。"""
    say = log or (lambda _msg: None)
    manifest_path = root / "pack.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    stats = {"id": manifest["id"], "actions": []}
    total_frames = 0
    total_frame_bytes = 0
    for action in manifest["actions"]:
        aid = action["id"]
        files = action.setdefault("files", {})
        webp_rel = files.get("webp")
        frames_dir_rel = files.get("frames") or f"assets/frames/{aid}"
        frames_dir = root / frames_dir_rel

        if webp_rel:
            src = root / webp_rel
            if not src.is_file():
                raise FileNotFoundError(f"动作「{aid}」缺少动画 WebP：{webp_rel}")
            if frames_dir.exists():
                shutil.rmtree(frames_dir)
            frames_dir.mkdir(parents=True)

            im = Image.open(src)
            n = getattr(im, "n_frames", 1)
            say(f"  逐帧载体 · {aid}: {n} 帧 -> {frame_size}px q{quality}")
            durations: list[int] = []
            frame_bytes = 0
            for i in range(n):
                im.seek(i)
                durations.append(int(im.info.get("duration", 33)))
                frame = im.convert("RGBA")
                if frame.width != frame_size or frame.height != frame_size:
                    frame = frame.resize((frame_size, frame_size), Image.LANCZOS)
                dest = frames_dir / f"{pad4(i)}.webp"
                # method=4 是默认快速档；method=6 逐帧耗时约 200 倍，对 320px
                # 带 alpha 的静止帧体积收益不到 2%，不适合在打包流程里使用。
                frame.save(dest, "WEBP", quality=quality, method=4)
                frame_bytes += dest.stat().st_size
            im.close()

            # 整段动画 WebP 已在逐帧图生成后完成使命，移出动作包以缩减体积。
            src.unlink()
            files.pop("webp", None)
            action["durationsMs"] = durations
            action["frameSize"] = frame_size
            say(f"  完成 · {aid}: {n} 帧, {sum(durations)}ms（已移除整段动画 WebP）")
        else:
            # 已是纯逐帧包（例如重复运行脚本）：复用现有帧，不做重新解码。
            durations = action.get("durationsMs") or []
            if not durations or not frames_dir.is_dir():
                raise FileNotFoundError(
                    f"动作「{aid}」既没有动画 WebP 源，也没有可复用的逐帧载体"
                )
            n = len(durations)
            frame_bytes = sum(
                p.stat().st_size for p in frames_dir.glob("*.webp") if p.is_file()
            )
            say(f"  复用逐帧载体 · {aid}: {n} 帧, {action.get('frameSize', frame_size)}px")

        files["frames"] = frames_dir_rel
        total_frames += n
        total_frame_bytes += frame_bytes
        stats["actions"].append({"id": aid, "frames": n})

    manifest_path.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    vram = total_frames * frame_size * frame_size * 4 / 1048576
    stats.update(
        frames=total_frames,
        frameBytes=total_frame_bytes,
        frameSize=frame_size,
        quality=quality,
        vramMB=round(vram),
    )
    return stats


def upgrade_pack(
    pack: Path, out: Path, frame_size: int, quality: int, log=None
) -> dict:
    """转换 zip 或目录形式的包，并把纯逐帧包写到 `out`（zip）。"""
    tmp = Path(tempfile.mkdtemp(prefix="repack_"))
    try:
        root = _extract(pack, tmp / "pack")
        stats = upgrade_root(root, frame_size, quality, log=log)
        _write_zip(root, out)
        return stats
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def summarize(stats: dict) -> str:
    return (
        f"{stats['id']}: {len(stats['actions'])} 动作 / {stats['frames']} 帧, "
        f"逐帧 {stats['frameSize']}px, 帧载体 {stats['frameBytes'] / 1048576:.1f}MB, "
        f"预估纹理显存 ~{stats['vramMB']}MB"
    )


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--pack", type=Path, default=None, help="单个包（zip 或目录）；缺省处理 packs/dist 全部包")
    ap.add_argument("--out", type=Path, default=None,
                    help="输出 zip 路径（默认写回同名 .pack.zip；目录且未给 --out 时原地升级）")
    ap.add_argument("--frame-size", type=int, default=320, help="帧边长（默认 320，覆盖 300px 最大显示档）")
    ap.add_argument("--quality", type=int, default=80, help="逐帧静止 WebP 质量（默认 80）")
    args = ap.parse_args()

    if not 32 <= args.frame_size <= 2048:
        sys.exit(f"帧边长需在 32-2048 之间：{args.frame_size}")
    if not 1 <= args.quality <= 100:
        sys.exit(f"逐帧质量需在 1-100 之间：{args.quality}")

    packs: list[Path]
    if args.pack:
        packs = [args.pack.resolve()]
        if not packs[0].exists():
            sys.exit(f"找不到动作包：{packs[0]}")
    else:
        packs = sorted(DIST.glob("*.pack.zip"))
        if not packs:
            sys.exit(f"packs/dist 下没有 .pack.zip：{DIST}")

    for pack in packs:
        # 目录 + 未指定输出：原地升级（用于已安装到 App Data 的动作包）。
        if pack.is_dir() and args.out is None:
            stats = upgrade_root(pack, args.frame_size, args.quality, log=print)
            print(f"{pack.name}（原地升级）: {summarize(stats)}")
            continue

        if args.out and len(packs) > 1:
            sys.exit("--out 只能和单个 --pack 一起使用")
        # 输入与输出同路径安全：先完整解包到临时目录，再写回 zip。
        out = args.out or (DIST / f"{pack.stem.split('.pack')[0]}.pack.zip")
        print(f"升级 {pack.name} -> {out}")
        stats = upgrade_pack(pack, out, args.frame_size, args.quality, log=print)
        print(f"{pack.name} -> {out.name}: {summarize(stats)}")


if __name__ == "__main__":
    main()

#!/usr/bin/env bash
# 带 alpha 的视频 -> 动画 WebP q30 (720x720, 原生帧率, 无限循环) —— 动作包的唯一最终载体
# 用法: mkwebp.sh <in.mov> <out.webp> [start_sec] [end_sec] [quality]
#
# 为什么要有这个脚本:
#   之前是把 30fps 源按 24fps 抽帧(240->192 帧)再编码, 每 5 帧丢 1 帧, 播放时明显顿挫。
#   这里严格保持源帧率(-d 由 ffprobe 推导), 一帧不丢, 因此不会引入抖动。
#   start_sec/end_sec 可选, 用来裁掉多余的首尾静止段(例如打招呼开头 3s 的静坐)。
#   默认 quality=30: 单文件、带透明、跨平台 <img> 原生播放, 在 WKWebView 上实测流畅,
#   是本项目动作包统一采用的最终载体(不再分发 mov/webm)。
set -euo pipefail

IN="${1:?usage: mkwebp.sh <in.mov> <out.webp> [start_sec] [end_sec] [quality]}"
OUT="${2:?output .webp}"
START="${3:-}"
END="${4:-}"
Q="${5:-30}"

FPS=$(ffprobe -v error -select_streams v:0 -show_entries stream=r_frame_rate -of csv=p=0 "$IN")
MS=$(python3 -c "import sys;n,d=map(int,'${FPS}'.split('/'));print(round(1000*d/n))")
echo "mkwebp: source fps=${FPS} -> frame duration ${MS}ms"

TRIM=""
if [ -n "$START" ] && [ -n "$END" ]; then
  DUR=$(python3 -c "print(round(float('${END}')-float('${START}'),3))")
  TRIM="-ss ${START} -t ${DUR}"
elif [ -n "$START" ]; then
  TRIM="-ss ${START}"
elif [ -n "$END" ]; then
  TRIM="-t ${END}"
fi

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# shellcheck disable=SC2086
ffmpeg -y -loglevel error $TRIM -i "$IN" -vf format=rgba "$TMP/%04d.png"
N=$(find "$TMP" -name '*.png' | wc -l | tr -d ' ')
echo "mkwebp: ${N} frames ($(python3 -c "print(round(${N}*${MS}/1000,2))")s)"

# -exact 保留透明区域 RGB, 避免 lossy 动画在轮廓处产生杂色。
# 该选项在较旧版本 img2webp（如 Debian 12 的 libwebp 1.2.4）中不存在，自动降级跳过。
EXACT=""
if img2webp -h 2>&1 | grep -- '-exact' >/dev/null; then
  EXACT="-exact"
else
  echo "mkwebp: img2webp has no -exact option, continuing without it"
fi
# shellcheck disable=SC2086
img2webp -loop 0 -lossy -q "$Q" -m 4 $EXACT -d "$MS" "$TMP"/*.png -o "$OUT"

echo "mkwebp: done -> $OUT ($(du -h "$OUT" | cut -f1))"
webpmux -info "$OUT" | sed -n '1,6p'

#!/usr/bin/env bash
# 绿幕抠像 -> 透明背景视频 (720x720) + 棋盘格预览
# 用法: keyout.sh <in.mp4> <out_base> [keycolor|auto] [similarity] [blend] [--frames]
#   keycolor: 生成视频中实际背景绿色; 默认 auto = 自动取样左上角背景
#   similarity 保持 ~0.08: 过大会把主体一起抠掉, 过小(如 0.05)会把绿幕噪声也当成半透明
#   像素 -> 整片背景出现极淡的 alpha 杂点, 既脏又让 WebP 体积翻数倍
#   blend 决定过渡带宽窄: 越大越"软"。细长半透明的胡须/绒毛如果 blend 太小(0.05), 会被
#   抠成发黑的硬边丝线(脏边); 调大后这些半透明像素保留为浅色半透明, 胡须才干净自然。
#   但 blend 过大会连带把"渐变绿幕"的像素也变成半透明 -> 主体边缘渗色成品红光圈, 甚至整只
#   主体被冲淡, 体积也会暴涨。所以没有一个能通吃的固定值。
#   => 默认按背景自动选择 blend (不显式传第 5 个参数时):
#        均匀绿幕 -> 0.20 (放心软抠, 胡须最干净)
#        渐变绿幕 -> 0.12 (避免主体渗色 / 体积爆炸)
#      判定方式: 先用 blend=0.20 抠少量帧, 统计半透明(alpha 40-200)像素占比; <=1.5% 视为均匀。
#   需要固定值时显式传第 5 个参数即可覆盖自动判定。
#   跨平台: 有 hevc_videotoolbox(macOS)时 $OUT.mov 用 HEVC alpha 并另存 PNG MOV 备份;
#           Linux/无该编码器时 $OUT.mov 直接用 PNG RGBA MOV(无损、带透明、全平台可解码)。
set -euo pipefail

IN="${1:?usage: keyout.sh <in.mp4> <out_base> [keycolor|auto] [similarity] [blend] [--frames]}"
OUT="${2:?output basename}"
KEY="${3:-auto}"
SIM="${4:-0.08}"
BLEND="${5:-}"
WANT_FRAMES="${6:-}"
SIZE=720

if [ "$KEY" = "auto" ]; then
  KEY="$(ffmpeg -v error -i "$IN" -frames:v 1 -vf "crop=60:60:0:0,scale=1:1" -f rawvideo -pix_fmt rgb24 - | \
    python3 -c 'import sys; b = sys.stdin.buffer.read(3); print("0x%02X%02X%02X" % (b[0], b[1], b[2]))')"
  echo "keyout: auto-detected background key color = $KEY"
fi

# 自动选择 blend: 用 0.20 试抠少量帧, 看产生多少"半透明"像素。
# 均匀绿幕几乎不产生半透明像素(背景要么全透要么全实), 可以放心用 0.20 软抠胡须;
# 渐变绿幕会产生大量半透明像素(背景本身色度渐变), 改用 0.12 防止主体渗色与体积爆炸。
if [ -z "$BLEND" ]; then
  read -r BGTAG SEMI <<<"$(ffmpeg -v error -i "$IN" -frames:v 10 \
    -vf "chromakey=${KEY}:${SIM}:0.20,scale=240:240,format=yuva420p,alphaextract,format=gray" \
    -f rawvideo -pix_fmt gray - | python3 -c '
import sys
b = sys.stdin.buffer.read()
t = len(b) or 1
semi = sum(1 for x in b if 40 < x <= 200) / t * 100
print("uniform" if semi <= 1.5 else "gradient", round(semi, 3))
')"
  if [ "$BGTAG" = "uniform" ]; then BLEND=0.20; else BLEND=0.12; fi
  echo "keyout: background=${BGTAG} (semi@blend0.20=${SEMI}%) -> blend=${BLEND}"
fi

mkdir -p "$(dirname "$OUT")"

# Optional watermark removal. The video backend stamps a fixed "AI生成" label in
# the bottom-right corner that `--watermark false` does not suppress. The framing
# rules guarantee that corner is empty green, so we simply fill it with the key
# colour (before chromakey) and let the keying make it transparent. Coordinates
# are expressed relative to the 720x720 output so they work at any source size.
# Enable with WM=1 for clips that actually carry the label.
WM_STEP=""
if [ "${WM:-0}" = "1" ]; then
  WM_STEP="drawbox=x=iw*582/720:y=ih*676/720:w=iw*138/720:h=ih*44/720:color=${KEY}:t=fill,"
  echo "keyout: watermark mask ON (582,676 -> 720,720 in output space)"
fi

V="${WM_STEP}chromakey=${KEY}:${SIM}:${BLEND},despill=type=green,scale=${SIZE}:${SIZE}"

# 1) 主产物 $OUT.mov
# macOS 且 ffmpeg 带 VideoToolbox 时编码 HEVC + alpha（体积小、WKWebView 原生）：
#   -tag:v hvc1 is REQUIRED: VideoToolbox/AVFoundation refuses to decode HEVC
#   tagged `hev1` (in-band parameter sets) with "decoder not found", which is
#   exactly what WKWebView/Safari hit. With `hvc1` the alpha track decodes and
#   renders transparent.
# Linux 服务器没有 hevc_videotoolbox，改用 PNG RGBA MOV 作为主产物（同样带 alpha，
# ffmpeg/Pillow 都能直接解码，后续 mkwebp.sh 无需区分）。
HAS_HEVC=0
if [ "$(uname -s)" = "Darwin" ] && \
   ffmpeg -hide_banner -encoders 2>/dev/null | grep 'hevc_videotoolbox' >/dev/null; then
  HAS_HEVC=1
fi
if [ "$HAS_HEVC" = "1" ]; then
  ffmpeg -y -loglevel error -i "$IN" -vf "${V},format=yuva420p" \
    -c:v hevc_videotoolbox -alpha_quality 0.7 -tag:v hvc1 -pix_fmt yuva420p -an "$OUT.mov"

  # 2) PNG(MOV, rgba) —— 无损备份, QuickTime/NLE 可用
  ffmpeg -y -loglevel error -i "$IN" -vf "${V},format=rgba" \
    -c:v png -an "$OUT.png.mov"
else
  echo "keyout: hevc_videotoolbox unavailable -> using PNG RGBA MOV for $OUT.mov"
  ffmpeg -y -loglevel error -i "$IN" -vf "${V},format=rgba" \
    -c:v png -an "$OUT.mov"
fi

# 3) PNG 序列 —— 通用兜底 (可选, 任何渲染器都能逐帧播放)
if [ "$WANT_FRAMES" = "--frames" ]; then
  mkdir -p "$OUT.frames"
  ffmpeg -y -loglevel error -i "$IN" -vf "${V},format=rgba" "$OUT.frames/%04d.png"
fi

# 4) 棋盘格预览 mp4 —— 直接叠加 alpha 源 (不再重新抠像)
ffmpeg -y -loglevel error -i "$OUT.mov" -f lavfi -i \
  "color=c=gray:s=${SIZE}x${SIZE}:r=30,format=rgb24,geq=r='if(mod(floor(X/45)+floor(Y/45),2),210,150)':g='if(mod(floor(X/45)+floor(Y/45),2),210,150)':b='if(mod(floor(X/45)+floor(Y/45),2),210,150)'" \
  -filter_complex "[1:v][0:v]overlay=shortest=1,format=yuv420p" \
  -c:v libx264 -crf 18 -pix_fmt yuv420p -an "$OUT.preview.mp4"

# 5) 自检 —— 主体必须保留不透明像素 (防止 similarity 过大把主体一起抠掉)
OP=$(ffmpeg -v error -i "$OUT.mov" -frames:v 1 -f rawvideo -pix_fmt rgba - 2>/dev/null | \
  python3 -c "import sys;a=sys.stdin.buffer.read()[3::4];print(round(sum(1 for x in a if x>200)/max(1,len(a))*100,2))")
echo "keyout: opaque(subject) = ${OP}% (expect ~10-40%)"
awk -v o="$OP" 'BEGIN{ if (o+0 < 2.0) { print "keyout: ERROR subject alpha is empty -> subject was keyed out. Lower similarity." > "/dev/stderr"; exit 1 } }'

if [ -f "$OUT.png.mov" ]; then
  echo "done: $OUT.mov / $OUT.png.mov / $OUT.preview.mp4"
else
  echo "done: $OUT.mov (PNG RGBA) / $OUT.preview.mp4"
fi

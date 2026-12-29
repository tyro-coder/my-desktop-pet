import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { env } from '../env';

/**
 * 生成结果媒体后处理：
 * - 首帧：sharp 完成绿幕背景统一、主体留白兜底与 720×720 透明 PNG 预览（不依赖 ffmpeg）；
 * - 视频：ffmpeg / ffprobe 去音频、统一为 960×960 绿幕 H.264（.pet 打包）与 720×720 透明 VP9 WebM（站内预览）。
 * 视频阶段依赖本机 ffmpeg / ffprobe；可通过 FFMPEG_PATH / FFPROBE_PATH 指定路径。
 */

function runBinary(bin: string, args: string[], timeoutMs = 180_000): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      reject(new Error(`${path.basename(bin)} 执行超时`));
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`无法启动 ${bin}：${error.message}`));
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) resolve(Buffer.concat(stdout));
      else {
        const message = Buffer.concat(stderr).toString('utf8').trim().slice(0, 600);
        reject(new Error(`${path.basename(bin)} 执行失败（exit ${code}）：${message}`));
      }
    });
  });
}

async function runFfmpeg(args: string[], timeoutMs = 180_000): Promise<void> {
  await runBinary(env.ffmpegPath, ['-y', '-hide_banner', '-loglevel', 'error', ...args], timeoutMs);
}

export async function probeDurationMs(filePath: string): Promise<number> {
  const output = await runBinary(env.ffprobePath, [
    '-v',
    'error',
    '-show_entries',
    'format=duration',
    '-of',
    'default=nw=1:nk=1',
    filePath,
  ]);
  const seconds = Number.parseFloat(output.toString('utf8').trim());
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new Error(`无法读取视频时长：${path.basename(filePath)}`);
  }
  return Math.round(seconds * 1000);
}

function toHexColor(r: number, g: number, b: number): string {
  const hex = (value: number) =>
    Math.max(0, Math.min(255, Math.round(value)))
      .toString(16)
      .padStart(2, '0')
      .toUpperCase();
  return `0x${hex(r)}${hex(g)}${hex(b)}`;
}

function colorDistance(
  data: Uint8Array,
  offset: number,
  r: number,
  g: number,
  b: number,
): number {
  return Math.abs(data[offset] - r) + Math.abs(data[offset + 1] - g) + Math.abs(data[offset + 2] - b);
}

/* 媒体后处理并发闸门：2 核 1G 等小规格服务器默认一次只处理一个素材，避免多个 ffmpeg 同时挤占 CPU / 内存 */
let activeMediaTasks = 0;
const mediaWaiters: (() => void)[] = [];

async function withMediaSlot<T>(task: () => Promise<T>): Promise<T> {
  if (activeMediaTasks >= env.mediaConcurrency) {
    await new Promise<void>((resolve) => mediaWaiters.push(resolve));
  } else {
    activeMediaTasks += 1;
  }
  try {
    return await task();
  } finally {
    const next = mediaWaiters.shift();
    if (next) next();
    else activeMediaTasks -= 1;
  }
}

/**
 * 将模型生成的绿幕图统一背景并保证主体四周至少 20% 绿幕留白。
 * 返回处理后的 1280（或原尺寸）绿幕 PNG 文件路径与透明预览所需的源文件。
 */
export async function processGeneratedFrame(
  rawImage: Buffer,
  sourcePath: string,
  previewPath: string,
): Promise<{ keyColor: string }> {
  return withMediaSlot(() => processGeneratedFrameInternal(rawImage, sourcePath, previewPath));
}

async function processGeneratedFrameInternal(
  rawImage: Buffer,
  sourcePath: string,
  previewPath: string,
): Promise<{ keyColor: string }> {
  const { data, info } = await sharp(rawImage, { failOn: 'error', limitInputPixels: 60_000_000 })
    .rotate()
    .flatten({ background: { r: 0, g: 255, b: 0 } })
    .removeAlpha()
    .toColourspace('srgb')
    .raw()
    .toBuffer({ resolveWithObject: true });
  const width = info.width;
  const height = info.height;
  const channels = info.channels;
  if (!width || !height || channels < 3) throw new Error('生成的首帧图片无法读取');

  // 非正方形输入统一垫成正方形绿幕画布（正常模型返回 1280×1280）
  let side = Math.max(width, height);
  let pixels: Uint8Array;
  if (width === side && height === side && channels === 3) {
    pixels = new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
  } else {
    side = Math.max(width, height);
    pixels = new Uint8Array(side * side * 3);
    for (let i = 0; i < side * side; i += 1) {
      pixels[i * 3] = 0;
      pixels[i * 3 + 1] = 255;
      pixels[i * 3 + 2] = 0;
    }
    const offsetX = Math.floor((side - width) / 2);
    const offsetY = Math.floor((side - height) / 2);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const src = (y * width + x) * channels;
        const dst = ((y + offsetY) * side + (x + offsetX)) * 3;
        pixels[dst] = data[src];
        pixels[dst + 1] = data[src + 1];
        pixels[dst + 2] = data[src + 2];
      }
    }
  }

  // 取四角颜色估计原始绿幕键色（中位数）
  const cornerOffsets = [
    0,
    (side - 1) * 3,
    (side - 1) * side * 3,
    (side * side - 1) * 3,
  ];
  const keyRgb = [0, 1, 2].map((channel) => {
    const values = cornerOffsets.map((offset) => pixels[offset + channel]).sort((a, b) => a - b);
    return Math.round((values[1] + values[2]) / 2);
  });
  const keyColor = toHexColor(keyRgb[0], keyRgb[1], keyRgb[2]);

  // 与画面边缘连通的近似绿幕区域统一压成纯绿 #00FF00
  const floodThreshold = 95;
  const visited = new Uint8Array(side * side);
  const queue = new Int32Array(side * side);
  let head = 0;
  let tail = 0;
  const enqueueIfBackground = (index: number) => {
    if (visited[index]) return;
    const offset = index * 3;
    if (colorDistance(pixels, offset, keyRgb[0], keyRgb[1], keyRgb[2]) <= floodThreshold) {
      visited[index] = 1;
      queue[tail] = index;
      tail += 1;
    }
  };
  for (let x = 0; x < side; x += 1) {
    enqueueIfBackground(x);
    enqueueIfBackground((side - 1) * side + x);
  }
  for (let y = 0; y < side; y += 1) {
    enqueueIfBackground(y * side);
    enqueueIfBackground(y * side + side - 1);
  }
  while (head < tail) {
    const index = queue[head];
    head += 1;
    const offset = index * 3;
    pixels[offset] = 0;
    pixels[offset + 1] = 255;
    pixels[offset + 2] = 0;
    const x = index % side;
    const y = (index - x) / side;
    if (x > 0) enqueueIfBackground(index - 1);
    if (x < side - 1) enqueueIfBackground(index + 1);
    if (y > 0) enqueueIfBackground(index - side);
    if (y < side - 1) enqueueIfBackground(index + side);
  }

  // 找到主体包围盒（远离纯绿）
  let minX = side;
  let minY = side;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < side; y += 1) {
    for (let x = 0; x < side; x += 1) {
      const offset = (y * side + x) * 3;
      const dist = Math.abs(pixels[offset] - 0) + Math.abs(pixels[offset + 1] - 255) + Math.abs(pixels[offset + 2] - 0);
      if (dist > 95) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  fs.mkdirSync(path.dirname(sourcePath), { recursive: true });
  if (maxX < minX || maxY < minY) {
    // 几乎没有检测到主体，仍保存统一绿幕结果
    const png = await sharp(Buffer.from(pixels), { raw: { width: side, height: side, channels: 3 } })
      .png()
      .toBuffer();
    await fs.promises.writeFile(sourcePath, png);
  } else {
    const bboxW = maxX - minX + 1;
    const bboxH = maxY - minY + 1;
    const target = Math.floor(side * 0.8);
    const scale = Math.min(1, target / bboxW, target / bboxH);
    if (scale < 0.999) {
      const newW = Math.max(1, Math.round(bboxW * scale));
      const newH = Math.max(1, Math.round(bboxH * scale));
      const roi = await sharp(Buffer.from(pixels), { raw: { width: side, height: side, channels: 3 } })
        .extract({ left: minX, top: minY, width: bboxW, height: bboxH })
        .resize(newW, newH, { fit: 'fill', kernel: 'lanczos3' })
        .raw()
        .toBuffer();
      const canvas = Buffer.alloc(side * side * 3);
      for (let i = 0; i < side * side; i += 1) {
        canvas[i * 3] = 0;
        canvas[i * 3 + 1] = 255;
        canvas[i * 3 + 2] = 0;
      }
      const left = Math.floor((side - newW) / 2);
      const top = Math.floor((side - newH) / 2);
      for (let y = 0; y < newH; y += 1) {
        roi.copy(canvas, ((top + y) * side + left) * 3, y * newW * 3, (y + 1) * newW * 3);
      }
      const png = await sharp(canvas, { raw: { width: side, height: side, channels: 3 } })
        .png()
        .toBuffer();
      await fs.promises.writeFile(sourcePath, png);
    } else {
      const png = await sharp(Buffer.from(pixels), { raw: { width: side, height: side, channels: 3 } })
        .png()
        .toBuffer();
      await fs.promises.writeFile(sourcePath, png);
    }
  }

  // 透明首帧（720×720 RGBA）用 sharp 直接按绿幕色抠像，不依赖 ffmpeg
  fs.mkdirSync(path.dirname(previewPath), { recursive: true });
  const PREVIEW_SIZE = 720;
  const small = await sharp(sourcePath)
    .resize(PREVIEW_SIZE, PREVIEW_SIZE, { fit: 'fill', kernel: 'lanczos3' })
    .removeAlpha()
    .raw()
    .toBuffer();
  const rgba = Buffer.alloc(PREVIEW_SIZE * PREVIEW_SIZE * 4);
  for (let i = 0; i < PREVIEW_SIZE * PREVIEW_SIZE; i += 1) {
    const si = i * 3;
    const di = i * 4;
    const r = small[si];
    const g = small[si + 1];
    const b = small[si + 2];
    // 绿色相对红蓝的占优程度：纯绿幕为 255，正常毛色通常 <= 0
    const dominance = g - (r > b ? r : b);
    let alpha = 255;
    if (dominance >= 100) {
      alpha = 0;
    } else if (dominance > 44) {
      alpha = Math.round(((100 - dominance) * 255) / 56);
    }
    let nextG = g;
    if (dominance > 8) {
      const cap = r > b ? r : b;
      if (nextG > cap) nextG = cap;
    }
    rgba[di] = r;
    rgba[di + 1] = nextG;
    rgba[di + 2] = b;
    rgba[di + 3] = alpha;
  }
  await sharp(rgba, { raw: { width: PREVIEW_SIZE, height: PREVIEW_SIZE, channels: 4 } })
    .png({ compressionLevel: 6 })
    .toFile(previewPath);
  return { keyColor };
}

/** 从视频首帧左上角自动检测绿幕键色。 */
export async function detectVideoKeyColor(videoPath: string): Promise<string> {
  const raw = await runBinary(env.ffmpegPath, [
    '-hide_banner',
    '-loglevel',
    'error',
    '-i',
    videoPath,
    '-frames:v',
    '1',
    '-vf',
    'crop=60:60:0:0,scale=1:1',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    '-',
  ]);
  if (raw.length < 3) throw new Error('无法检测生成视频的背景色');
  return toHexColor(raw[0], raw[1], raw[2]);
}

export interface ProcessedVideo {
  keyColor: string;
  durationMs: number;
}

/**
 * 后处理模型返回的绿幕原始视频：
 * 1) 生成 960×960 30fps 无音频绿幕 H.264，用于 .pet 动作包；
 * 2) 生成 720×720 无音频透明 VP9/alpha WebM，用于站内循环预览。
 */
export async function processGeneratedVideo(
  rawVideoPath: string,
  previewWebmPath: string,
  cutMp4Path: string,
): Promise<ProcessedVideo> {
  return withMediaSlot(() => processGeneratedVideoInternal(rawVideoPath, previewWebmPath, cutMp4Path));
}

async function processGeneratedVideoInternal(
  rawVideoPath: string,
  previewWebmPath: string,
  cutMp4Path: string,
): Promise<ProcessedVideo> {
  const keyColor = await detectVideoKeyColor(rawVideoPath);
  fs.mkdirSync(path.dirname(previewWebmPath), { recursive: true });
  fs.mkdirSync(path.dirname(cutMp4Path), { recursive: true });

  await runFfmpeg([
    '-i',
    rawVideoPath,
    '-an',
    '-vf',
    `scale=960:960:force_original_aspect_ratio=decrease,pad=960:960:(ow-iw)/2:(oh-ih)/2:color=${keyColor},fps=30`,
    '-c:v',
    'libx264',
    '-preset',
    'medium',
    '-crf',
    '18',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    cutMp4Path,
  ]);

  await runFfmpeg([
    '-i',
    rawVideoPath,
    '-an',
    '-vf',
    `chromakey=${keyColor}:0.08:0.12,despill=type=green,scale=720:720,format=yuva420p`,
    '-c:v',
    'libvpx-vp9',
    '-pix_fmt',
    'yuva420p',
    '-b:v',
    '0',
    '-crf',
    '32',
    '-auto-alt-ref',
    '0',
    '-row-mt',
    '1',
    '-deadline',
    'good',
    '-cpu-used',
    '4',
    '-an',
    previewWebmPath,
  ]);

  const durationMs = await probeDurationMs(cutMp4Path);
  return { keyColor, durationMs };
}

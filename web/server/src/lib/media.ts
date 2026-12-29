import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { env } from '../env';

/**
 * 生成结果媒体后处理：
 * - 首帧：sharp 完成绿幕背景统一、主体留白兜底与 720×720 透明 PNG 预览（不依赖 ffmpeg）；
 * - 视频：逐帧按“与画面边缘连通的绿幕背景”计算 alpha，保留前景里的绿色细节（眼睛、玩具等），
 *   再交给 ffmpeg 同时输出 960×960 纯绿背景 H.264（.pet 打包）与 720×720 透明 VP9 WebM（站内预览）。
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

/** 统一后的绿幕键色：生成视频与首帧最终都会归一化到纯绿 #00FF00 */
const GREEN_KEY_HEX = '0x00FF00';
const PREVIEW_SIZE = 720;
const NATIVE_SOURCE_SIZE = 1024;
/** 绿幕背景判定：与画面边缘连通 + 接近键色归一化色度，或明显更暗的绿色阴影 */
const BG_RATIO_MIN = 0.14;
const GREEN_KEY_CHROMA_TOLERANCE = 0.25;
const GREEN_KEY_DARK_SHADOW_FACTOR = 0.68;
/** 亮绿色接近键色的像素需要和相邻背景颜色平滑连接，避免把亮绿色的球 / 道具整块吞掉 */
const BG_BRIGHT_COLOR_STEP_MAX = 22;
/** 前景边缘去绿幕溢色 / 半透明恢复的作用宽度（按画面尺寸自适应，约 720p 下 6px） */
const EDGE_BAND_RATIO = 0.012;
const EDGE_ALPHA_MIN = 0.04;
const EDGE_GREEN_TINT_MIN = 0.06;

function greenDominanceRatio(r: number, g: number, b: number): number {
  const maxRB = r > b ? r : b;
  if (g <= maxRB) return 0;
  return (g - maxRB) / Math.max(g, 1);
}

interface MatteScratch {
  mask: Uint8Array;
  edgeDist: Uint8Array;
  queue: Int32Array;
  bleed: Uint8Array;
}

interface GreenKey {
  /** 绿幕键色 RGB 与归一化色度（r/g、b/g） */
  r: number;
  g: number;
  b: number;
  u: number;
  v: number;
}

function createMatteScratch(width: number, height: number): MatteScratch {
  const count = width * height;
  return {
    mask: new Uint8Array(count),
    edgeDist: new Uint8Array(count),
    queue: new Int32Array(count),
    bleed: new Uint8Array(count),
  };
}

function estimateGreenKey(pixels: Uint8Array, width: number, height: number): GreenKey {
  const samples: { r: number; g: number; b: number }[] = [];
  const step = Math.max(1, Math.floor(Math.min(width, height) / 64));
  const sample = (x: number, y: number) => {
    const o = (y * width + x) * 3;
    const r = pixels[o];
    const g = pixels[o + 1];
    const b = pixels[o + 2];
    if (g < 40 || greenDominanceRatio(r, g, b) < 0.3) return;
    samples.push({ r, g, b });
  };
  for (let x = 0; x < width; x += step) {
    sample(x, 0);
    sample(x, height - 1);
  }
  for (let y = 0; y < height; y += step) {
    sample(0, y);
    sample(width - 1, y);
  }
  if (samples.length === 0) return { r: 0, g: 240, b: 10, u: 0, v: 0.04 };

  // 取较亮的一半边框绿幕像素，避免把边缘阴影当成主键色
  const sortedByG = [...samples].sort((a, b) => a.g - b.g);
  const brightSamples = sortedByG.slice(Math.floor(sortedByG.length / 2));
  const pickMedian = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const r = pickMedian(brightSamples.map((item) => item.r));
  const g = Math.max(1, pickMedian(brightSamples.map((item) => item.g)));
  const b = pickMedian(brightSamples.map((item) => item.b));
  return { r, g, b, u: r / g, v: b / g };
}

/** 严格接近绿幕键色的纯绿色，作为封闭区域（尾巴与身体之间、四肢之间）的背景种子 */
function isStrictKeyGreen(r: number, g: number, b: number, key: GreenKey): boolean {
  const maxRB = r > b ? r : b;
  if (g <= maxRB) return false;
  const ratio = (g - maxRB) / Math.max(g, 1);
  if (ratio < 0.5) return false;
  const u = r / g;
  const v = b / g;
  return Math.max(Math.abs(u - key.u), Math.abs(v - key.v)) <= 0.12;
}

/** 0=非背景色；1=较暗的绿色阴影（直接判定背景）；2=接近键色的亮绿（需颜色平滑连接） */
function classifyGreenScreenPixel(r: number, g: number, b: number, key: GreenKey): 0 | 1 | 2 {
  const maxRB = r > b ? r : b;
  if (g <= maxRB) return 0;
  const ratio = (g - maxRB) / Math.max(g, 1);
  if (ratio < BG_RATIO_MIN) return 0;
  if (g <= key.g * GREEN_KEY_DARK_SHADOW_FACTOR) return 1;
  const u = r / g;
  const v = b / g;
  if (Math.max(Math.abs(u - key.u), Math.abs(v - key.v)) <= GREEN_KEY_CHROMA_TOLERANCE) return 2;
  return 0;
}

/**
 * 从画面四边向内做连通填充，找出绿幕背景：
 * - 与键色色度一致的纯绿 / 成比例变暗的绿幕阴影会被识别为背景；
 * - 较暗的灰绿阴影也会被一并清理；
 * - 前景里的彩色球、猫眼等即使偏绿，通常色度或亮度与键色差异，且被前景包围，不会被抠掉。
 */
function computeBackgroundMask(
  pixels: Uint8Array,
  width: number,
  height: number,
  scratch: MatteScratch,
  key: GreenKey,
): void {
  const { mask, queue } = scratch;
  mask.fill(0);
  let head = 0;
  let tail = 0;
  const count = width * height;

  const enqueueSeed = (index: number) => {
    if (mask[index]) return;
    const offset = index * 3;
    if (classifyGreenScreenPixel(pixels[offset], pixels[offset + 1], pixels[offset + 2], key) !== 0) {
      mask[index] = 1;
      queue[tail] = index;
      tail += 1;
    }
  };
  for (let x = 0; x < width; x += 1) {
    enqueueSeed(x);
    enqueueSeed((height - 1) * width + x);
  }
  for (let y = 0; y < height; y += 1) {
    enqueueSeed(y * width);
    enqueueSeed(y * width + width - 1);
  }

  // 封闭绿幕区域（例如宠物尾巴和身体之间、四肢之间被包围的纯绿/暗绿背景）不与画面四边连通，
  // 额外用严格键色像素作为种子，再由下面的连通扩散规则吞掉周围阴影，保留绿眼睛 / 绿球等色度不同的前景。
  for (let index = 0; index < count; index += 1) {
    if (mask[index]) continue;
    const offset = index * 3;
    if (isStrictKeyGreen(pixels[offset], pixels[offset + 1], pixels[offset + 2], key)) {
      mask[index] = 1;
      queue[tail] = index;
      tail += 1;
    }
  }

  while (head < tail) {
    const index = queue[head];
    head += 1;
    const x = index % width;
    const offset = index * 3;
    const cr = pixels[offset];
    const cg = pixels[offset + 1];
    const cb = pixels[offset + 2];

    const visit = (next: number) => {
      if (mask[next]) return;
      const nextOffset = next * 3;
      const nr = pixels[nextOffset];
      const ng = pixels[nextOffset + 1];
      const nb = pixels[nextOffset + 2];
      const kind = classifyGreenScreenPixel(nr, ng, nb, key);
      if (kind === 0) return;
      if (kind === 2 && Math.abs(nr - cr) + Math.abs(ng - cg) + Math.abs(nb - cb) > BG_BRIGHT_COLOR_STEP_MAX) {
        return;
      }
      mask[next] = 1;
      queue[tail] = next;
      tail += 1;
    };

    if (x > 0) visit(index - 1);
    if (x < width - 1) visit(index + 1);
    if (index >= width) visit(index - width);
    if (index < count - width) visit(index + width);
  }
}

/** 计算前景像素到背景蒙版的 BFS 距离，只保留最外 band 像素的距离，用于边缘去绿幕溢色 */
function computeEdgeDistance(
  width: number,
  height: number,
  band: number,
  scratch: MatteScratch,
): void {
  const { mask, edgeDist, queue } = scratch;
  const count = width * height;
  edgeDist.fill(255);
  let head = 0;
  let tail = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      if (mask[index]) {
        edgeDist[index] = 0;
        continue;
      }
      const touchesBackground =
        (x > 0 && mask[index - 1]) ||
        (x < width - 1 && mask[index + 1]) ||
        (y > 0 && mask[index - width]) ||
        (y < height - 1 && mask[index + width]);
      if (!touchesBackground) continue;
      edgeDist[index] = 1;
      queue[tail] = index;
      tail += 1;
    }
  }

  while (head < tail) {
    const index = queue[head];
    head += 1;
    const distance = edgeDist[index];
    if (distance >= band) continue;
    const x = index % width;
    const visit = (next: number) => {
      if (mask[next] || edgeDist[next] !== 255) return;
      edgeDist[next] = distance + 1;
      queue[tail] = next;
      tail += 1;
    };
    if (x > 0) visit(index - 1);
    if (x < width - 1) visit(index + 1);
    if (index >= width) visit(index - width);
    if (index < count - width) visit(index + width);
  }
}

/**
 * 根据连通背景蒙版把 RGB 帧转换为 RGBA：
 * - 背景 alpha=0；
 * - 前景内部保持原色（不做全图绿色溢色压制，避免绿眼睛、绿球变色或消失）；
 * - 仅前景最外一圈按绿色比例做软化与绿色上限压制，保持边缘干净。
 */
function renderMatteRgba(
  pixels: Uint8Array,
  width: number,
  height: number,
  rgba: Uint8Array,
  scratch: MatteScratch,
  existingKey?: GreenKey,
): void {
  const count = width * height;
  const { mask, bleed } = scratch;
  const key = existingKey ?? estimateGreenKey(pixels, width, height);
  computeBackgroundMask(pixels, width, height, scratch, key);

  for (let i = 0; i < count; i += 1) {
    const o = i * 3;
    const d = i * 4;
    if (mask[i]) {
      rgba[d] = 0;
      rgba[d + 1] = 0;
      rgba[d + 2] = 0;
      rgba[d + 3] = 0;
    } else {
      rgba[d] = pixels[o];
      rgba[d + 1] = pixels[o + 1];
      rgba[d + 2] = pixels[o + 2];
      rgba[d + 3] = 255;
    }
  }

  // 前景最外一圈 + 一定带宽的绿色光晕：反解掉绿幕混色，恢复前景颜色与 alpha；
  // 超过该带宽的前景（眼睛、球心等）完全不处理。
  const band = Math.max(3, Math.round(Math.min(width, height) * EDGE_BAND_RATIO));
  computeEdgeDistance(width, height, band + 1, scratch);
  const { edgeDist } = scratch;
  const keyR = key.r;
  const keyG = key.g;
  const keyB = key.b;
  for (let i = 0; i < count; i += 1) {
    if (mask[i]) continue;
    const dist = edgeDist[i];
    if (dist > band) continue;
    const o = i * 3;
    const d = i * 4;
    const r = pixels[o];
    const g = pixels[o + 1];
    const b = pixels[o + 2];
    const ratio = greenDominanceRatio(r, g, b);
    if (ratio <= EDGE_GREEN_TINT_MIN) continue;

    // 沿“距离背景更远”的方向向主体内部走，取一个核心前景像素的颜色作为前景参考色；
    // 这样能区分“绿幕混色形成的边缘光晕”和“绿球 / 绿眼睛等真实前景绿色色块”。
    let core = i;
    let coreDist = dist;
    for (let step = 0; step < band + 2; step += 1) {
      if (coreDist >= band + 1) break;
      const cx = core % width;
      let best = -1;
      let bestDist = coreDist;
      const consider = (next: number) => {
        const nd = edgeDist[next];
        if (mask[next]) return;
        const effective = nd === 255 ? band + 2 : nd;
        if (effective > bestDist) {
          bestDist = effective;
          best = next;
        }
      };
      if (cx > 0) consider(core - 1);
      if (cx < width - 1) consider(core + 1);
      if (core >= width) consider(core - width);
      if (core < count - width) consider(core + width);
      if (best < 0) break;
      core = best;
      coreDist = bestDist;
    }
    if (coreDist <= dist) continue; // 薄毛发等找不到更靠内的参考色，保守保留

    const co = core * 3;
    const frRef = pixels[co];
    const fgRef = pixels[co + 1];
    const fbRef = pixels[co + 2];
    const vx = frRef - keyR;
    const vy = fgRef - keyG;
    const vz = fbRef - keyB;
    const denom = vx * vx + vy * vy + vz * vz;
    if (denom <= 400) continue;

    const wx = r - keyR;
    const wy = g - keyG;
    const wz = b - keyB;
    const t = Math.max(0, Math.min(1, (wx * vx + wy * vy + wz * vz) / denom));
    const rx = wx - t * vx;
    const ry = wy - t * vy;
    const rz = wz - t * vz;
    const residual = Math.sqrt(rx * rx + ry * ry + rz * rz);

    // 只有颜色确实落在“绿幕键色 ↔ 内部前景色”连线上时，才按混色处理 alpha；
    // 如果颜色偏离这条线（例如彩色球上的实心绿色色块），保持完全不透明与原色。
    if (residual > 42 || t >= 0.97) continue;
    if (t < EDGE_ALPHA_MIN) {
      rgba[d + 3] = 0;
      continue;
    }
    const invAlpha = 1 / t;
    const bgWeight = 1 - t;
    let fr = (r - bgWeight * keyR) * invAlpha;
    let fg = (g - bgWeight * keyG) * invAlpha;
    let fb = (b - bgWeight * keyB) * invAlpha;
    fr = Math.max(0, Math.min(255, Math.round(fr)));
    fg = Math.max(0, Math.min(255, Math.round(fg)));
    fb = Math.max(0, Math.min(255, Math.round(fb)));
    const maxRB = fr > fb ? fr : fb;
    if (fg > maxRB) fg = maxRB;
    rgba[d] = fr;
    rgba[d + 1] = fg;
    rgba[d + 2] = fb;
    rgba[d + 3] = Math.round(t * 255);
  }

  // 全前景绿色溢色压制：只处理偏亮、偏灰的绿色光影（浅绿毛发光斑），
  // 猫眼、彩色球等较暗或高饱和的绿色主体基本保持原色。
  for (let i = 0; i < count; i += 1) {
    const d = i * 4;
    if (rgba[d + 3] === 0) continue;
    const r = rgba[d];
    const g = rgba[d + 1];
    const b = rgba[d + 2];
    const maxRB = r > b ? r : b;
    if (g <= maxRB) continue;
    const minRB = r < b ? r : b;
    const sat = (g - minRB) / Math.max(g, 1);
    const satFactor = sat <= 0.45 ? 1 : sat >= 0.62 ? 0 : (0.62 - sat) / 0.17;
    if (satFactor <= 0) continue;
    const brightnessRatio = g / Math.max(keyG, 1);
    const brightFactor = Math.max(0, Math.min(1, (brightnessRatio - 0.45) / 0.3));
    const strength = satFactor * brightFactor;
    if (strength <= 0.01) continue;
    const targetG = (r + b) / 2;
    const nextG = g - (g - targetG) * strength;
    rgba[d + 1] = Math.round(Math.max(0, Math.min(255, nextG)));
  }

  // 透明像素向边缘外扩一圈取前景色，避免缩放与视频压缩时出现黑边 / 绿边
  bleed.fill(0);
  for (let pass = 0; pass < 2; pass += 1) {
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const index = y * width + x;
        const d = index * 4;
        if (rgba[d + 3] !== 0) continue;
        if (pass > 0 && bleed[index]) continue;
        let source = -1;
        if (x > 0 && (rgba[(index - 1) * 4 + 3] > 0 || bleed[index - 1])) source = index - 1;
        else if (x < width - 1 && (rgba[(index + 1) * 4 + 3] > 0 || bleed[index + 1])) source = index + 1;
        else if (y > 0 && (rgba[(index - width) * 4 + 3] > 0 || bleed[index - width])) source = index - width;
        else if (y < height - 1 && (rgba[(index + width) * 4 + 3] > 0 || bleed[index + width])) source = index + width;
        if (source < 0) continue;
        const s = source * 4;
        rgba[d] = rgba[s];
        rgba[d + 1] = rgba[s + 1];
        rgba[d + 2] = rgba[s + 2];
        // alpha 保持 0，只扩展边缘颜色
        bleed[index] = 1;
      }
    }
  }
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
  // 千问图像 2.1 系列编辑模型会直接输出带透明通道的 PNG；检测到真实透明背景时直接使用，
  // 不再做绿幕抠像，避免边缘绿色光晕 / 绿色溢色。
  const decoded = await sharp(rawImage, { failOn: 'error', limitInputPixels: 60_000_000 })
    .rotate()
    .toColourspace('srgb')
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const width = decoded.info.width;
  const height = decoded.info.height;
  const channels = decoded.info.channels;
  if (width > 0 && height > 0 && channels === 4) {
    const count = width * height;
    let transparentCount = 0;
    const pixels = decoded.data;
    for (let i = 3; i < pixels.length; i += 4) {
      if (pixels[i] < 24) transparentCount += 1;
    }
    if (transparentCount >= Math.max(64, Math.round(count * 0.01))) {
      await processNativeTransparentFrame(pixels, width, height, sourcePath, previewPath);
      return { keyColor: GREEN_KEY_HEX };
    }
  }
  return processGreenScreenFrameInternal(rawImage, sourcePath, previewPath);
}

/**
 * 原生透明首帧后处理：
 * - 输出 720×720 透明 PNG 预览（保留模型生成的透明通道与边缘颜色）；
 * - 同时把透明主体居中放入至少 20% 透明留白，并合成到纯绿 #00FF00 背景作为视频模型输入源图
 *   （视频模型只接受无透明通道的 RGB 图片，后续仍按绿幕处理，供 .pet 桌面端兼容）。
 */
async function processNativeTransparentFrame(
  pixels: Uint8Array,
  width: number,
  height: number,
  sourcePath: string,
  previewPath: string,
): Promise<void> {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (pixels[(y * width + x) * 4 + 3] <= 8) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < minX || maxY < minY) {
    throw new Error('生成的首帧透明 PNG 中没有检测到主体');
  }

  const cropX = Math.max(0, minX - 2);
  const cropY = Math.max(0, minY - 2);
  const cropW = Math.min(width - cropX, maxX - minX + 5);
  const cropH = Math.min(height - cropY, maxY - minY + 5);
  const side = NATIVE_SOURCE_SIZE;
  const target = Math.floor(side * 0.8);
  const scale = Math.min(target / cropW, target / cropH);
  const newW = Math.max(1, Math.round(cropW * scale));
  const newH = Math.max(1, Math.round(cropH * scale));

  const roi = await sharp(Buffer.from(pixels), {
    raw: { width, height, channels: 4 },
  })
    .extract({ left: cropX, top: cropY, width: cropW, height: cropH })
    .resize(newW, newH, { fit: 'fill', kernel: 'lanczos3' })
    .raw()
    .toBuffer();

  const canvas = Buffer.alloc(side * side * 4);
  const left = Math.floor((side - newW) / 2);
  const top = Math.floor((side - newH) / 2);
  for (let y = 0; y < newH; y += 1) {
    roi.copy(canvas, ((top + y) * side + left) * 4, y * newW * 4, (y + 1) * newW * 4);
  }

  // 透明区域向外扩两圈边缘前景色，避免缩放时边缘采到透明黑底 / 产生黑边
  const filled = new Uint8Array(side * side);
  filled.fill(0);
  for (let pass = 0; pass < 2; pass += 1) {
    for (let y = 0; y < side; y += 1) {
      for (let x = 0; x < side; x += 1) {
        const index = y * side + x;
        const d = index * 4;
        if (canvas[d + 3] !== 0) continue;
        let source = -1;
        if (x > 0 && (canvas[(index - 1) * 4 + 3] > 0 || filled[index - 1])) source = index - 1;
        else if (x < side - 1 && (canvas[(index + 1) * 4 + 3] > 0 || filled[index + 1])) source = index + 1;
        else if (y > 0 && (canvas[(index - side) * 4 + 3] > 0 || filled[index - side])) source = index - side;
        else if (y < side - 1 && (canvas[(index + side) * 4 + 3] > 0 || filled[index + side])) source = index + side;
        if (source < 0) continue;
        const s = source * 4;
        canvas[d] = canvas[s];
        canvas[d + 1] = canvas[s + 1];
        canvas[d + 2] = canvas[s + 2];
        filled[index] = 1;
      }
    }
  }

  fs.mkdirSync(path.dirname(previewPath), { recursive: true });
  fs.mkdirSync(path.dirname(sourcePath), { recursive: true });

  // 站内透明 PNG 预览（720×720，透明背景保留模型原始 alpha）
  const preview = await sharp(canvas, { raw: { width: side, height: side, channels: 4 } })
    .resize(PREVIEW_SIZE, PREVIEW_SIZE, { fit: 'fill', kernel: 'lanczos3' })
    .png({ compressionLevel: 6 })
    .toBuffer();
  await fs.promises.writeFile(previewPath, preview);

  // 视频模型输入源图：透明主体合成到纯绿 #00FF00 背景（RGB 无透明通道）
  const sourceRgb = Buffer.alloc(side * side * 3);
  for (let i = 0; i < side * side; i += 1) {
    const o = i * 4;
    const d = i * 3;
    const alpha = canvas[o + 3] / 255;
    const inv = 1 - alpha;
    sourceRgb[d] = Math.round(canvas[o] * alpha);
    sourceRgb[d + 1] = Math.round(canvas[o + 1] * alpha + 255 * inv);
    sourceRgb[d + 2] = Math.round(canvas[o + 2] * alpha);
  }
  const sourcePng = await sharp(sourceRgb, { raw: { width: side, height: side, channels: 3 } })
    .png()
    .toBuffer();
  await fs.promises.writeFile(sourcePath, sourcePng);
}

async function processGreenScreenFrameInternal(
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

  // 与画面边缘连通的绿幕区域统一压成纯绿 #00FF00；前景内部像素保持原样
  {
    const scratch = createMatteScratch(side, side);
    const key = estimateGreenKey(pixels, side, side);
    computeBackgroundMask(pixels, side, side, scratch, key);
    for (let i = 0; i < side * side; i += 1) {
      if (!scratch.mask[i]) continue;
      const o = i * 3;
      pixels[o] = 0;
      pixels[o + 1] = 255;
      pixels[o + 2] = 0;
    }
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

  // 透明首帧（720×720 RGBA）：只抠掉与边缘连通的绿幕，保留眼睛、玩具等前景内部颜色
  fs.mkdirSync(path.dirname(previewPath), { recursive: true });
  const small = await sharp(sourcePath)
    .resize(PREVIEW_SIZE, PREVIEW_SIZE, { fit: 'fill', kernel: 'lanczos3' })
    .removeAlpha()
    .raw()
    .toBuffer();
  const rgba = new Uint8Array(PREVIEW_SIZE * PREVIEW_SIZE * 4);
  const previewScratch = createMatteScratch(PREVIEW_SIZE, PREVIEW_SIZE);
  renderMatteRgba(small, PREVIEW_SIZE, PREVIEW_SIZE, rgba, previewScratch);
  await sharp(Buffer.from(rgba), { raw: { width: PREVIEW_SIZE, height: PREVIEW_SIZE, channels: 4 } })
    .png({ compressionLevel: 6 })
    .toFile(previewPath);
  return { keyColor: GREEN_KEY_HEX };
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
  fs.mkdirSync(path.dirname(previewWebmPath), { recursive: true });
  fs.mkdirSync(path.dirname(cutMp4Path), { recursive: true });
  await runVideoMatte(rawVideoPath, previewWebmPath, cutMp4Path);
  const durationMs = await probeDurationMs(cutMp4Path);
  return { keyColor: GREEN_KEY_HEX, durationMs };
}

const VIDEO_SIZE = 960;
const VIDEO_FPS = 30;

/** 逐帧连通填充抠像：Node 内完成 alpha/边缘处理，再经由一根 ffmpeg 管道同时输出 H.264 与透明 WebM */
function runVideoMatte(
  rawVideoPath: string,
  previewWebmPath: string,
  cutMp4Path: string,
  timeoutMs = 300_000,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const size = VIDEO_SIZE;
    const frameBytes = size * size * 3;
    const rgbaBytes = size * size * 4;
    const decodeFilter = `scale=${size}:${size}:force_original_aspect_ratio=decrease,pad=${size}:${size}:(ow-iw)/2:(oh-ih)/2:color=${GREEN_KEY_HEX},fps=${VIDEO_FPS},format=rgb24`;
    const decode = spawn(
      env.ffmpegPath,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        rawVideoPath,
        '-an',
        '-vf',
        decodeFilter,
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgb24',
        '-',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );

    const filterGraph = [
      `[0:v]split=2[cutfg][prev]`,
      `color=c=${GREEN_KEY_HEX}:s=${size}x${size}:r=${VIDEO_FPS}[bg]`,
      `[bg][cutfg]overlay=shortest=1:format=auto,format=yuv420p[cut]`,
      `[prev]scale=720:720:flags=lanczos,format=yuva420p[web]`,
    ].join(';');
    const encode = spawn(
      env.ffmpegPath,
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgba',
        '-s',
        `${size}x${size}`,
        '-r',
        String(VIDEO_FPS),
        '-i',
        '-',
        '-filter_complex',
        filterGraph,
        '-map',
        '[cut]',
        '-an',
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
        '-map',
        '[web]',
        '-an',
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
        previewWebmPath,
      ],
      { stdio: ['pipe', 'ignore', 'pipe'] },
    );

    let decodeError = '';
    let encodeError = '';
    decode.stderr.on('data', (chunk: Buffer) => {
      decodeError = `${decodeError}${chunk.toString('utf8')}`.slice(-4000);
    });
    encode.stderr.on('data', (chunk: Buffer) => {
      encodeError = `${encodeError}${chunk.toString('utf8')}`.slice(-4000);
    });
    let stdinError: Error | null = null;
    encode.stdin.on('error', (error) => {
      stdinError = error;
    });

    let settled = false;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        decode.kill('SIGKILL');
      } catch {
        // ignore
      }
      try {
        encode.kill('SIGKILL');
      } catch {
        // ignore
      }
    }, timeoutMs);

    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };

    const decodeClosed = new Promise<number>((resolveExit) => {
      decode.on('error', (error) => {
        decodeError = `${decodeError}${error.message}`.slice(-4000);
        resolveExit(-1);
      });
      decode.on('close', (code, signal) => resolveExit(code ?? (signal ? -1 : 0)));
    });
    const encodeClosed = new Promise<number>((resolveExit) => {
      encode.on('error', (error) => {
        encodeError = `${encodeError}${error.message}`.slice(-4000);
        resolveExit(-1);
      });
      encode.on('close', (code, signal) => resolveExit(code ?? (signal ? -1 : 0)));
    });

    const fail = (error: Error) => {
      try {
        decode.kill('SIGKILL');
      } catch {
        // ignore
      }
      try {
        encode.kill('SIGKILL');
      } catch {
        // ignore
      }
      try {
        encode.stdin.destroy();
      } catch {
        // ignore
      }
      void Promise.allSettled([decodeClosed, encodeClosed]).then(() => finish(error));
    };

    const frameInput = Buffer.allocUnsafe(frameBytes);
    const rgbaBuffer = Buffer.allocUnsafe(rgbaBytes);
    const rgbaView = new Uint8Array(rgbaBuffer.buffer, rgbaBuffer.byteOffset, rgbaBuffer.byteLength);
    const scratch = createMatteScratch(size, size);
    let videoKey: GreenKey | null = null;
    let frameOffset = 0;
    let frameCount = 0;

    const pump = async () => {
      for await (const chunk of decode.stdout as AsyncIterable<Buffer>) {
        let position = 0;
        while (position < chunk.length) {
          const take = Math.min(frameBytes - frameOffset, chunk.length - position);
          chunk.copy(frameInput, frameOffset, position, position + take);
          frameOffset += take;
          position += take;
          if (frameOffset < frameBytes) continue;

          if (!videoKey) videoKey = estimateGreenKey(frameInput, size, size);
          renderMatteRgba(frameInput, size, size, rgbaView, scratch, videoKey);
          frameCount += 1;
          if (stdinError) throw stdinError;
          await new Promise<void>((resolveWrite, rejectWrite) => {
            if (!encode.stdin.writable) {
              rejectWrite(new Error('视频编码进程已退出'));
              return;
            }
            encode.stdin.write(rgbaBuffer, (error) => {
              if (error) rejectWrite(error);
              else resolveWrite();
            });
          });
          frameOffset = 0;
        }
      }
      if (stdinError) throw stdinError;
      encode.stdin.end();
    };

    void (async () => {
      try {
        await pump();
        const [decodeCode, encodeCode] = await Promise.all([decodeClosed, encodeClosed]);
        if (timedOut) {
          finish(new Error('视频抠像处理超时'));
          return;
        }
        if (decodeCode !== 0) {
          finish(new Error(`ffmpeg 视频解码失败（exit ${decodeCode}）：${decodeError.trim().slice(0, 600)}`));
          return;
        }
        if (encodeCode !== 0) {
          finish(new Error(`ffmpeg 视频编码失败（exit ${encodeCode}）：${encodeError.trim().slice(0, 600)}`));
          return;
        }
        if (frameCount === 0) {
          finish(new Error('未能从原始视频中解码出画面帧'));
          return;
        }
        finish();
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)));
      }
    })();
  });
}

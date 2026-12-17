/**
 * 小宠 - transparent clip playback.
 *
 * New action packs carry a clip as a directory of per-frame still WebPs plus
 * per-frame durations — decoded once into `ImageBitmap`s, uploaded to GPU
 * textures, then the CPU copies are closed. Switching actions only swaps the
 * two textures handed to the cross-fade shader, so a switch costs no decode
 * and does not stutter.
 *
 * This is the smooth renderer from `tools/webp-test/switch.html`. Legacy packs
 * that predate it (no `framesDir`, only a whole-clip animated WebP) still play
 * through the `<img>` path, so both carriers coexist for old installs.
 *
 * Every clip comes from an imported action pack, which lives in the app data
 * dir outside `frontendDist`; its bytes are read over IPC.
 */

import { invoke } from "@tauri-apps/api/core";

/** Cross-fade duration; must stay in sync with `.stage .layer` in styles.css. */
export const FADE_MS = 420;

/** Where a clip's bytes come from; mirrors `packs::Source` in Rust. */
export interface ClipSource {
  /** Always `"pack"` (read over IPC from the app data dir). */
  kind: "pack";
  /** Legacy whole-clip animated WebP path; omitted by frame-only packs. */
  file?: string;
  packId: string;
  /** Directory of per-frame still WebPs, e.g. `"assets/frames/idle_day_nest"`. */
  framesDir?: string;
  /** Per-frame durations in ms, parallel to the frames in `framesDir`. */
  durationsMs?: number[];
  /** Frame edge length in px (frames are square). */
  frameSize?: number;
}

/** Stable cache key for a source; also identifies a clip in logs. */
function sourceKey(source: ClipSource): string {
  return `pack:${source.packId}:${source.framesDir ?? source.file ?? ""}`;
}

/** Read one file's raw bytes out of an installed pack. */
function readAsset(packId: string, file: string): Promise<ArrayBuffer> {
  return invoke<ArrayBuffer>("read_action_asset", { packId, file });
}

function pad4(i: number): string {
  return String(i).padStart(4, "0");
}

function hasFrames(source: ClipSource): boolean {
  return Boolean(source.framesDir && source.durationsMs?.length && source.frameSize);
}

// ------------------------------------------------------- whole-clip WebP ---

/** Resolved object URL per source key, so a clip is only read once. */
const blobs = new Map<string, Promise<string>>();

function clipSrc(source: ClipSource): Promise<string> {
  const key = sourceKey(source);
  const file = source.file;
  if (!file) return Promise.reject(new Error(`clip has no whole-clip WebP: ${key}`));
  let pending = blobs.get(key);
  if (!pending) {
    pending = readAsset(source.packId, file)
      .then((buf) => new Blob([buf], { type: "image/webp" }))
      .then((blob) => URL.createObjectURL(blob))
      .catch((err: unknown) => {
        blobs.delete(key); // let a later switch retry
        console.error(`clip fetch failed: ${key}`, err);
        return file; // last resort: let the element try the raw path
      });
    blobs.set(key, pending);
  }
  return pending;
}

/** Drop cached clips that came from `packId` (used when a pack is re-imported). */
export function forgetPack(packId: string): void {
  const prefix = `pack:${packId}:`;
  for (const key of [...blobs.keys()]) {
    if (!key.startsWith(prefix)) continue;
    void blobs.get(key)?.then((url) => {
      if (url.startsWith("blob:")) URL.revokeObjectURL(url);
    });
    blobs.delete(key);
  }
  // Free the GPU textures of any decoded frame sets from this pack.
  for (const key of [...frames.keys()]) {
    if (key.startsWith(prefix)) deleteFrameTextures(key);
  }
}

/** Warm the blob cache for a clip so the first switch is instant. */
export function prefetchSource(source: ClipSource): Promise<void> {
  // Frame-carrier clips are decoded on first show; only the legacy `<img>` path
  // has a blob to warm.
  if (hasFrames(source) || !source.file) return Promise.resolve();
  return clipSrc(source).then(() => undefined);
}

// --------------------------------------------------- WebGL frame renderer ---

/** One decoded clip: GPU textures plus the timing needed to step through them. */
interface FrameSet {
  /** Cache key (identifies the pack this clip belongs to). */
  key: string;
  textures: WebGLTexture[];
  /** Cumulative end time of each frame (ms), so a playhead maps to an index. */
  cum: number[];
  /** Loop length in ms. */
  total: number;
  /** Frame edge length in px. */
  size: number;
  /** Current frame index (playhead). */
  index: number;
  /** Wall-clock start of this render pass, set on first draw. */
  clock: number | null;
}

// The app shows a single pet, so the GL context and shader live as module-level
// singletons, shared by the frame cache and the one renderer instance.
let gl: WebGLRenderingContext | null = null;
let program: WebGLProgram | null = null;
let uT: WebGLUniformLocation | null = null;

/** Decoded frame sets per source key, so a clip is only decoded/uploaded once.
 *  Map order doubles as an LRU list: oldest first, most recently used last. */
const frames = new Map<string, Promise<FrameSet>>();

/** Approximate VRAM budget for cached frame textures (e.g. three actions at
 *  480px are ~570 MiB; the cap keeps two recent actions and evicts the rest). */
const MAX_FRAME_CACHE_BYTES = 420 * 1024 * 1024;

/** Bytes per cached frame set, recorded once its textures are uploaded. */
const frameBytes = new Map<string, number>();

function touchFrame(key: string): void {
  const pending = frames.get(key);
  if (!pending) return;
  frames.delete(key);
  frames.set(key, pending);
}

function deleteFrameTextures(key: string): void {
  const pending = frames.get(key);
  frames.delete(key);
  frameBytes.delete(key);
  if (!pending) return;
  const ctx = gl;
  void pending
    .then((set) => {
      if (ctx) for (const tex of set.textures) ctx.deleteTexture(tex);
    })
    .catch(() => {});
}

function evictFrames(renderer: PetRenderer | null, keepKey?: string): void {
  const pinned = new Set<string>();
  if (keepKey) pinned.add(keepKey);
  if (renderer) for (const key of renderer.protectedKeys()) pinned.add(key);
  let total = 0;
  for (const bytes of frameBytes.values()) total += bytes;
  for (const key of [...frames.keys()]) {
    if (total <= MAX_FRAME_CACHE_BYTES) break;
    if (pinned.has(key)) continue;
    const bytes = frameBytes.get(key);
    if (!bytes) continue; // still decoding: evict once resolved if needed later
    deleteFrameTextures(key);
    total -= bytes;
  }
}

function ensureGl(canvas: HTMLCanvasElement): WebGLRenderingContext | null {
  if (gl) return gl;
  const ctx = canvas.getContext("webgl", { alpha: true, premultipliedAlpha: true });
  if (!ctx) {
    console.error("WebGL unavailable; falling back to <img> playback");
    return null;
  }

  // A full-screen quad in clip space; uv is flipped on Y so the texture's
  // top-left lands where it should (textures are uploaded top-down).
  const vs = ctx.createShader(ctx.VERTEX_SHADER)!;
  ctx.shaderSource(
    vs,
    `attribute vec2 p; varying vec2 uv;
     void main(){ uv = vec2((p.x+1.0)/2.0, 1.0-(p.y+1.0)/2.0); gl_Position = vec4(p,0.0,1.0); }`,
  );
  ctx.compileShader(vs);

  // Two samplers blended by `t`: t=0 shows the outgoing clip, t=1 the new one.
  // Output is premultiplied so the transparent window composites cleanly.
  const fs = ctx.createShader(ctx.FRAGMENT_SHADER)!;
  ctx.shaderSource(
    fs,
    `precision mediump float; varying vec2 uv;
     uniform sampler2D texA; uniform sampler2D texB; uniform float t;
     void main(){
       vec4 a = texture2D(texA, uv);
       vec4 b = texture2D(texB, uv);
       gl_FragColor = mix(vec4(a.rgb * a.a, a.a), vec4(b.rgb * b.a, b.a), t);
     }`,
  );
  ctx.compileShader(fs);

  const prog = ctx.createProgram()!;
  ctx.attachShader(prog, vs);
  ctx.attachShader(prog, fs);
  ctx.linkProgram(prog);
  ctx.useProgram(prog);

  const buf = ctx.createBuffer();
  ctx.bindBuffer(ctx.ARRAY_BUFFER, buf);
  ctx.bufferData(
    ctx.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
    ctx.STATIC_DRAW,
  );
  const loc = ctx.getAttribLocation(prog, "p");
  ctx.enableVertexAttribArray(loc);
  ctx.vertexAttribPointer(loc, 2, ctx.FLOAT, false, 0, 0);
  ctx.uniform1i(ctx.getUniformLocation(prog, "texA"), 0);
  ctx.uniform1i(ctx.getUniformLocation(prog, "texB"), 1);
  uT = ctx.getUniformLocation(prog, "t");

  // Frames carry straight (non-premultiplied) alpha; the shader premultiplies.
  ctx.pixelStorei(ctx.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);

  gl = ctx;
  program = prog;
  return gl;
}

/** Decode every frame of a clip and upload it, freeing the CPU copies after. */
async function decodeFrames(canvas: HTMLCanvasElement, source: ClipSource): Promise<FrameSet> {
  const ctx = ensureGl(canvas);
  if (!ctx) throw new Error("WebGL unavailable");

  const dir = source.framesDir!;
  const durations = source.durationsMs!;
  const size = source.frameSize!;
  const count = durations.length;

  const bitmaps = new Array<ImageBitmap>(count);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < count) {
      const i = next++;
      const buf = await readAsset(source.packId, `${dir}/${pad4(i)}.webp`);
      const blob = new Blob([buf], { type: "image/webp" });
      try {
        bitmaps[i] = await createImageBitmap(blob, {
          premultiplyAlpha: "none",
          colorSpaceConversion: "none",
        });
      } catch {
        // Some WebKit builds reject the options bag; fall back to the defaults.
        bitmaps[i] = await createImageBitmap(blob);
      }
    }
  };
  await Promise.all(Array.from({ length: 12 }, worker));

  const textures = bitmaps.map((bmp) => {
    const tex = ctx.createTexture()!;
    ctx.bindTexture(ctx.TEXTURE_2D, tex);
    ctx.texParameteri(ctx.TEXTURE_2D, ctx.TEXTURE_WRAP_S, ctx.CLAMP_TO_EDGE);
    ctx.texParameteri(ctx.TEXTURE_2D, ctx.TEXTURE_WRAP_T, ctx.CLAMP_TO_EDGE);
    ctx.texParameteri(ctx.TEXTURE_2D, ctx.TEXTURE_MIN_FILTER, ctx.LINEAR);
    ctx.texParameteri(ctx.TEXTURE_2D, ctx.TEXTURE_MAG_FILTER, ctx.LINEAR);
    ctx.texImage2D(ctx.TEXTURE_2D, 0, ctx.RGBA, ctx.RGBA, ctx.UNSIGNED_BYTE, bmp);
    bmp.close(); // upload is the only copy we keep — VRAM, not RAM
    return tex;
  });

  const cum: number[] = [];
  let total = 0;
  for (const d of durations) {
    total += d;
    cum.push(total);
  }
  return { key: sourceKey(source), textures, cum, total, size, index: 0, clock: null };
}

function ensureFrames(canvas: HTMLCanvasElement, source: ClipSource): Promise<FrameSet> {
  const key = sourceKey(source);
  let pending = frames.get(key);
  if (pending) {
    touchFrame(key);
    return pending;
  }
  const entry: { promise?: Promise<FrameSet> } = {};
  const created = decodeFrames(canvas, source)
    .then((set) => {
      if (frames.get(key) !== entry.promise) {
        // Evicted/forgotten while still decoding: release the uploaded textures.
        for (const tex of set.textures) gl?.deleteTexture(tex);
      } else {
        frameBytes.set(key, set.textures.length * set.size * set.size * 4);
      }
      return set;
    })
    .catch((err: unknown) => {
      if (frames.get(key) === entry.promise) frames.delete(key); // retry later
      throw err;
    });
  entry.promise = created;
  pending = created;
  frames.set(key, pending);
  return pending;
}

/** Advance a playhead to `now` and return the frame index it lands on. */
function stepFrames(set: FrameSet, now: number): number {
  if (set.clock === null) set.clock = now;
  const t = (now - set.clock) % set.total;
  let i = set.index;
  while (i > 0 && set.cum[i - 1] > t) i--;
  while (i < set.cum.length - 1 && set.cum[i] <= t) i++;
  set.index = i;
  return i;
}

/**
 * The pet's renderer: one WebGL canvas plus two stacked `<img>` layers, all
 * cross-faded. `show()` picks the carrier per source — the canvas for clips with
 * a frame carrier, an `<img>` otherwise — and fades between whatever was on
 * screen. Frame-carrier switches blend inside the shader (no decode, no jank).
 */
export class PetRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly layers: [HTMLImageElement, HTMLImageElement];
  /** The `<img>` currently shown (the `<img>` path alternates between the two). */
  private imgFront: HTMLImageElement;
  /** Bumped on every `show()` so stale async work can bail out. */
  private token = 0;
  private current: FrameSet | null = null;
  /** Outgoing clip during a shader cross-fade. */
  private prev: FrameSet | null = null;
  private fadeStart = 0;
  /** True while the canvas is the visible carrier. */
  private glActive = false;
  /** Keep drawing the canvas until then, so a cross-carrier fade-out is smooth. */
  private glHoldUntil = 0;
  /** Cache key of the legacy `<img>` clip currently shown, if any. */
  private imgKey: string | undefined;

  constructor(root: HTMLElement) {
    const canvas = document.createElement("canvas");
    canvas.className = "layer gl";
    const a = document.createElement("img");
    a.className = "layer";
    a.draggable = false;
    const b = document.createElement("img");
    b.className = "layer";
    b.draggable = false;
    root.append(canvas, a, b);

    this.canvas = canvas;
    this.layers = [a, b];
    this.imgFront = a;
    requestAnimationFrame(this.loop);
  }

  /** Show `source`, cross-fading from whatever is on screen. */
  async show(source: ClipSource): Promise<void> {
    const token = ++this.token;

    if (!hasFrames(source)) {
      await this.showImage(source, token);
      return;
    }

    let next: FrameSet;
    try {
      next = await ensureFrames(this.canvas, source);
    } catch (err) {
      console.error(`frame decode failed: ${sourceKey(source)}`, err);
      if (source.file) await this.showImage(source, token); // legacy fallback
      return;
    }
    if (token !== this.token) return;

    if (this.canvas.width !== next.size || this.canvas.height !== next.size) {
      this.canvas.width = next.size;
      this.canvas.height = next.size;
      gl?.viewport(0, 0, next.size, next.size);
    }

    // Fade from the previous clip only when it too was framed; a cross-carrier
    // switch instead relies on the CSS fade between the canvas and the images.
    this.prev = this.glActive ? this.current : null;
    next.index = 0;
    next.clock = null;
    this.current = next;
    this.fadeStart = performance.now();
    this.glActive = true;
    this.imgKey = undefined;
    this.canvas.classList.add("on");
    for (const layer of this.layers) layer.classList.remove("on");
    evictFrames(this, next.key);
  }

  /** Frame-set cache keys currently needed by the renderer (cross-fade). */
  protectedKeys(): string[] {
    const keys: string[] = [];
    if (this.current) keys.push(this.current.key);
    if (this.prev) keys.push(this.prev.key);
    return keys;
  }

  /** Drop references to a pack that is being removed, before its GPU
   *  textures are deleted: drawing freed textures would turn the window
   *  background black instead of transparent. */
  forgetPack(packId: string): void {
    const prefix = `pack:${packId}:`;
    if (this.current?.key.startsWith(prefix)) this.current = null;
    if (this.prev?.key.startsWith(prefix)) this.prev = null;
    if (this.imgKey?.startsWith(prefix)) {
      this.imgKey = undefined;
      for (const layer of this.layers) {
        layer.classList.remove("on");
        layer.removeAttribute("src");
      }
      this.imgFront = this.layers[0];
    }
    if (!this.current) {
      this.glActive = false;
      this.glHoldUntil = 0;
      this.canvas.classList.remove("on");
    }
  }

  /** Clear everything and return to a fully transparent stage (no actions). */
  clear(): void {
    this.token++;
    this.current = null;
    this.prev = null;
    this.glActive = false;
    this.glHoldUntil = 0;
    this.imgKey = undefined;
    this.canvas.classList.remove("on");
    for (const layer of this.layers) {
      layer.classList.remove("on");
      layer.removeAttribute("src");
    }
    this.imgFront = this.layers[0];
  }

  /** Show a legacy whole-clip animated WebP through the two `<img>` layers. */
  private async showImage(source: ClipSource, token: number): Promise<void> {
    if (!source.file) return;
    const src = await clipSrc(source);
    if (token !== this.token) return;

    const outgoing = this.imgFront;
    const target = this.layers[0] === outgoing ? this.layers[1] : this.layers[0];
    const ready = new Promise<void>((resolve) => {
      const done = (): void => resolve();
      target.addEventListener("load", done, { once: true });
      target.addEventListener(
        "error",
        () => {
          console.error(`clip decode failed: ${sourceKey(source)}`);
          resolve();
        },
        { once: true },
      );
      window.setTimeout(done, 700); // never stall a switch on a slow first frame
    });
    target.src = src;
    await ready;
    if (token !== this.token) return;

    // First frame ready: fade the new image in over the old one.
    target.classList.add("on");
    outgoing.classList.remove("on");
    this.imgFront = target;
    this.imgKey = sourceKey(source);

    // Leaving the canvas carrier: keep drawing it through its fade-out so it
    // does not blink, then let the loop idle.
    this.glActive = false;
    this.glHoldUntil = performance.now() + FADE_MS + 60;
    this.canvas.classList.remove("on");

    window.setTimeout(() => {
      if (this.imgFront !== outgoing) outgoing.removeAttribute("src");
    }, FADE_MS + 60);
  }

  /** Draw while there is framed content and the canvas is (still) visible. */
  private readonly loop = (): void => {
    requestAnimationFrame(this.loop);
    if (!this.current) return;
    const now = performance.now();
    if (!this.glActive && now >= this.glHoldUntil) {
      // Canvas fade-out finished: release the old frame set reference so the
      // LRU cache can evict it.
      this.current = null;
      this.prev = null;
      evictFrames(this);
      return;
    }
    this.draw(now);
  };

  private draw(now: number): void {
    const ctx = gl;
    if (!ctx || !program || !uT || !this.current) return;

    // Cross-fade progress: 0 shows `prev`, 1 shows `current`; past the window
    // the outgoing clip is dropped.
    let t = 1;
    let droppedPrev = false;
    if (this.prev && now - this.fadeStart < FADE_MS) {
      t = (now - this.fadeStart) / FADE_MS;
    } else if (this.prev) {
      this.prev = null;
      droppedPrev = true;
    }

    const curTex = this.current.textures[stepFrames(this.current, now)];
    const prevTex = this.prev ? this.prev.textures[stepFrames(this.prev, now)] : curTex;

    ctx.clearColor(0, 0, 0, 0);
    ctx.clear(ctx.COLOR_BUFFER_BIT);
    ctx.activeTexture(ctx.TEXTURE0);
    ctx.bindTexture(ctx.TEXTURE_2D, prevTex);
    ctx.activeTexture(ctx.TEXTURE1);
    ctx.bindTexture(ctx.TEXTURE_2D, curTex);
    ctx.uniform1f(uT, t);
    ctx.drawArrays(ctx.TRIANGLES, 0, 6);
    if (droppedPrev) evictFrames(this);
  }
}

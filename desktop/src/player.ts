/**
 * 小宠 - transparent clip playback.
 *
 * Every clip is an animated WebP carrying a real alpha channel. WebP is the
 * single cross-platform carrier — one file plays transparently in every webview
 * engine (WKWebView / WebView2 / WebKitGTK) — so playback is delegated to a
 * plain <img>, which the webview animates and loops on its own. Decoding the
 * frames by hand and painting them on a canvas was what made the pet stutter.
 *
 * Every clip comes from an imported action pack, which lives in the app data
 * dir outside `frontendDist`; its bytes are read over IPC.
 *
 * The in-app scheme does not implement HTTP Range requests, so the clip is read
 * once into a Blob and played from a `blob:` URL.
 */

import { invoke } from "@tauri-apps/api/core";

/** Where a clip's bytes come from; mirrors `packs::Source` in Rust. */
export interface ClipSource {
  /** Always `"pack"` (read over IPC from the app data dir). */
  kind: "pack";
  /** Path relative to the pack dir. */
  file: string;
  packId: string;
}

/** Stable cache key for a source; also identifies a clip in logs. */
function sourceKey(source: ClipSource): string {
  return `pack:${source.packId}:${source.file}`;
}

/** Resolved object URL per source key, so a clip is only read once. */
const blobs = new Map<string, Promise<string>>();

function readBlob(source: ClipSource): Promise<Blob> {
  return invoke<ArrayBuffer>("read_action_asset", {
    packId: source.packId,
    file: source.file,
  }).then((buf) => new Blob([buf], { type: "image/webp" }));
}

function clipSrc(source: ClipSource): Promise<string> {
  const key = sourceKey(source);
  let pending = blobs.get(key);
  if (!pending) {
    pending = readBlob(source)
      .then((blob) => URL.createObjectURL(blob))
      .catch((err: unknown) => {
        blobs.delete(key); // let a later switch retry
        console.error(`clip fetch failed: ${key}`, err);
        return source.file; // last resort: let the element try the raw path
      });
    blobs.set(key, pending);
  }
  return pending;
}

/** Drop cached clips that came from `packId` (used when a pack is re-imported). */
export function forgetPack(packId: string): void {
  const prefix = `pack:${packId}:`;
  for (const key of [...blobs.keys()]) {
    if (key.startsWith(prefix)) blobs.delete(key);
  }
}

/** Warm the blob cache for a clip so the first switch is instant. */
export function prefetchSource(source: ClipSource): Promise<void> {
  return clipSrc(source).then(() => undefined);
}

/**
 * One stacked playback layer. The active layer fades in while the previous one
 * fades out (see `.stage` in styles.css).
 */
export class Stage {
  private readonly root: HTMLElement;
  private readonly image: HTMLImageElement;
  /** Bumped on every load/unload so stale async work can bail out. */
  private token = 0;

  constructor(root: HTMLElement) {
    // Animated WebP is a plain <img>, which the webview animates and loops on
    // its own (the file declares an infinite loop count).
    const image = document.createElement("img");
    image.className = "clip";
    image.draggable = false;

    root.append(image);
    this.root = root;
    this.image = image;
  }

  setVisible(on: boolean): void {
    this.root.classList.toggle("on", on);
  }

  /** Load `source` and start playing; resolves once the first frame is decodable. */
  async load(source: ClipSource): Promise<void> {
    this.token += 1;
    const token = this.token;

    const src = await clipSrc(source);
    if (token !== this.token) return;

    const image = this.image;
    const ready = new Promise<void>((resolve) => {
      const done = (): void => resolve();
      image.addEventListener("load", done, { once: true });
      image.addEventListener(
        "error",
        () => {
          console.error(`clip decode failed: ${sourceKey(source)}`);
          resolve();
        },
        { once: true },
      );
      window.setTimeout(done, 700); // never stall a switch on a slow first frame
    });
    image.src = src;
    await ready;
  }

  unload(): void {
    this.token += 1;
    this.image.removeAttribute("src");
  }
}

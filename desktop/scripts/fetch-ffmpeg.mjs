#!/usr/bin/env node
/**
 * Fetch the static ffmpeg sidecar used by client-side transcoding.
 *
 * Usage:
 *   node scripts/fetch-ffmpeg.mjs --target universal-apple-darwin
 *   node scripts/fetch-ffmpeg.mjs --target x86_64-pc-windows-msvc
 *   node scripts/fetch-ffmpeg.mjs --target aarch64-apple-darwin
 *   node scripts/fetch-ffmpeg.mjs --target x86_64-apple-darwin
 *   node scripts/fetch-ffmpeg.mjs            # current host target
 *
 * Output (relative to desktop/src-tauri):
 *   binaries/ffmpeg-<target-triple>[.exe]
 *
 * Source: https://github.com/eugeneware/ffmpeg-static/releases (override with
 * FFMPEG_STATIC_RELEASE / FFMPEG_STATIC_BASE). For a production release replace
 * this with your own trimmed LGPL build and keep the same output naming.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, chmodSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

const HERE = dirname(fileURLToPath(import.meta.url));
const TAURI_DIR = resolve(HERE, "..", "src-tauri");
const BIN_DIR = join(TAURI_DIR, "binaries");
const RELEASE = process.env.FFMPEG_STATIC_RELEASE || "b6.1.1";
const BASE = (process.env.FFMPEG_STATIC_BASE
  || `https://github.com/eugeneware/ffmpeg-static/releases/download/${RELEASE}`).replace(/\/$/, "");

function argValue(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function hostTarget() {
  const arch = process.arch === "arm64" ? "aarch64" : process.arch === "x64" ? "x86_64" : process.arch;
  if (process.platform === "darwin") return `${arch}-apple-darwin`;
  if (process.platform === "win32") return `${arch}-pc-windows-msvc`;
  if (process.platform === "linux") return `${arch}-unknown-linux-gnu`;
  throw new Error(`Unsupported host platform: ${process.platform}/${process.arch}`);
}

const target = argValue("--target") || hostTarget();
const force = process.argv.includes("--force");

const ARCHIVE = {
  "aarch64-apple-darwin": "ffmpeg-darwin-arm64",
  "x86_64-apple-darwin": "ffmpeg-darwin-x64",
  "x86_64-pc-windows-msvc": "ffmpeg-win32-x64",
};

async function downloadGz(asset, dest) {
  const url = `${BASE}/${asset}.gz`;
  console.log(`fetching ${url}`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const gz = Buffer.from(await res.arrayBuffer());
  const bin = gunzipSync(gz);
  writeFileSync(dest, bin);
  chmodSync(dest, 0o755);
}

async function main() {
  mkdirSync(BIN_DIR, { recursive: true });

  if (target === "universal-apple-darwin") {
    // Tauri universal mac builds compile both architectures separately and each
    // build script requires that arch's sidecar; also provide a universal copy.
    const armOut = join(BIN_DIR, "ffmpeg-aarch64-apple-darwin");
    const x64Out = join(BIN_DIR, "ffmpeg-x86_64-apple-darwin");
    const uniOut = join(BIN_DIR, "ffmpeg-universal-apple-darwin");
    if (existsSync(armOut) && existsSync(x64Out) && existsSync(uniOut) && !force) {
      console.log(`already exists: ${armOut}, ${x64Out}, ${uniOut}`);
      return;
    }
    await downloadGz("ffmpeg-darwin-arm64", armOut);
    await downloadGz("ffmpeg-darwin-x64", x64Out);
    execFileSync("lipo", ["-create", "-output", uniOut, armOut, x64Out], { stdio: "inherit" });
    chmodSync(uniOut, 0o755);
    console.log(`wrote ${armOut} (${statSync(armOut).size} bytes)`);
    console.log(`wrote ${x64Out} (${statSync(x64Out).size} bytes)`);
    console.log(`wrote ${uniOut} (${statSync(uniOut).size} bytes)`);
    return;
  }

  const asset = ARCHIVE[target];
  if (!asset) throw new Error(`No ffmpeg asset mapping for target: ${target}`);
  const isWin = target.includes("windows");
  const out = join(BIN_DIR, `ffmpeg-${target}${isWin ? ".exe" : ""}`);
  if (existsSync(out) && !force) {
    console.log(`already exists: ${out} (${statSync(out).size} bytes)`);
    return;
  }
  await downloadGz(asset, out);
  console.log(`wrote ${out} (${statSync(out).size} bytes)`);
}

main().catch((err) => {
  console.error(`fetch-ffmpeg failed: ${err.message}`);
  process.exit(1);
});

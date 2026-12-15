//! Action packages.
//!
//! Everything the app can play comes from a *pack*: a folder containing a
//! `pack.json` manifest plus an `assets/` folder with the clips it references.
//!
//! Packs are imported at runtime (zip or folder) into the app data dir and can
//! be removed again — no recompile needed. The app ships with no built-in
//! actions; the user imports whatever packs they want.
//!
//! The format is specified in `docs/action-pack-design.md`.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

/// Caps that keep a hostile pack from filling the disk (design §8).
/// Raised to accommodate per-frame assets: a typical action has ~200 frames,
/// three actions per pack ≈ 600 frame files + a handful of whole-clip WebPs.
const MAX_ENTRIES: usize = 2000;
const MAX_TOTAL_BYTES: u64 = 200 * 1024 * 1024;
const MAX_FILE_BYTES: u64 = 16 * 1024 * 1024;

/// One clip's carrier: an animated WebP (`image/webp`, q30).
///
/// WebP is the single cross-platform carrier — one file plays transparently in
/// every webview engine (WKWebView / WebView2 / WebKitGTK), so there is no
/// per-platform carrier picking any more.
///
/// For the WebGL renderer a pack may also carry per-frame still WebPs together
/// with their frame durations; the `frames` path is the directory
/// `assets/frames/<actionId>/` holding `0000.webp … NNNN.webp`.
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Files {
    pub webp: String,
    /// Directory (relative to pack root) that holds the per-frame still WebPs.
    /// Present only in schema-2+ packs upgraded by `scripts/repack_frames.py`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frames: Option<String>,
}

/// One action inside a pack.
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Action {
    pub id: String,
    pub name: String,
    pub files: Files,
    pub trigger: String,
    #[serde(rename = "loop", default)]
    pub looping: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weight: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<Vec<String>>,
    /// Per-frame durations in ms, parallel to the `files.frames` directory.
    #[serde(
        rename = "durationsMs",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub durations_ms: Option<Vec<u32>>,
    /// Frame edge length in px (frames are square still WebPs).
    #[serde(rename = "frameSize", default, skip_serializing_if = "Option::is_none")]
    pub frame_size: Option<u32>,
}

/// A pack manifest (`pack.json`).
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Manifest {
    pub schema: u32,
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub species: Option<String>,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub version: Option<String>,
    pub actions: Vec<Action>,
}

/// A single playable entry handed to the front-end.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub key: String,
    pub pack_id: String,
    pub pack_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub species: Option<String>,
    pub action_id: String,
    pub name: String,
    pub trigger: String,
    pub looping: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub weight: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub at: Option<Vec<String>>,
    pub source: Source,
}

/// Where a clip's bytes come from.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    /// Always `"pack"` (read over IPC from the app data dir).
    pub kind: String,
    /// Path relative to the pack dir (the whole-clip animated WebP).
    pub file: String,
    pub pack_id: String,
    /// Directory (relative to pack root) holding per-frame still WebPs,
    /// e.g. `"assets/frames/idle_day_nest"`.  `None` for schema-1 packs.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub frames_dir: Option<String>,
    /// Frame durations in ms, one per frame file.  `None` for schema-1 packs.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub durations_ms: Option<Vec<u32>>,
    /// Frame edge length in px.  `None` for schema-1 packs.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub frame_size: Option<u32>,
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 32
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

/// Reject anything that would make the pack unsafe or unplayable.
fn validate(m: &Manifest) -> Result<(), String> {
    if m.schema != 1 {
        return Err(format!("不支持的 schema {}（需要 1）", m.schema));
    }
    if !valid_id(&m.id) {
        return Err(format!("非法的动作包 id「{}」", m.id));
    }
    if m.actions.is_empty() {
        return Err("动作包没有任何动作".into());
    }
    let mut seen = std::collections::HashSet::new();
    for a in &m.actions {
        if !seen.insert(a.id.as_str()) {
            return Err(format!("动作 id「{}」重复", a.id));
        }
        let file = &a.files.webp;
        if !file.starts_with("assets/") || file.contains("..") || file.contains('\\') {
            return Err(format!("动作「{}」的载体必须位于 assets/ 下", a.id));
        }
        // Per-frame carrier: dir under assets/, plus the timing metadata that
        // goes with it.  The frame files themselves are existence-checked at
        // import time (the manifest only names the directory).
        if let Some(dir) = &a.files.frames {
            if !dir.starts_with("assets/") || dir.contains("..") || dir.contains('\\') {
                return Err(format!("动作「{}」的帧目录必须位于 assets/ 下", a.id));
            }
            let durations = a.durations_ms.as_ref().map_or(0, Vec::len);
            if durations == 0 {
                return Err(format!("动作「{}」声明了 frames 但缺少 durationsMs", a.id));
            }
            let size = a.frame_size.unwrap_or(0);
            if size == 0 || size > 4096 {
                return Err(format!("动作「{}」的 frameSize 非法（需 1-4096）", a.id));
            }
        }
        if a.trigger == "timed" && a.at.as_ref().map_or(true, |v| v.is_empty()) {
            return Err(format!("动作「{}」的 trigger=timed 需要 at", a.id));
        }
    }
    Ok(())
}

fn read_manifest(path: &Path) -> Result<Manifest, String> {
    let text = fs::read_to_string(path).map_err(|e| e.to_string())?;
    let m: Manifest = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    validate(&m)?;
    Ok(m)
}

/// Root folder where imported packs live (`<app data>/packs`).
pub fn packs_dir(app: &AppHandle) -> PathBuf {
    let dir = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("packs");
    let _ = fs::create_dir_all(&dir);
    dir
}

/// Installed packs, sorted by id.
pub fn installed(app: &AppHandle) -> Vec<Manifest> {
    let mut out = Vec::new();
    let Ok(entries) = fs::read_dir(packs_dir(app)) else {
        return out;
    };
    for e in entries.flatten() {
        if let Ok(m) = read_manifest(&e.path().join("pack.json")) {
            out.push(m);
        }
    }
    out.sort_by(|a, b| a.id.cmp(&b.id));
    out
}

fn entries_of(m: &Manifest) -> Vec<Entry> {
    m.actions
        .iter()
        .map(|a| Entry {
            key: format!("{}.{}", m.id, a.id),
            pack_id: m.id.clone(),
            pack_name: m.name.clone(),
            species: m.species.clone(),
            action_id: a.id.clone(),
            name: a.name.clone(),
            trigger: a.trigger.clone(),
            looping: a.looping,
            weight: a.weight,
            at: a.at.clone(),
            source: Source {
                kind: "pack".into(),
                file: a.files.webp.clone(),
                pack_id: m.id.clone(),
                frames_dir: a.files.frames.clone(),
                durations_ms: a.durations_ms.clone(),
                frame_size: a.frame_size,
            },
        })
        .collect()
}

/// The full playable registry: every imported pack.
pub fn registry(app: &AppHandle) -> Vec<Entry> {
    let mut out = Vec::new();
    for m in installed(app) {
        out.extend(entries_of(&m));
    }
    out
}

/// Read one clip's raw bytes out of an installed pack.
pub fn read_asset(app: &AppHandle, pack_id: &str, file: &str) -> Result<Vec<u8>, String> {
    if !valid_id(pack_id) {
        return Err("非法的动作包 id".into());
    }
    // Allow paths under assets/ (whole-clip WebPs) and assets/frames/ (per-frame
    // still WebPs added by the frame-carrier upgrade).
    if !file.starts_with("assets/") || file.contains("..") || file.contains('\\') {
        return Err("非法的资源路径".into());
    }
    let path = packs_dir(app).join(pack_id).join(file);
    fs::read(&path).map_err(|e| format!("读取失败 {}: {e}", path.display()))
}

/// Recursively copy a pack folder, refusing symlinks and enforcing the caps.
fn copy_dir(src: &Path, dest: &Path) -> Result<(), String> {
    fn rec(src: &Path, dest: &Path, total: &mut u64) -> Result<(), String> {
        fs::create_dir_all(dest).map_err(|e| e.to_string())?;
        for e in fs::read_dir(src).map_err(|e| e.to_string())?.flatten() {
            let ft = e.file_type().map_err(|e| e.to_string())?;
            if ft.is_symlink() {
                continue; // never follow links out of the pack
            }
            let to = dest.join(e.file_name());
            if ft.is_dir() {
                rec(&e.path(), &to, total)?;
            } else {
                *total += e.metadata().map_err(|er| er.to_string())?.len();
                if *total > MAX_TOTAL_BYTES {
                    return Err("动作包过大".into());
                }
                fs::copy(e.path(), &to).map_err(|er| er.to_string())?;
            }
        }
        Ok(())
    }
    let mut total = 0;
    rec(src, dest, &mut total)
}

/// Extract a zip, rejecting zip-slip entries and enforcing the caps.
fn extract_zip(src: &Path, dest: &Path) -> Result<(), String> {
    let f = fs::File::open(src).map_err(|e| e.to_string())?;
    let mut zip = zip::ZipArchive::new(f).map_err(|e| e.to_string())?;
    if zip.len() > MAX_ENTRIES {
        return Err("压缩包条目过多".into());
    }
    let mut total: u64 = 0;
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i).map_err(|e| e.to_string())?;
        let Some(rel) = entry.enclosed_name() else {
            return Err("压缩包含非法路径（zip-slip）".into());
        };
        if entry.size() > MAX_FILE_BYTES {
            return Err(format!("压缩包内文件过大：{}", rel.display()));
        }
        total += entry.size();
        if total > MAX_TOTAL_BYTES {
            return Err("动作包过大".into());
        }
        let out = dest.join(rel);
        if entry.is_dir() {
            fs::create_dir_all(&out).map_err(|e| e.to_string())?;
            continue;
        }
        if let Some(parent) = out.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let mut w = fs::File::create(&out).map_err(|e| e.to_string())?;
        io::copy(&mut entry, &mut w).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Find the folder that actually holds `pack.json` (root, or one wrapper dir).
fn locate_pack_root(dir: &Path) -> Result<PathBuf, String> {
    if dir.join("pack.json").is_file() {
        return Ok(dir.to_path_buf());
    }
    let subs: Vec<PathBuf> = fs::read_dir(dir)
        .map_err(|e| e.to_string())?
        .flatten()
        .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
        .map(|e| e.path())
        .collect();
    if subs.len() == 1 && subs[0].join("pack.json").is_file() {
        return Ok(subs[0].clone());
    }
    Err("压缩包根目录找不到 pack.json".into())
}

/// Import a pack from a zip file or an unpacked folder. Returns its manifest.
pub fn import(app: &AppHandle, src: &Path) -> Result<Manifest, String> {
    let tmp = packs_dir(app).join(".import_tmp");
    let _ = fs::remove_dir_all(&tmp);

    if src.is_dir() {
        copy_dir(src, &tmp)?;
    } else {
        extract_zip(src, &tmp)?;
    }

    let root = match locate_pack_root(&tmp) {
        Ok(r) => r,
        Err(e) => {
            let _ = fs::remove_dir_all(&tmp);
            return Err(e);
        }
    };

    let manifest = match read_manifest(&root.join("pack.json")) {
        Ok(m) => m,
        Err(e) => {
            let _ = fs::remove_dir_all(&tmp);
            return Err(e);
        }
    };

    for a in &manifest.actions {
        let f = &a.files.webp;
        if !root.join(f).is_file() {
            let _ = fs::remove_dir_all(&tmp);
            return Err(format!("动作「{}」缺少文件 {f}", a.id));
        }
        // Frame carrier: the directory must exist and hold exactly one still
        // WebP per declared duration, named `0000.webp …` zero-padded to 4.
        if let Some(dir) = &a.files.frames {
            let want = a.durations_ms.as_ref().map_or(0, Vec::len);
            let frame_dir = root.join(dir);
            let mut names: Vec<String> = Vec::new();
            if let Ok(rd) = fs::read_dir(&frame_dir) {
                names.extend(rd.flatten().filter_map(|e| e.file_name().into_string().ok()));
            }
            names.retain(|n| n.ends_with(".webp"));
            if names.len() != want || want == 0 {
                let _ = fs::remove_dir_all(&tmp);
                return Err(format!(
                    "动作「{}」的帧目录 {} 内有 {} 个 webp，与 durationsMs 的 {} 条不一致",
                    a.id,
                    dir,
                    names.len(),
                    want
                ));
            }
            let first = format!("{:04}.webp", 0);
            let last = format!("{:04}.webp", want - 1);
            if !frame_dir.join(&first).is_file() || !frame_dir.join(&last).is_file() {
                let _ = fs::remove_dir_all(&tmp);
                return Err(format!("动作「{}」的帧文件命名需为 0000.webp 起始的 4 位序号", a.id));
            }
        }
    }

    let dest = packs_dir(app).join(&manifest.id);
    let _ = fs::remove_dir_all(&dest);
    fs::rename(&root, &dest).map_err(|e| e.to_string())?;
    let _ = fs::remove_dir_all(&tmp);
    Ok(manifest)
}

/// Remove an installed pack.
pub fn remove(app: &AppHandle, id: &str) -> Result<(), String> {
    if !valid_id(id) {
        return Err("非法的动作包 id".into());
    }
    let dir = packs_dir(app).join(id);
    if !dir.is_dir() {
        return Err(format!("动作包「{id}」未安装"));
    }
    fs::remove_dir_all(&dir).map_err(|e| e.to_string())
}

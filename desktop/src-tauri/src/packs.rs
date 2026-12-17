//! `.pet` action packages (schema 3).
//!
//! One `.pet` file contains exactly one action:
//!
//! ```text
//! <action_id>.pet (zip)
//! ├── action.json   # metadata, default trigger, render profile, video/codec info
//! └── video.mp4     # green-screen H.264 clip, transcoded locally on import
//! ```
//!
//! Only `.pet` files are accepted for import. Old action-pack formats are no
//! longer imported (the project has not shipped yet).

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

const MAX_ENTRIES: usize = 200;
const MAX_TOTAL_BYTES: u64 = 200 * 1024 * 1024;
const MAX_FILE_BYTES: u64 = 64 * 1024 * 1024;

/// Relative files inside a `.pet`.
#[derive(Debug, Clone, Deserialize, Serialize, Default)]
pub struct Files {
    /// Green-screen H.264 mp4 (required).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video: Option<String>,
    /// Per-frame still WebP directory, added after client-side transcoding.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frames: Option<String>,
}

/// Target render profile for locally transcoded frames.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderSpec {
    #[serde(default = "default_frame_size")]
    pub frame_size: u32,
    #[serde(default = "default_quality")]
    pub quality: u8,
}

fn default_frame_size() -> u32 {
    480
}
fn default_quality() -> u8 {
    80
}

impl Default for RenderSpec {
    fn default() -> Self {
        Self {
            frame_size: default_frame_size(),
            quality: default_quality(),
        }
    }
}

/// Chroma-key parameters detected by the server and applied by client ffmpeg.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ColorSpec {
    pub key_color: String,
    #[serde(default = "default_similarity")]
    pub similarity: f32,
    #[serde(default = "default_blend")]
    pub blend: f32,
    #[serde(default = "default_despill")]
    pub despill: String,
    #[serde(default)]
    pub watermark_mask: bool,
}

fn default_similarity() -> f32 {
    0.08
}
fn default_blend() -> f32 {
    0.20
}
fn default_despill() -> String {
    "green".into()
}

/// Video metadata inside `action.json`.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoMeta {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fps: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u32>,
    pub color: ColorSpec,
}

fn default_trigger() -> String {
    "manual".into()
}
fn default_looping() -> bool {
    true
}

/// The `action.json` manifest of one `.pet`.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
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
    /// Default trigger used only when this action is imported and that trigger
    /// slot has no bound action yet.
    #[serde(default = "default_trigger")]
    pub trigger: String,
    #[serde(rename = "loop", default = "default_looping")]
    pub looping: bool,
    #[serde(default)]
    pub render: RenderSpec,
    pub files: Files,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video: Option<VideoMeta>,
    #[serde(
        rename = "durationsMs",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub durations_ms: Option<Vec<u32>>,
    #[serde(rename = "frameSize", default, skip_serializing_if = "Option::is_none")]
    pub frame_size: Option<u32>,
}

/// A single playable entry handed to the front-end.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    /// Stable action key (same as the `.pet` id).
    pub key: String,
    pub pack_id: String,
    pub pack_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub species: Option<String>,
    pub action_id: String,
    pub name: String,
    pub trigger: String,
    pub looping: bool,
    pub source: Source,
}

/// Where a clip's frame bytes come from.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    pub pack_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub frames_dir: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub durations_ms: Option<Vec<u32>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub frame_size: Option<u32>,
}

pub const VALID_TRIGGERS: &[&str] = &[
    "idle",
    "singleClick",
    "doubleClick",
    "wake",
    "shutdown",
    "sedentary",
    "water",
    "lunch",
    "offWork",
    "manual",
];

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
}

fn safe_relative(path: &str) -> bool {
    !path.is_empty()
        && !path.starts_with('/')
        && !path.starts_with('\\')
        && !path.contains("..")
        && !path.contains('\\')
        && !path.contains(':')
}

fn validate(m: &Manifest) -> Result<(), String> {
    if m.schema != 3 {
        return Err(format!("不支持的 .pet schema {}（需要 3）", m.schema));
    }
    if !valid_id(&m.id) {
        return Err(format!("非法的动作 id「{}」", m.id));
    }
    if m.name.trim().is_empty() {
        return Err("动作名称不能为空".into());
    }
    if !VALID_TRIGGERS.contains(&m.trigger.as_str()) {
        return Err(format!("非法的默认 trigger「{}」", m.trigger));
    }
    if m.render.frame_size < 64 || m.render.frame_size > 1024 {
        return Err(format!(
            "render.frameSize 非法（需 64-1024）：{}",
            m.render.frame_size
        ));
    }
    if m.render.quality < 1 || m.render.quality > 100 {
        return Err(format!(
            "render.quality 非法（需 1-100）：{}",
            m.render.quality
        ));
    }
    let Some(video) = &m.files.video else {
        return Err(format!("动作「{}」缺少绿幕视频 files.video", m.id));
    };
    if !safe_relative(video) || !video.ends_with(".mp4") {
        return Err(format!("动作「{}」的视频路径非法：{video}", m.id));
    }
    if let Some(frames) = &m.files.frames {
        if !safe_relative(frames) {
            return Err(format!("动作「{}」的帧目录路径非法", m.id));
        }
        let durations = m.durations_ms.as_ref().map_or(0, Vec::len);
        if durations == 0 {
            return Err(format!("动作「{}」缺少 durationsMs", m.id));
        }
        let size = m.frame_size.unwrap_or(0);
        if size == 0 || size > 1024 {
            return Err(format!("动作「{}」的 frameSize 非法", m.id));
        }
    }
    let Some(v) = &m.video else {
        return Err(format!("动作「{}」缺少 video 元数据", m.id));
    };
    let key = v.color.key_color.trim();
    let hex = key.strip_prefix("0x").unwrap_or(key);
    if hex.len() != 6 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(format!("动作「{}」的 video.color.keyColor 非法", m.id));
    }
    if !(0.0..=1.0).contains(&v.color.similarity) || !(0.0..=1.0).contains(&v.color.blend) {
        return Err(format!("动作「{}」的抠像参数需在 0-1 之间", m.id));
    }
    if v.color.despill != "green" && v.color.despill != "blue" {
        return Err(format!("动作「{}」的 despill 仅支持 green / blue", m.id));
    }
    Ok(())
}

fn read_manifest(path: &Path) -> Result<Manifest, String> {
    let text = fs::read_to_string(path).map_err(|e| e.to_string())?;
    let m: Manifest = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    validate(&m)?;
    Ok(m)
}

/// Root folder where imported actions live (`<app data>/packs`).
pub fn packs_dir(app: &AppHandle) -> PathBuf {
    let dir = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("packs");
    let _ = fs::create_dir_all(&dir);
    dir
}

/// Remove legacy pack folders (those without an `action.json`).
pub fn cleanup_legacy(app: &AppHandle) {
    let Ok(entries) = fs::read_dir(packs_dir(app)) else {
        return;
    };
    for e in entries.flatten() {
        let p = e.path();
        if p.is_dir() && !p.join("action.json").is_file() {
            let _ = fs::remove_dir_all(&p);
        }
    }
}

/// Installed actions, sorted by id.
pub fn installed(app: &AppHandle) -> Vec<Manifest> {
    let mut out = Vec::new();
    let Ok(entries) = fs::read_dir(packs_dir(app)) else {
        return out;
    };
    for e in entries.flatten() {
        if let Ok(m) = read_manifest(&e.path().join("action.json")) {
            out.push(m);
        }
    }
    out.sort_by(|a, b| a.id.cmp(&b.id));
    out
}

fn entries_of(m: &Manifest) -> Entry {
    Entry {
        key: m.id.clone(),
        pack_id: m.id.clone(),
        pack_name: m.name.clone(),
        species: m.species.clone(),
        action_id: m.id.clone(),
        name: m.name.clone(),
        trigger: m.trigger.clone(),
        looping: m.looping,
        source: Source {
            kind: "pack".into(),
            file: None,
            pack_id: m.id.clone(),
            frames_dir: m.files.frames.clone(),
            durations_ms: m.durations_ms.clone(),
            frame_size: m.frame_size,
        },
    }
}

/// The full playable registry: every imported `.pet` action.
pub fn registry(app: &AppHandle) -> Vec<Entry> {
    installed(app).iter().map(entries_of).collect()
}

/// Read one asset's raw bytes out of an installed action folder.
pub fn read_asset(app: &AppHandle, pack_id: &str, file: &str) -> Result<Vec<u8>, String> {
    if !valid_id(pack_id) {
        return Err("非法的动作 id".into());
    }
    if !safe_relative(file) {
        return Err("非法的资源路径".into());
    }
    let path = packs_dir(app).join(pack_id).join(file);
    fs::read(&path).map_err(|e| format!("读取失败 {}: {e}", path.display()))
}

/// Extract a zip, rejecting zip-slip entries and enforcing the caps.
fn extract_zip(src: &Path, dest: &Path) -> Result<(), String> {
    let f = fs::File::open(src).map_err(|e| e.to_string())?;
    let mut zip = zip::ZipArchive::new(f).map_err(|e| format!("不是有效的 .pet 文件：{e}"))?;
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

/// Find the folder that actually holds `action.json` (root, or one wrapper dir).
fn locate_action_root(dir: &Path) -> Result<PathBuf, String> {
    if dir.join("action.json").is_file() {
        return Ok(dir.to_path_buf());
    }
    let subs: Vec<PathBuf> = fs::read_dir(dir)
        .map_err(|e| e.to_string())?
        .flatten()
        .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
        .map(|e| e.path())
        .collect();
    if subs.len() == 1 && subs[0].join("action.json").is_file() {
        return Ok(subs[0].clone());
    }
    Err(".pet 根目录找不到 action.json".into())
}

/// Import one `.pet` file. Returns its manifest on success.
pub fn import(app: &AppHandle, src: &Path) -> Result<Manifest, String> {
    let is_pet = src.is_file()
        && src
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("pet"))
            .unwrap_or(false);
    if !is_pet {
        return Err("只支持导入 .pet 动作文件".into());
    }

    let tmp = packs_dir(app).join(format!(
        ".import_tmp_{}_{}",
        std::process::id(),
        TMP_SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    let _ = fs::remove_dir_all(&tmp);
    if let Err(e) = extract_zip(src, &tmp) {
        let _ = fs::remove_dir_all(&tmp);
        return Err(e);
    }
    let root = match locate_action_root(&tmp) {
        Ok(r) => r,
        Err(e) => {
            let _ = fs::remove_dir_all(&tmp);
            return Err(e);
        }
    };

    let mut manifest = match read_manifest(&root.join("action.json")) {
        Ok(m) => m,
        Err(e) => {
            let _ = fs::remove_dir_all(&tmp);
            return Err(e);
        }
    };

    let video_rel = manifest.files.video.clone().unwrap();
    let video_path = root.join(&video_rel);
    if !video_path.is_file() {
        let _ = fs::remove_dir_all(&tmp);
        return Err(format!("动作「{}」缺少视频文件 {video_rel}", manifest.id));
    }
    if manifest.files.frames.is_none() {
        if let Err(e) = crate::transcode::transcode_action_file(app, &root, &mut manifest) {
            let _ = fs::remove_dir_all(&tmp);
            return Err(e);
        }
        let updated = serde_json::to_string_pretty(&manifest)
            .map_err(|e| format!("写入转码结果失败：{e}"))?;
        if let Err(e) = fs::write(root.join("action.json"), updated) {
            let _ = fs::remove_dir_all(&tmp);
            return Err(e.to_string());
        }
    }

    let dest = packs_dir(app).join(&manifest.id);
    let _ = fs::remove_dir_all(&dest);
    if let Err(e) = fs::rename(&root, &dest) {
        let _ = fs::remove_dir_all(&tmp);
        return Err(e.to_string());
    }
    let _ = fs::remove_dir_all(&tmp);

    // Apply this action's default trigger only when that slot is still empty.
    crate::apply_default_trigger_binding(app, &manifest.trigger, &manifest.id);
    Ok(manifest)
}

/// Remove an installed action.
pub fn remove(app: &AppHandle, id: &str) -> Result<(), String> {
    if !valid_id(id) {
        return Err("非法的动作 id".into());
    }
    let dir = packs_dir(app).join(id);
    if !dir.is_dir() {
        return Err(format!("动作「{id}」未安装"));
    }
    fs::remove_dir_all(&dir).map_err(|e| e.to_string())?;
    // Drop any bindings that point at the removed action.
    crate::remove_action_bindings(app, id);
    Ok(())
}

static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

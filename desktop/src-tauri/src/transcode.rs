//! Client-side video transcoding for schema-2 action packs.
//!
//! The web generator ships green-screen H.264 clips plus the chroma-key
//! parameters it detected. On import, the bundled ffmpeg applies the keying /
//! despill / scale filter chain and streams raw RGBA frames over stdout; each
//! frame is encoded here with libwebp into a still WebP so the existing WebGL
//! renderer can play it without any changes.

use std::fs;
use std::io::{BufReader, ErrorKind, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::packs::{ColorSpec, Manifest};

pub const EVENT_TRANSCODE: &str = "animapet://transcode-progress";
const CANCEL_MSG: &str = "已取消转码";
const MAX_FRAMES: usize = 2400;
const MAX_DIMENSION: u32 = 2048;

static BUSY: AtomicBool = AtomicBool::new(false);
static CANCEL: AtomicBool = AtomicBool::new(false);

/// Ask the running transcode to stop (kills the ffmpeg child promptly).
pub fn cancel() {
    CANCEL.store(true, Ordering::SeqCst);
}

struct BusyGuard;
impl Drop for BusyGuard {
    fn drop(&mut self) {
        BUSY.store(false, Ordering::SeqCst);
    }
}

#[derive(Debug, Clone)]
struct Mp4Info {
    width: u32,
    height: u32,
    durations_ms: Vec<u32>,
}

impl Mp4Info {
    fn total_ms(&self) -> u32 {
        self.durations_ms.iter().sum()
    }
}

/// Parse the MP4 container directly (no ffprobe needed): verify a single H.264
/// video track, no audio, non-fragmented, and read per-sample durations.
fn parse_mp4(path: &Path) -> Result<Mp4Info, String> {
    let file = fs::File::open(path).map_err(|e| format!("打开视频失败：{e}"))?;
    let size = file.metadata().map_err(|e| e.to_string())?.len();
    if size == 0 {
        return Err("视频文件为空".into());
    }
    let reader = mp4::Mp4Reader::read_header(file, size)
        .map_err(|e| format!("解析视频容器失败：{e}"))?;
    if !reader.moofs.is_empty() {
        return Err("不支持 fragmented MP4".into());
    }

    let mut video_ids: Vec<u32> = Vec::new();
    for (id, track) in reader.tracks() {
        match track.track_type() {
            Ok(mp4::TrackType::Video) => video_ids.push(*id),
            Ok(mp4::TrackType::Audio) => return Err("动作视频不允许包含音轨".into()),
            _ => {}
        }
    }
    if video_ids.len() != 1 {
        return Err(format!(
            "动作视频需恰好包含 1 条视频轨（实际 {} 条）",
            video_ids.len()
        ));
    }
    let track_id = video_ids[0];
    let track = reader
        .tracks()
        .get(&track_id)
        .ok_or_else(|| "找不到视频轨".to_string())?;
    if !matches!(track.media_type(), Ok(mp4::MediaType::H264)) {
        return Err("仅支持 H.264 视频".into());
    }
    let width = track.width() as u32;
    let height = track.height() as u32;
    if width == 0 || height == 0 || width > MAX_DIMENSION || height > MAX_DIMENSION {
        return Err(format!("视频尺寸非法：{width}x{height}"));
    }
    if width != height {
        return Err(format!("动作视频必须为正方形（实际 {width}x{height}）"));
    }

    let trak = reader
        .moov
        .traks
        .iter()
        .find(|t| t.tkhd.track_id == track_id)
        .ok_or_else(|| "找不到视频轨元数据".to_string())?;
    let timescale = trak.mdia.mdhd.timescale as u64;
    if timescale == 0 {
        return Err("视频 timescale 为 0".into());
    }
    let stts = &trak.mdia.minf.stbl.stts;
    let mut samples: u64 = 0;
    for e in &stts.entries {
        samples = samples
            .checked_add(e.sample_count as u64)
            .ok_or_else(|| "视频帧数溢出".to_string())?;
    }
    if samples == 0 || samples as usize > MAX_FRAMES {
        return Err(format!(
            "视频帧数非法（{samples} 帧，允许 1-{MAX_FRAMES}）"
        ));
    }
    if samples != track.sample_count() as u64 {
        return Err(format!(
            "视频帧数不一致（stts {samples}，sample table {}）",
            track.sample_count()
        ));
    }

    let mut durations_ms = Vec::with_capacity(samples as usize);
    let mut cum: u64 = 0;
    for e in &stts.entries {
        for _ in 0..e.sample_count {
            let prev_ms = (cum * 1000 + timescale / 2) / timescale;
            cum += e.sample_delta as u64;
            let now_ms = (cum * 1000 + timescale / 2) / timescale;
            durations_ms.push((now_ms - prev_ms) as u32);
        }
    }
    Ok(Mp4Info {
        width,
        height,
        durations_ms,
    })
}

fn normalize_key_color(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    let hex = trimmed
        .strip_prefix("0x")
        .or_else(|| trimmed.strip_prefix("0X"))
        .unwrap_or(trimmed);
    if hex.len() != 6 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(format!("非法抠像颜色：{raw}"));
    }
    Ok(format!("0x{}", hex.to_ascii_uppercase()))
}

fn build_filter(color: &ColorSpec, size: u32) -> Result<String, String> {
    let key = normalize_key_color(&color.key_color)?;
    if !(0.0..=1.0).contains(&color.similarity) || !(0.0..=1.0).contains(&color.blend) {
        return Err("抠像参数需在 0-1 之间".into());
    }
    if color.despill != "green" && color.despill != "blue" {
        return Err(format!("不支持的 despill 类型：{}", color.despill));
    }
    let mut steps: Vec<String> = Vec::new();
    if color.watermark_mask {
        steps.push(format!(
            "drawbox=x=iw*582/720:y=ih*676/720:w=iw*138/720:h=ih*44/720:color={key}:t=fill"
        ));
    }
    steps.push(format!(
        "chromakey={key}:{}:{}",
        color.similarity, color.blend
    ));
    steps.push(format!("despill=type={}", color.despill));
    // Keying runs at source resolution; scale straight to the texture size.
    steps.push(format!("scale={size}:{size}:flags=lanczos"));
    steps.push("format=rgba".into());
    Ok(steps.join(","))
}

fn ffmpeg_binary() -> PathBuf {
    if let Ok(p) = std::env::var("ANIMAPET_FFMPEG") {
        let p = PathBuf::from(p);
        if p.is_file() {
            return p;
        }
    }
    let exe_name = if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" };
    // Bundled sidecar (Tauri externalBin): next to the app executable.
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let p = dir.join(exe_name);
            if p.is_file() {
                return p;
            }
            // Some bundles put external binaries under Resources/bin or MacOS.
            let p = dir.join("../Resources").join(exe_name);
            if p.is_file() {
                return p;
            }
        }
    }
    // Development fallback: desktop/src-tauri/binaries/ffmpeg-<target-triple>
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let target = if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        "aarch64-apple-darwin"
    } else if cfg!(all(target_os = "macos", target_arch = "x86_64")) {
        "x86_64-apple-darwin"
    } else if cfg!(all(target_os = "windows", target_arch = "x86_64")) {
        "x86_64-pc-windows-msvc"
    } else {
        ""
    };
    if !target.is_empty() {
        let p = manifest_dir
            .join("binaries")
            .join(format!("ffmpeg-{target}{}", if cfg!(windows) { ".exe" } else { "" }));
        if p.is_file() {
            return p;
        }
    }
    // Last resort: rely on PATH (works for local dev with system ffmpeg).
    PathBuf::from(exe_name)
}

fn encode_webp(rgba: &[u8], size: u32, quality: u8) -> Result<Vec<u8>, String> {
    let mut out_ptr: *mut u8 = std::ptr::null_mut();
    let len = unsafe {
        libwebp_sys::WebPEncodeRGBA(
            rgba.as_ptr(),
            size as i32,
            size as i32,
            (size * 4) as i32,
            quality as f32,
            &mut out_ptr,
        )
    };
    if len == 0 || out_ptr.is_null() {
        return Err("libwebp 编码失败".into());
    }
    let bytes = unsafe { std::slice::from_raw_parts(out_ptr, len) }.to_vec();
    unsafe { libwebp_sys::WebPFree(out_ptr as *mut std::ffi::c_void) };
    Ok(bytes)
}

struct KillOnDrop<'a> {
    child: &'a mut Child,
    armed: bool,
}
impl Drop for KillOnDrop<'_> {
    fn drop(&mut self) {
        if self.armed {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Progress {
    phase: &'static str,
    pack_id: String,
    pack_name: String,
    action_id: String,
    action_name: String,
    action_index: u32,
    action_count: u32,
    done: u32,
    total: u32,
}

#[allow(clippy::too_many_arguments)]
fn transcode_action(
    pack_id: &str,
    pack_name: &str,
    action_id: &str,
    action_name: &str,
    action_index: u32,
    action_count: u32,
    video: &Path,
    out_dir: &Path,
    color: &ColorSpec,
    size: u32,
    quality: u8,
    total_frames: usize,
    mut report: impl FnMut(Progress) + Send,
) -> Result<(), String> {
    fs::create_dir_all(out_dir).map_err(|e| format!("创建帧目录失败：{e}"))?;
    let filter = build_filter(color, size)?;
    let ffmpeg = ffmpeg_binary();
    let mut cmd = Command::new(&ffmpeg);
    cmd.arg("-v")
        .arg("error")
        .arg("-nostdin")
        .arg("-i")
        .arg(video)
        .arg("-map")
        .arg("0:v:0")
        .arg("-an")
        .arg("-vf")
        .arg(&filter)
        .arg("-f")
        .arg("rawvideo")
        .arg("-pix_fmt")
        .arg("rgba")
        .arg("pipe:1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("启动 ffmpeg 失败（{}）：{e}", ffmpeg.display()))?;

    let stderr = child.stderr.take().ok_or_else(|| "无法读取 ffmpeg 日志".to_string())?;
    let stderr_thread = std::thread::spawn(move || {
        let mut s = String::new();
        let mut stderr = stderr;
        let _ = stderr.read_to_string(&mut s);
        s
    });

    let stdout = child.stdout.take().ok_or_else(|| "无法读取 ffmpeg 输出".to_string())?;
    let frame_bytes = (size as usize) * (size as usize) * 4;
    let mut reader = BufReader::with_capacity(frame_bytes * 2, stdout);
    let workers = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .clamp(1, 8);

    let mut guard = KillOnDrop {
        child: &mut child,
        armed: true,
    };
    let result: Result<(), String> = std::thread::scope(|scope| {
        // Bounded queue: reading from ffmpeg blocks when all workers are busy,
        // so memory stays bounded to a few frames per worker.
        let (tx, rx) = mpsc::sync_channel::<(u32, Vec<u8>)>(workers * 2);
        let rx = Arc::new(Mutex::new(rx));
        let done = Arc::new(AtomicU32::new(0));
        let failed = Arc::new(AtomicBool::new(false));
        let error_slot: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));

        let mut handles = Vec::with_capacity(workers);
        for _ in 0..workers {
            let rx = Arc::clone(&rx);
            let done = Arc::clone(&done);
            let failed = Arc::clone(&failed);
            let error_slot = Arc::clone(&error_slot);
            let out_dir = out_dir.to_path_buf();
            handles.push(scope.spawn(move || loop {
                let job = {
                    let Ok(guard) = rx.lock() else { return };
                    match guard.recv() {
                        Ok(job) => job,
                        Err(_) => return,
                    }
                };
                if CANCEL.load(Ordering::SeqCst) || failed.load(Ordering::SeqCst) {
                    return;
                }
                let (idx, frame) = job;
                let encoded = encode_webp(&frame, size, quality)
                    .and_then(|bytes| {
                        fs::write(out_dir.join(format!("{:04}.webp", idx)), bytes)
                            .map_err(|e| format!("写入帧文件失败：{e}"))
                    });
                match encoded {
                    Ok(()) => {
                        done.fetch_add(1, Ordering::Relaxed);
                    }
                    Err(e) => {
                        failed.store(true, Ordering::SeqCst);
                        if let Ok(mut slot) = error_slot.lock() {
                            if slot.is_none() {
                                *slot = Some(e);
                            }
                        }
                        return;
                    }
                }
            }));
        }
        // Only the workers keep the receiver alive, so when they all stop the
        // main thread's send() returns an error instead of blocking forever.
        drop(rx);

        let mut result: Result<(), String> = Ok(());
        let mut last_emitted: u32 = 0;
        let mut last_emit = Instant::now() - Duration::from_secs(1);

        for i in 0..total_frames {
            if CANCEL.load(Ordering::SeqCst) {
                result = Err(CANCEL_MSG.into());
                break;
            }
            if failed.load(Ordering::SeqCst) {
                break;
            }
            let mut frame = vec![0u8; frame_bytes];
            match reader.read_exact(&mut frame) {
                Ok(()) => {}
                Err(e) if e.kind() == ErrorKind::UnexpectedEof => {
                    result = Err(format!(
                        "ffmpeg 输出帧数不足：期望 {total_frames}，实际 {i}"
                    ));
                    break;
                }
                Err(e) => {
                    result = Err(format!("读取 ffmpeg 输出失败：{e}"));
                    break;
                }
            }
            if i == 0 {
                let opaque = frame.chunks_exact(4).filter(|p| p[3] > 200).count();
                let pct = opaque as f64 * 100.0 / (size as f64 * size as f64);
                if pct < 2.0 {
                    result = Err(format!(
                        "抠像后主体几乎全透明（不透明像素 {pct:.2}%），请检查视频与抠像参数"
                    ));
                    break;
                }
            }
            if tx.send((i as u32, frame)).is_err() {
                break;
            }
            let cur_done = done.load(Ordering::Relaxed);
            if cur_done > last_emitted
                && (cur_done as usize == total_frames
                    || last_emitted == 0
                    || last_emit.elapsed() >= Duration::from_millis(80))
            {
                last_emit = Instant::now();
                last_emitted = cur_done;
                report(Progress {
                    phase: "running",
                    pack_id: pack_id.to_string(),
                    pack_name: pack_name.to_string(),
                    action_id: action_id.to_string(),
                    action_name: action_name.to_string(),
                    action_index,
                    action_count,
                    done: cur_done,
                    total: total_frames as u32,
                });
            }
        }
        if result.is_err() {
            failed.store(true, Ordering::SeqCst);
        }
        drop(tx);
        for handle in handles {
            if handle.join().is_err() && result.is_ok() {
                result = Err("编码线程异常退出".into());
            }
        }
        if result.is_ok() && CANCEL.load(Ordering::SeqCst) {
            result = Err(CANCEL_MSG.into());
        }
        if result.is_ok() {
            if let Ok(mut slot) = error_slot.lock() {
                if let Some(e) = slot.take() {
                    result = Err(e);
                }
            }
        }
        if result.is_ok() {
            let cur_done = done.load(Ordering::Relaxed);
            if cur_done as usize != total_frames {
                result = Err(format!(
                    "输出帧数不一致：期望 {total_frames}，实际 {cur_done}"
                ));
            } else if last_emitted != cur_done {
                report(Progress {
                    phase: "running",
                    pack_id: pack_id.to_string(),
                    pack_name: pack_name.to_string(),
                    action_id: action_id.to_string(),
                    action_name: action_name.to_string(),
                    action_index,
                    action_count,
                    done: cur_done,
                    total: total_frames as u32,
                });
            }
        }
        result
    });

    if result.is_ok() {
        guard.armed = false;
    }
    drop(guard);
    let status = if result.is_ok() {
        child.wait().map_err(|e| format!("等待 ffmpeg 退出失败：{e}")).ok()
    } else {
        None
    };
    let err_text = stderr_thread.join().unwrap_or_default();
    if let Err(e) = result {
        return Err(e);
    }
    if !matches!(status, Some(s) if s.success()) {
        let tail: String = err_text
            .lines()
            .rev()
            .take(6)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<Vec<_>>()
            .join("\n");
        return Err(format!("ffmpeg 转码失败：{tail}"));
    }
    Ok(())
}

/// Transcode every video-carrier action in `manifest` into `root/assets/frames`.
/// On success each action gains `files.frames`, `durationsMs` and `frameSize`.
pub fn transcode_pack(
    app: &AppHandle,
    root: &Path,
    manifest: &mut Manifest,
) -> Result<(), String> {
    if BUSY.swap(true, Ordering::SeqCst) {
        return Err("已有动作包正在转码，请稍候".into());
    }
    let _guard = BusyGuard;
    CANCEL.store(false, Ordering::SeqCst);

    let render = manifest.render.clone();
    if render.frame_size < 64 || render.frame_size > 1024 {
        return Err("转码帧边长需在 64-1024 之间".into());
    }
    if render.quality < 1 || render.quality > 100 {
        return Err("转码质量需在 1-100 之间".into());
    }
    let todo: Vec<usize> = manifest
        .actions
        .iter()
        .enumerate()
        .filter(|(_, a)| a.files.frames.is_none() && a.files.video.is_some())
        .map(|(i, _)| i)
        .collect();
    if todo.is_empty() {
        return Ok(());
    }
    let action_count = todo.len() as u32;
    let pack_id = manifest.id.clone();
    let pack_name = manifest.name.clone();

    for (pos, idx) in todo.into_iter().enumerate() {
        if CANCEL.load(Ordering::SeqCst) {
            return Err(CANCEL_MSG.into());
        }
        let action_id = manifest.actions[idx].id.clone();
        let action_name = manifest.actions[idx].name.clone();
        let rel_video = manifest.actions[idx]
            .files
            .video
            .clone()
            .ok_or_else(|| format!("动作「{action_id}」缺少视频载体"))?;
        let color = manifest.actions[idx]
            .video
            .as_ref()
            .map(|v| v.color.clone())
            .ok_or_else(|| format!("动作「{action_id}」缺少 video 元数据"))?;
        let video_path = root.join(&rel_video);
        let info = parse_mp4(&video_path)?;
        if let Some(v) = &manifest.actions[idx].video {
            if let Some(w) = v.width {
                if w != info.width {
                    return Err(format!(
                        "动作「{action_id}」视频宽度与声明不一致（{} vs {}）",
                        info.width, w
                    ));
                }
            }
            if let Some(h) = v.height {
                if h != info.height {
                    return Err(format!(
                        "动作「{action_id}」视频高度与声明不一致（{} vs {}）",
                        info.height, h
                    ));
                }
            }
            if let Some(d) = v.duration_ms {
                let actual = info.total_ms() as i64;
                if (actual - d as i64).abs() > 1000 {
                    return Err(format!(
                        "动作「{action_id}」视频时长与声明不一致（{actual}ms vs {d}ms）"
                    ));
                }
            }
        }

        let rel_frames = format!("assets/frames/{action_id}");
        let out_dir = root.join(&rel_frames);
        let _ = fs::remove_dir_all(&out_dir);
        let emitter = app.clone();
        transcode_action(
            &pack_id,
            &pack_name,
            &action_id,
            &action_name,
            pos as u32,
            action_count,
            &video_path,
            &out_dir,
            &color,
            render.frame_size,
            render.quality,
            info.durations_ms.len(),
            move |p| {
                let _ = emitter.emit(EVENT_TRANSCODE, p);
            },
        )?;

        let action = &mut manifest.actions[idx];
        action.files.frames = Some(rel_frames);
        action.durations_ms = Some(info.durations_ms.clone());
        action.frame_size = Some(render.frame_size);
    }
    let _ = app.emit(EVENT_TRANSCODE, serde_json::json!({ "phase": "done" }));
    Ok(())
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "needs a local ffmpeg binary and writes temp files"]
    fn synthetic_green_screen_transcodes() {
        let dir = std::env::temp_dir().join(format!(
            "animapet_transcode_test_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let video = dir.join("green.mp4");
        let status = Command::new("ffmpeg")
            .args([
                "-y", "-v", "error",
                "-f", "lavfi",
                "-i", "color=c=0x00FF00:s=720x720:r=30:d=0.5,drawbox=x=260:y=260:w=200:h=200:color=red:t=fill",
                "-c:v", "libx264", "-pix_fmt", "yuv420p", "-an",
            ])
            .arg(&video)
            .status()
            .unwrap();
        assert!(status.success());
        let info = parse_mp4(&video).unwrap();
        assert_eq!(info.width, 720);
        assert_eq!((info.height, info.durations_ms.len()), (720, 15));
        assert!(info.total_ms() >= 480 && info.total_ms() <= 520);

        let out = dir.join("frames");
        let color = ColorSpec {
            key_color: "0x00FF00".into(),
            similarity: 0.08,
            blend: 0.20,
            despill: "green".into(),
            watermark_mask: false,
        };
        transcode_action(
            "test", "Test", "idle", "Idle", 0, 1, &video, &out, &color, 320, 80, 15,
            |_p| {},
        )
        .unwrap();
        let frame = fs::read(out.join("0000.webp")).unwrap();
        assert_eq!(&frame[0..4], b"RIFF");
        assert_eq!(&frame[8..12], b"WEBP");
        assert_eq!(fs::read_dir(&out).unwrap().count(), 15);
        let _ = fs::remove_dir_all(&dir);
    }
}

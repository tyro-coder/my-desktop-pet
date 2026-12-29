import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { Pause, Play } from '../Icons';

interface PreviewPlayerProps {
  src: string;
  poster?: string;
  label: string;
  /** 视频元数据加载前的时长兜底（毫秒） */
  durationMs?: number;
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * 站内预览播放器：透明 WebM 循环播放，只提供播放 / 暂停 / 进度拖动。
 * 不渲染浏览器下载控件，不暴露下载地址；文件本身仅通过带会话鉴权的 inline 流返回。
 */
export function PreviewPlayer({ src, poster, label, durationMs }: PreviewPlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [started, setStarted] = useState(false);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(() => (durationMs ? durationMs / 1000 : 0));

  useEffect(() => {
    setPlaying(false);
    setStarted(false);
    setCurrent(0);
    setDuration(durationMs ? durationMs / 1000 : 0);
  }, [src, durationMs]);

  const togglePlay = useCallback(() => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) {
      el.play().catch(() => undefined);
    } else {
      el.pause();
    }
  }, []);

  const handleSeek = (value: number) => {
    const el = videoRef.current;
    if (!el || !Number.isFinite(value)) return;
    el.currentTime = value;
    setCurrent(value);
  };

  const stopMenu = (event: MouseEvent) => event.preventDefault();
  const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const progress = safeDuration > 0 ? Math.min(1, current / safeDuration) : 0;

  return (
    <div className="preview-player" onContextMenu={stopMenu}>
      <video
        ref={videoRef}
        className="preview-player__video"
        src={src}
        poster={poster}
        autoPlay
        loop
        muted
        playsInline
        preload="auto"
        aria-label={label}
        controlsList="nodownload noplaybackrate noremoteplayback"
        disablePictureInPicture
        onContextMenu={stopMenu}
        onPlaying={() => {
          setPlaying(true);
          setStarted(true);
        }}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(event) => {
          const el = event.currentTarget;
          setCurrent(el.currentTime);
          if (Number.isFinite(el.duration) && el.duration > 0) setDuration(el.duration);
        }}
        onLoadedMetadata={(event) => {
          const el = event.currentTarget;
          if (Number.isFinite(el.duration) && el.duration > 0) setDuration(el.duration);
        }}
        onDurationChange={(event) => {
          const el = event.currentTarget;
          if (Number.isFinite(el.duration) && el.duration > 0) setDuration(el.duration);
        }}
      />

      {!started && (
        <button type="button" className="preview-player__bigplay" onClick={togglePlay} aria-label="播放动作预览">
          <Play width={26} height={26} />
          <span>播放预览</span>
        </button>
      )}

      <div className="preview-player__bar" onPointerDown={(event) => event.stopPropagation()}>
        <button
          type="button"
          className="preview-player__toggle"
          onClick={togglePlay}
          aria-label={playing ? '暂停预览' : '播放预览'}
        >
          {playing ? <Pause width={17} height={17} /> : <Play width={17} height={17} />}
        </button>

        <div className="preview-player__time mono">
          {formatTime(current)} / {formatTime(safeDuration)}
        </div>

        <div className="preview-player__track">
          <div className="preview-player__fill" style={{ width: `${progress * 100}%` }} aria-hidden="true" />
          <input
            type="range"
            className="preview-player__range"
            min={0}
            max={safeDuration || 1}
            step={0.01}
            value={Math.min(current, safeDuration || 1)}
            onChange={(event) => handleSeek(Number(event.target.value))}
            disabled={safeDuration <= 0}
            aria-label="预览播放进度"
          />
        </div>

        <span className="preview-player__loop mono">
          <i aria-hidden="true" />
          LOOP
        </span>
      </div>
    </div>
  );
}

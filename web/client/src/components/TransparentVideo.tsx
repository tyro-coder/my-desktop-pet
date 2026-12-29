import { useEffect, useRef, useState } from 'react';

type TransparentVideoProps = {
  src: string;
  poster: string;
  className?: string;
  label?: string;
  autoplay?: boolean;
};

/**
 * 透明背景 VP9/alpha WebM。进入视口自动播放、离开暂停；
 * 开启「减少动态效果」时不自动播放，只展示透明首帧。
 */
export function TransparentVideo({
  src,
  poster,
  className = '',
  label = '',
  autoplay = true,
}: TransparentVideoProps) {
  const ref = useRef<HTMLVideoElement>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    setReady(false);
    if (reduce || !autoplay) return;

    let visible = true;
    const tryPlay = () => {
      if (visible && !document.hidden) el.play().catch(() => undefined);
    };
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        visible = entry.isIntersecting;
        if (visible) tryPlay();
        else el.pause();
      },
      { threshold: 0.08 },
    );
    observer.observe(el);

    const onVisibility = () => {
      if (document.hidden) el.pause();
      else tryPlay();
    };
    document.addEventListener('visibilitychange', onVisibility);
    el.addEventListener('canplay', tryPlay);
    tryPlay();

    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      el.removeEventListener('canplay', tryPlay);
    };
  }, [src, autoplay]);

  return (
    <video
      ref={ref}
      className={`t-video ${ready ? 'is-ready' : ''} ${className}`.trim()}
      src={src}
      poster={poster}
      muted
      loop
      playsInline
      preload="metadata"
      aria-label={label}
      disablePictureInPicture
      onLoadedData={() => setReady(true)}
      onContextMenu={(event) => event.preventDefault()}
    />
  );
}

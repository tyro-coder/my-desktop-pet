import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import { api, type CaptchaPayload } from '../lib/api';
import { Check, Refresh } from './Icons';
import './CaptchaSlider.css';

export interface CaptchaAnswer {
  token: string;
}

interface CaptchaSliderProps {
  value: CaptchaAnswer | null;
  onChange: (value: CaptchaAnswer | null) => void;
  /** 数值变化时重新拉取题目（提交失败后服务端会作废当前 token） */
  resetSignal?: number;
  disabled?: boolean;
}

interface CaptchaVerifyResponse {
  ok: boolean;
  reason?: 'invalid' | 'used' | 'expired' | 'miss';
  attemptsLeft: number;
  expiresIn?: number;
  message?: string;
}

const NATURAL_W = 640;
const PIECE = 80;
/** 位移太小时视为误触，直接回弹，不消耗服务端校验次数 */
const MIN_VERIFY_RATIO = 0.03;

type Status = 'idle' | 'verifying' | 'miss' | 'error' | 'passed';

/**
 * 自研滑块拼图验证码：拖动松手（或键盘 Enter）后立即调用单个校验接口 POST /api/captcha/verify。
 * 服务端判定位置是否对齐并返回剩余尝试次数与有效期；通过后把已验证 token 交给表单提交，
 * 登录 / 注册时由服务端一次性消费。
 */
export function CaptchaSlider({ value, onChange, resetSignal = 0, disabled = false }: CaptchaSliderProps) {
  const [challenge, setChallenge] = useState<CaptchaPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [ratio, setRatio] = useState(0);
  const [status, setStatus] = useState<Status>('idle');
  const [dragging, setDragging] = useState(false);
  const [remaining, setRemaining] = useState(0);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [keyboardMode, setKeyboardMode] = useState(false);

  const seqRef = useRef(0);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const trackRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<HTMLDivElement>(null);
  const ratioRef = useRef(0);
  const dragRef = useRef({ startX: 0, startRatio: 0, maxTravel: 300 });
  const expiresAtRef = useRef(0);

  const emitChange = useCallback((next: CaptchaAnswer | null) => {
    onChangeRef.current(next);
  }, []);

  const load = useCallback(
    async (loadNotice?: string) => {
      const seq = seqRef.current + 1;
      seqRef.current = seq;
      setLoading(true);
      setLoadError(null);
      setStatus('idle');
      setFeedback(null);
      setNotice(loadNotice ?? null);
      setKeyboardMode(false);
      ratioRef.current = 0;
      setRatio(0);
      setDragging(false);
      emitChange(null);
      try {
        const data = await api<CaptchaPayload>('/api/captcha');
        if (seqRef.current !== seq) return;
        expiresAtRef.current = Date.now() + data.expiresIn * 1000;
        setRemaining(data.expiresIn);
        setChallenge(data);
        setLoading(false);
      } catch (err) {
        if (seqRef.current !== seq) return;
        setChallenge(null);
        setLoadError(err instanceof Error ? err.message : '验证码加载失败');
        setLoading(false);
      }
    },
    [emitChange],
  );

  useEffect(() => {
    void load();
  }, [load, resetSignal]);

  // 倒计时：到期后自动换一道新题（服务端同时会判定过期）
  useEffect(() => {
    if (!challenge) return undefined;
    const timer = window.setInterval(() => {
      const left = Math.max(0, Math.ceil((expiresAtRef.current - Date.now()) / 1000));
      setRemaining(left);
      if (left <= 0) {
        window.clearInterval(timer);
        void load('验证已过期，已换一张新拼图');
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [challenge, load]);

  // 外部清空 value 时（如提交失败）同步回到未验证状态
  useEffect(() => {
    if (value === null) {
      setStatus('idle');
      ratioRef.current = 0;
      setRatio(0);
    }
  }, [value]);

  const maxRatio = Math.min(1, Math.max(0, ratio));
  const passed = status === 'passed' && value !== null;
  const verifying = status === 'verifying';

  const beginAdjust = () => {
    if (status === 'miss' || status === 'error') {
      setStatus('idle');
      setFeedback(null);
    }
    if (notice) setNotice(null);
  };

  const runVerify = useCallback(
    async (nextRatio: number, allowSmall = false) => {
      if (!challenge || disabled) return;
      if (status === 'verifying' || status === 'passed') return;
      const clamped = Math.min(1, Math.max(0, nextRatio));
      ratioRef.current = clamped;
      setRatio(clamped);

      // 鼠标/触摸几乎没拖动时视为误触，回弹到起点，不打扰服务端；键盘按 Enter 则按当前位置校验
      const minRatio = allowSmall ? 0.005 : MIN_VERIFY_RATIO;
      if (clamped <= minRatio) {
        ratioRef.current = 0;
        setRatio(0);
        setStatus('idle');
        setFeedback(null);
        setNotice(null);
        emitChange(null);
        return;
      }

      const seq = seqRef.current;
      const token = challenge.token;
      setStatus('verifying');
      setFeedback(null);
      setNotice(null);
      emitChange(null);

      try {
        const result = await api<CaptchaVerifyResponse>('/api/captcha/verify', {
          method: 'POST',
          body: { token, x: Math.round(clamped * (NATURAL_W - PIECE)) },
        });
        if (seqRef.current !== seq) return;

        if (result.ok) {
          if (typeof result.expiresIn === 'number' && result.expiresIn > 0) {
            expiresAtRef.current = Date.now() + result.expiresIn * 1000;
            setRemaining(result.expiresIn);
          }
          setStatus('passed');
          setFeedback(null);
          emitChange({ token });
          return;
        }

        if (result.reason === 'miss' && result.attemptsLeft > 0) {
          setStatus('miss');
          setFeedback(
            result.attemptsLeft === 1
              ? '还差一点，再微调一下（最后 1 次）'
              : `还差一点，再微调一下（剩 ${result.attemptsLeft} 次）`,
          );
          emitChange(null);
          return;
        }

        // 尝试次数用尽 / 已过期 / 已失效：自动换一道新题并说明原因
        const noticeMessage =
          result.reason === 'miss'
            ? '位置没对上，已换一张新拼图'
            : result.reason === 'expired'
              ? '验证已过期，已换一张新拼图'
              : '验证已失效，已换一张新拼图';
        await load(noticeMessage);
      } catch (err) {
        if (seqRef.current !== seq) return;
        setStatus('error');
        setFeedback(err instanceof Error && err.message ? err.message : '校验失败，请再试一次');
        emitChange(null);
      }
    },
    [challenge, disabled, emitChange, load, status],
  );

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (disabled || loading || !challenge || dragging || status === 'verifying' || status === 'passed') return;
    const trackRect = trackRef.current?.getBoundingClientRect();
    const handleRect = handleRef.current?.getBoundingClientRect();
    if (!trackRect) return;
    beginAdjust();
    setKeyboardMode(false);
    const maxTravel = Math.max(40, trackRect.width - (handleRect?.width ?? 56));
    dragRef.current = { startX: event.clientX, startRatio: ratioRef.current, maxTravel };
    setDragging(true);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // 合成事件或浏览器不支持时忽略；仍可依靠普通 pointer 事件
    }
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    const { startX, startRatio, maxTravel } = dragRef.current;
    const next = Math.min(1, Math.max(0, startRatio + (event.clientX - startX) / maxTravel));
    ratioRef.current = next;
    setRatio(next);
  };

  const finishDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (!challenge) return;
    void runVerify(ratioRef.current);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled || loading || !challenge || status === 'verifying' || status === 'passed') return;
    const trackRect = trackRef.current?.getBoundingClientRect();
    const handleRect = handleRef.current?.getBoundingClientRect();
    const maxTravel = Math.max(40, (trackRect?.width ?? 320) - (handleRect?.width ?? 56));
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      beginAdjust();
      setKeyboardMode(true);
      const step = (event.shiftKey ? 12 : 3) / maxTravel;
      const next = Math.min(1, Math.max(0, ratioRef.current + (event.key === 'ArrowRight' ? step : -step)));
      ratioRef.current = next;
      setRatio(next);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      void runVerify(ratioRef.current, true);
    }
  };

  let statusText: string;
  let statusTone: 'idle' | 'verifying' | 'miss' | 'passed' = 'idle';
  if (loading) {
    statusText = '正在加载验证题目…';
  } else if (loadError && !challenge) {
    statusText = '请重新加载验证题目';
  } else if (verifying) {
    statusText = '正在校验拼图位置…';
    statusTone = 'verifying';
  } else if (passed) {
    statusText = '验证通过，可以提交';
    statusTone = 'passed';
  } else if (dragging) {
    statusText = '松手后立即校验拼图位置';
  } else if (status === 'miss' && feedback) {
    statusText = feedback;
    statusTone = 'miss';
  } else if (status === 'error' && feedback) {
    statusText = feedback;
    statusTone = 'miss';
  } else if (notice) {
    statusText = notice;
    statusTone = 'miss';
  } else if (keyboardMode) {
    statusText = '方向键微调，按 Enter 校验';
  } else {
    statusText = '按住滑块，拖动拼图对齐缺口';
  }

  return (
    <div
      className={`captcha ${passed ? 'is-passed' : ''} ${verifying ? 'is-verifying' : ''} ${
        status === 'miss' ? 'is-miss' : ''
      } ${disabled ? 'is-disabled' : ''}`}
      aria-busy={loading || verifying}
    >
      <div className="captcha__head">
        <span className="captcha__label">
          <i aria-hidden="true" />
          安全验证 · 滑块拼图
        </span>
        <button
          type="button"
          className="captcha__refresh"
          onClick={() => void load()}
          disabled={loading || verifying}
          aria-label="换一张验证码"
        >
          <Refresh width={15} height={15} />
          <span>换一张</span>
        </button>
      </div>

      <div
        className="captcha__stage"
        style={{
          aspectRatio: `${NATURAL_W} / 360`,
          backgroundImage: challenge ? `url(${challenge.bg})` : undefined,
        }}
      >
        {loading && (
          <div className="captcha__overlay">
            <span className="captcha__spinner" aria-hidden="true" />
            <span>正在准备拼图…</span>
          </div>
        )}
        {!loading && loadError && (
          <div className="captcha__overlay captcha__overlay--error">
            <span>{loadError}</span>
            <button type="button" className="captcha__retry" onClick={() => void load()}>
              重新加载
            </button>
          </div>
        )}
        {!loading && !loadError && challenge && (
          <img
            className="captcha__piece"
            src={challenge.piece}
            alt=""
            draggable={false}
            style={{
              left: `${maxRatio * ((NATURAL_W - challenge.pieceSize) / NATURAL_W) * 100}%`,
              top: `${(challenge.pieceY / 360) * 100}%`,
              width: `${(challenge.pieceSize / NATURAL_W) * 100}%`,
            }}
          />
        )}
      </div>

      <div className={`captcha__track ${dragging ? 'is-dragging' : ''}`} ref={trackRef}>
        <div className="captcha__fill" style={{ width: `${maxRatio * 100}%` }} aria-hidden="true" />
        <div
          ref={handleRef}
          className="captcha__handle"
          role="slider"
          tabIndex={0}
          aria-label="拖动滑块完成拼图验证"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(maxRatio * 100)}
          aria-valuetext={
            passed ? '验证通过' : verifying ? '正在校验' : status === 'miss' ? '还差一点，可继续调整' : '未验证'
          }
          aria-disabled={disabled || loading || !challenge || verifying || passed}
          style={{ left: `calc(${maxRatio} * (100% - var(--handle-w, 54px)))` }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={finishDrag}
          onPointerCancel={finishDrag}
          onKeyDown={onKeyDown}
        >
          {passed ? (
            <Check width={20} height={20} />
          ) : verifying ? (
            <span className="captcha__handle-spinner" aria-hidden="true" />
          ) : (
            <span className="captcha__arrows" aria-hidden="true">››</span>
          )}
        </div>
      </div>

      <div className="captcha__bar">
        <span className={`captcha__status is-${statusTone}`} role="status" aria-live="polite">
          {passed && <Check width={14} height={14} />}
          <span>{statusText}</span>
        </span>
        {challenge && remaining > 0 && remaining <= 40 && (
          <span className="captcha__timer">{remaining}s 后刷新</span>
        )}
      </div>

      <div className="captcha__foot">
        <span>松手即校验 · 验证通过后本次有效</span>
      </div>
    </div>
  );
}

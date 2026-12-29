import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { CaptchaSlider, type CaptchaAnswer } from '../components/CaptchaSlider';
import { ArrowRight, ArrowUpRight } from '../components/Icons';
import { useAuth } from '../context/AuthContext';
import '../styles/auth.css';

type Mode = 'login' | 'register';

interface FieldErrors {
  username?: string;
  password?: string;
  confirm?: string;
  inviteCode?: string;
  captcha?: string;
}

const USERNAME_RE = /^[A-Za-z0-9_]+$/;

function validate(
  mode: Mode,
  values: { username: string; password: string; confirm: string; inviteCode: string; captcha: CaptchaAnswer | null },
): FieldErrors {
  const errors: FieldErrors = {};
  const username = values.username.trim();
  if (!username) {
    errors.username = '请输入用户名';
  } else if (mode === 'register') {
    if (username.length < 3 || username.length > 20) {
      errors.username = '用户名需为 3–20 位字母、数字或下划线';
    } else if (!USERNAME_RE.test(username)) {
      errors.username = '用户名只能包含字母、数字和下划线';
    }
  }
  if (!values.password) {
    errors.password = '请输入密码';
  } else if (mode === 'register') {
    if (values.password.length < 8) errors.password = '密码至少需要 8 位';
    else if (values.password.length > 64) errors.password = '密码不能超过 64 位';
  }
  if (mode === 'register') {
    if (!values.confirm) errors.confirm = '请再次输入密码';
    else if (values.confirm !== values.password) errors.confirm = '两次输入的密码不一致';
    if (!values.inviteCode.trim()) errors.inviteCode = '请输入邀请码';
    else if (values.inviteCode.trim().length < 4) errors.inviteCode = '请输入有效的邀请码';
  }
  if (!values.captcha) errors.captcha = '请先拖动滑块完成拼图验证';
  return errors;
}

export default function AuthPage({ mode }: { mode: Mode }) {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const { user, loading: authLoading, config, login, register } = useAuth();

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [inviteCode, setInviteCode] = useState((searchParams.get('invite') ?? '').toUpperCase());
  const [showPassword, setShowPassword] = useState(false);
  const [captcha, setCaptcha] = useState<CaptchaAnswer | null>(null);
  const [resetSignal, setResetSignal] = useState(0);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const isRegister = mode === 'register';
  const signupCredits = config?.signupCredits ?? 4;
  const inviteReward = config?.inviteRewardCredits ?? 6;
  const inviteQuota = config?.inviteQuota ?? 3;
  const defaultFrameCredits = config?.defaultFrameCredits ?? 4;
  const defaultVideoCredits = config?.defaultVideoCredits ?? 16;

  const fromState = (location.state as { from?: string } | null)?.from;
  const target = useMemo(() => {
    if (fromState && fromState.startsWith('/') && !fromState.startsWith('/login') && !fromState.startsWith('/register') && !fromState.startsWith('/ops-7k3m')) {
      return fromState;
    }
    return '/studio';
  }, [fromState]);

  useEffect(() => {
    document.title = isRegister ? '注册 · 小宠 Animapet' : '登录 · 小宠 Animapet';
    return () => {
      document.title = '小宠 Animapet — 把毛孩子，带到工位上';
    };
  }, [isRegister]);

  // 切换登录/注册时重置表单状态
  useEffect(() => {
    setFieldErrors({});
    setError(null);
    setConfirm('');
    setPassword('');
    setResetSignal((n) => n + 1);
  }, [mode]);

  if (!authLoading && user) {
    return <Navigate to={target} replace />;
  }

  const switchHref = isRegister
    ? '/login'
    : inviteCode.trim()
      ? `/register?invite=${encodeURIComponent(inviteCode.trim())}`
      : '/register';

  const clearFieldError = (key: keyof FieldErrors) => {
    setFieldErrors((prev) => (prev[key] ? { ...prev, [key]: undefined } : prev));
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    const values = { username, password, confirm, inviteCode, captcha };
    const errors = validate(mode, values);
    setFieldErrors(errors);
    setError(null);
    if (Object.values(errors).some(Boolean)) return;
    if (!captcha) return;

    setSubmitting(true);
    try {
      if (isRegister) {
        await register({
          username: username.trim(),
          password,
          inviteCode: inviteCode.trim().toUpperCase(),
          captchaToken: captcha.token,
        });
      } else {
        await login(username.trim(), password, { captchaToken: captcha.token });
      }
      navigate(target, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败，请稍后再试');
      // 服务端对验证码 token 一次性消费，任何提交失败后都需要重新完成滑块验证
      setCaptcha(null);
      setResetSignal((n) => n + 1);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-page">
      <aside className="auth-aside">
        <div className="auth-aside__glow" aria-hidden="true" />
        <Link to="/" className="auth-brand" aria-label="小宠 Animapet 首页">
          <img src="/brand/logo.png" alt="" width={44} height={44} />
          <span>
            <strong className="serif">小宠</strong>
            <em className="latin">Animapet</em>
          </span>
        </Link>

        <div className="auth-aside__copy">
          <span className="eyebrow eyebrow--light">FROM ONE PHOTO · TO YOUR DESKTOP</span>
          <h2 className="serif">
            一张照片，
            <br />
            把它带到
            <span className="auth-aside__accent">工位上。</span>
          </h2>
          <p>
            上传毛孩子的照片，选一个动作，先生成首帧、再生成循环视频。视频只在站内预览，带走的是能导入桌面端的
            <span className="mono">.pet</span> 动作包。
          </p>
        </div>

        <div className="auth-aside__art">
          <div className="auth-stage checker">
            <span className="mono auth-stage__tag">REAL CLIP · 透明背景</span>
            <video
              className="auth-stage__video"
              src="/demo/cat-roll.webm"
              poster="/demo/cat-roll.png"
              autoPlay
              loop
              muted
              playsInline
              aria-label="猫咪露肚皮动作循环预览"
            />
            <div className="auth-stage__caption">
              <span className="mono">ACTION · click_roll_belly</span>
              <strong className="serif">露肚皮</strong>
            </div>
          </div>
          <ul className="auth-rules">
            <li>
              <b className="mono">{signupCredits}</b>
              <span>新朋友注册赠送积分</span>
            </li>
            <li>
              <b className="mono">+{inviteReward}</b>
              <span>每成功邀请 1 位好友</span>
            </li>
            <li>
              <b className="mono">{inviteQuota}</b>
              <span>每人可生成的一次性邀请码</span>
            </li>
          </ul>
        </div>

      </aside>

      <main className="auth-main">
        <div className="auth-main__top">
          <Link to="/" className="auth-back">
            <ArrowRight width={16} height={16} style={{ transform: 'rotate(180deg)' }} />
            <span>返回首页</span>
          </Link>
        </div>

        <div className="auth-card">
          <span className="eyebrow">{isRegister ? 'INVITE ONLY · 邀请注册' : 'MEMBER · 登录'}</span>
          <h1 className="serif auth-card__title">{isRegister ? '收下邀请，开始第一张首帧。' : '欢迎回来，继续做它的动作。'}</h1>
          <p className="auth-card__sub">
            {isRegister
              ? `注册需要一枚邀请码。注册成功即得 ${signupCredits} 积分，可立即开始生成首帧。`
              : '登录后进入创作台，给毛孩子挑动作、生成首帧与循环视频，再把 .pet 带回桌面。'}
          </p>

          {error && (
            <div className="auth-alert" role="alert">
              <i aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          <form className="auth-form" onSubmit={handleSubmit} noValidate>
            <label className={`field ${fieldErrors.username ? 'has-error' : ''}`}>
              <span className="field__label mono">USERNAME / 用户名</span>
              <input
                type="text"
                name="username"
                value={username}
                onChange={(event) => {
                  setUsername(event.target.value);
                  clearFieldError('username');
                }}
                placeholder={isRegister ? '3–20 位字母、数字或下划线' : '输入用户名'}
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={32}
              />
              {fieldErrors.username && <span className="field__err">{fieldErrors.username}</span>}
            </label>

            <label className={`field ${fieldErrors.password ? 'has-error' : ''}`}>
              <span className="field__label mono">PASSWORD / 密码</span>
              <div className="field__password">
                <input
                  type={showPassword ? 'text' : 'password'}
                  name="password"
                  value={password}
                  onChange={(event) => {
                    setPassword(event.target.value);
                    clearFieldError('password');
                  }}
                  placeholder={isRegister ? '至少 8 位，建议混合字母与数字' : '输入密码'}
                  autoComplete={isRegister ? 'new-password' : 'current-password'}
                  maxLength={72}
                />
                <button
                  type="button"
                  className="field__toggle mono"
                  onClick={() => setShowPassword((value) => !value)}
                  aria-label={showPassword ? '隐藏密码' : '显示密码'}
                >
                  {showPassword ? '隐藏' : '显示'}
                </button>
              </div>
              {fieldErrors.password && <span className="field__err">{fieldErrors.password}</span>}
            </label>

            {isRegister && (
              <>
                <label className={`field ${fieldErrors.confirm ? 'has-error' : ''}`}>
                  <span className="field__label mono">CONFIRM / 确认密码</span>
                  <input
                    type={showPassword ? 'text' : 'password'}
                    name="confirm"
                    value={confirm}
                    onChange={(event) => {
                      setConfirm(event.target.value);
                      clearFieldError('confirm');
                    }}
                    placeholder="再输入一次密码"
                    autoComplete="new-password"
                    maxLength={72}
                  />
                  {fieldErrors.confirm && <span className="field__err">{fieldErrors.confirm}</span>}
                </label>

                <label className={`field ${fieldErrors.inviteCode ? 'has-error' : ''}`}>
                  <span className="field__label mono">INVITE CODE / 邀请码</span>
                  <input
                    type="text"
                    name="inviteCode"
                    className="field__code"
                    value={inviteCode}
                    onChange={(event) => {
                      setInviteCode(event.target.value.toUpperCase());
                      clearFieldError('inviteCode');
                    }}
                    placeholder="AP-XXXX-XXXX"
                    autoComplete="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                    maxLength={32}
                  />
                  {fieldErrors.inviteCode ? (
                    <span className="field__err">{fieldErrors.inviteCode}</span>
                  ) : (
                    <span className="field__hint">每枚邀请码只能使用一次。没有邀请码？向已经玩起来的朋友要一枚。</span>
                  )}
                </label>
              </>
            )}

            <div className={`field field--captcha ${fieldErrors.captcha ? 'has-error' : ''}`}>
              <span className="field__label mono">HUMAN CHECK / 滑块拼图验证</span>
              <CaptchaSlider
                value={captcha}
                onChange={(next) => {
                  setCaptcha(next);
                  if (next) clearFieldError('captcha');
                }}
                resetSignal={resetSignal}
                disabled={submitting}
              />
              {fieldErrors.captcha && <span className="field__err">{fieldErrors.captcha}</span>}
            </div>

            <button type="submit" className="btn btn--peach auth-submit" disabled={submitting}>
              <span>{submitting ? (isRegister ? '正在创建账号…' : '正在登录…') : isRegister ? '注册并进入创作台' : '登录并进入创作台'}</span>
              <span className="btn__icon">
                {submitting ? <span className="auth-spinner" aria-hidden="true" /> : <ArrowUpRight width={18} height={18} />}
              </span>
            </button>
          </form>

          <p className="auth-switch">
            {isRegister ? '已经有账号了？' : '还没有账号？'}
            <Link to={switchHref} className="text-link">
              {isRegister ? '直接登录' : '用邀请码注册'}
              <ArrowRight width={15} height={15} />
            </Link>
          </p>

          {isRegister && (
            <div className="auth-invite-note">
              <span className="mono">HOW TO GET CREDITS</span>
              <p>
                小宠不接入在线支付：新朋友 {signupCredits} 积分；每成功邀请 1 位好友注册，邀请人再得{' '}
                {inviteReward} 积分；也可使用管理员发布的兑换码充值。首帧默认 {defaultFrameCredits} 积分、视频默认 {defaultVideoCredits} 积分，具体以创作台标价为准。
              </p>
            </div>
          )}
        </div>

        <p className="auth-main__foot mono">© 2026 ANIMAPET · 不接入在线支付</p>
      </main>
    </div>
  );
}

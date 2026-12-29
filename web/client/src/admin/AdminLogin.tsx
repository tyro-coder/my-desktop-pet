import { useEffect, useState, type FormEvent } from 'react';
import { CaptchaSlider, type CaptchaAnswer } from '../components/CaptchaSlider';
import { Lock } from '../components/Icons';
import { errorMessage, opsApi, type AdminInfo } from './adminApi';

interface AdminLoginProps {
  onLoggedIn: (admin: AdminInfo) => void;
}

export function AdminLogin({ onLoggedIn }: AdminLoginProps) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [captcha, setCaptcha] = useState<CaptchaAnswer | null>(null);
  const [resetSignal, setResetSignal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const previous = document.title;
    document.title = '运营台登录 · 小宠 Animapet';
    return () => {
      document.title = previous;
    };
  }, []);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    const name = username.trim();
    if (!name) {
      setError('请输入管理员账号');
      return;
    }
    if (!password) {
      setError('请输入密码');
      return;
    }
    if (!captcha) {
      setError('请先拖动滑块完成拼图验证');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await opsApi<{ admin: AdminInfo }>('/auth/login', {
        method: 'POST',
        body: {
          username: name,
          password,
          captchaToken: captcha.token,
        },
      });
      onLoggedIn(res.admin);
    } catch (err) {
      setError(errorMessage(err, '登录失败，请稍后再试'));
      // 服务端一次性消费验证码 token，失败后换一道新题
      setCaptcha(null);
      setResetSignal((n) => n + 1);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="admin-login">
      <div className="admin-login__glow" aria-hidden="true" />
      <div className="admin-login__card">
        <div className="admin-login__brand">
          <img src="/brand/logo.png" alt="" width={42} height={42} />
          <div>
            <strong className="serif">小宠运营台</strong>
            <em className="mono">OPS CONSOLE · ANIMAPET</em>
          </div>
        </div>

        <h1 className="serif">运营后台登录</h1>
        <p className="admin-login__sub">
          管理动作提示词与触发事件、测试生成、上下架动作、积分定价与用户积分。
        </p>

        {error && (
          <div className="admin-login__error" role="alert">
            <i aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        <form className="admin-login__form" onSubmit={handleSubmit} noValidate>
          <label className="admin-field">
            <span className="admin-field__label mono">ADMIN / 管理员账号</span>
            <input
              type="text"
              value={username}
              onChange={(event) => {
                setUsername(event.target.value);
                setError(null);
              }}
              placeholder="输入管理员账号"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              disabled={submitting}
              autoFocus
            />
          </label>

          <label className="admin-field">
            <span className="admin-field__label mono">PASSWORD / 密码</span>
            <input
              type="password"
              value={password}
              onChange={(event) => {
                setPassword(event.target.value);
                setError(null);
              }}
              placeholder="输入密码"
              autoComplete="current-password"
              disabled={submitting}
            />
          </label>

          <div className="admin-field">
            <span className="admin-field__label mono">SECURITY / 滑块拼图验证</span>
            <CaptchaSlider
              value={captcha}
              onChange={(next) => {
                setCaptcha(next);
                if (next) setError(null);
              }}
              resetSignal={resetSignal}
              disabled={submitting}
            />
          </div>

          <button type="submit" className="admin-submit" disabled={submitting}>
            {submitting ? (
              <>
                <span className="admin-submit__spinner" aria-hidden="true" />
                正在验证…
              </>
            ) : (
              <>
                <Lock width={17} height={17} />
                进入运营台
              </>
            )}
          </button>
        </form>

        <p className="admin-login__note mono">
          仅限授权运营人员 · 登录需完成滑块验证
        </p>
      </div>
    </div>
  );
}

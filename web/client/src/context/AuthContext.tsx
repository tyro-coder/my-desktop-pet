import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { api, ApiError, type AuthResponse, type PublicConfig, type User } from '../lib/api';

interface CaptchaInput {
  captchaToken: string;
}

interface RegisterInput extends CaptchaInput {
  username: string;
  password: string;
  inviteCode: string;
}

interface AuthContextValue {
  user: User | null;
  config: PublicConfig | null;
  loading: boolean;
  login: (username: string, password: string, captcha: CaptchaInput) => Promise<void>;
  register: (input: RegisterInput) => Promise<void>;
  logout: () => Promise<void>;
  refresh: () => Promise<User | null>;
  setCredits: (credits: number) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const refresh = useCallback(async (): Promise<User | null> => {
    try {
      const data = await api<AuthResponse>('/api/auth/me');
      if (mounted.current) {
        setUser(data.user);
        setConfig(data.config);
      }
      return data.user;
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        if (mounted.current) setUser(null);
        return null;
      }
      // 网络异常时保留当前状态；首次加载失败则视为未登录
      return null;
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const login = useCallback(async (username: string, password: string, captcha: CaptchaInput) => {
    const data = await api<AuthResponse>('/api/auth/login', {
      method: 'POST',
      body: { username, password, ...captcha },
    });
    setUser(data.user);
    setConfig(data.config);
  }, []);

  const register = useCallback(async (input: RegisterInput) => {
    const data = await api<AuthResponse>('/api/auth/register', {
      method: 'POST',
      body: input,
    });
    setUser(data.user);
    setConfig(data.config);
  }, []);

  const logout = useCallback(async () => {
    try {
      await api<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
    } finally {
      setUser(null);
    }
  }, []);

  const setCredits = useCallback((credits: number) => {
    setUser((prev) => (prev ? { ...prev, credits } : prev));
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({ user, config, loading, login, register, logout, refresh, setCredits }),
    [user, config, loading, login, register, logout, refresh, setCredits],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth 必须在 AuthProvider 内使用');
  return ctx;
}

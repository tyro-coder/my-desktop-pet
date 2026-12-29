import { lazy, Suspense } from 'react';
import { Route, Routes } from 'react-router-dom';
import Landing from './pages/Landing';
import AuthPage from './pages/AuthPage';
import StudioPage from './pages/Studio';
import NotFound from './pages/NotFound';

/** 隐藏运营台：独立懒加载分包，仅访问隐藏路由时才会下载对应代码与样式 */
const AdminApp = lazy(() => import('./admin/AdminApp'));

function AdminFallback() {
  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 12,
        background: '#f5efe4',
        color: '#62584b',
        fontFamily: '"Noto Sans SC", "PingFang SC", "Hiragino Sans GB", sans-serif',
        fontSize: 13.5,
      }}
    >
      <span
        aria-hidden="true"
        style={{
          width: 20,
          height: 20,
          borderRadius: '50%',
          border: '2px solid rgba(23,20,16,0.14)',
          borderTopColor: '#d8715e',
          animation: 'spinSlow 0.8s linear infinite',
        }}
      />
      正在载入运营台…
    </div>
  );
}

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Landing />} />
      <Route path="/login" element={<AuthPage mode="login" />} />
      <Route path="/register" element={<AuthPage mode="register" />} />
      <Route path="/studio" element={<StudioPage />} />
      <Route
        path="/ops-7k3m/*"
        element={
          <Suspense fallback={<AdminFallback />}>
            <AdminApp />
          </Suspense>
        }
      />
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}

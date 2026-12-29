import { useCallback, useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { App as AntdApp, ConfigProvider, Dropdown, Form, Input, Modal, Spin } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import {
  ApiOutlined,
  AppstoreOutlined,
  CloudDownloadOutlined,
  CloudSyncOutlined,
  DashboardOutlined,
  DownOutlined,
  ExportOutlined,
  GiftOutlined,
  KeyOutlined,
  LogoutOutlined,
  SettingOutlined,
  TagsOutlined,
  ThunderboltOutlined,
  TeamOutlined,
} from '@ant-design/icons';
import { api } from '../lib/api';
import { AdminLogin } from './AdminLogin';
import { OverviewPage } from './OverviewPage';
import { ActionsPage } from './ActionsPage';
import { AiConfigPage } from './AiConfigPage';
import { CreditsConfigPage } from './CreditsConfigPage';
import { SpeciesPage } from './SpeciesPage';
import { UsersPage } from './UsersPage';
import { InvitesPage } from './InvitesPage';
import { RedeemCodesPage } from './RedeemCodesPage';
import { ReleasesPage } from './ReleasesPage';
import { SystemUpdatePage } from './SystemUpdatePage';
import { errorMessage, opsApi, type AdminInfo } from './adminApi';
import '../styles/admin.css';

const NAV_ITEMS = [
  { to: '/ops-7k3m/overview', label: '数据概览', en: 'OVERVIEW', icon: <DashboardOutlined /> },
  { to: '/ops-7k3m/actions', label: '动作管理', en: 'ACTIONS', icon: <ThunderboltOutlined /> },
  { to: '/ops-7k3m/ai-config', label: '百炼', en: 'BAILIAN', icon: <ApiOutlined /> },
  { to: '/ops-7k3m/credits', label: '积分配置', en: 'CREDITS', icon: <SettingOutlined /> },
  { to: '/ops-7k3m/species', label: '物种', en: 'SPECIES', icon: <AppstoreOutlined /> },
  { to: '/ops-7k3m/users', label: '用户管理', en: 'USERS', icon: <TeamOutlined /> },
  { to: '/ops-7k3m/invites', label: '邀请码', en: 'INVITES', icon: <GiftOutlined /> },
  { to: '/ops-7k3m/redeem-codes', label: '兑换码', en: 'REDEEM', icon: <TagsOutlined /> },
  { to: '/ops-7k3m/releases', label: '下载', en: 'RELEASES', icon: <CloudDownloadOutlined /> },
  { to: '/ops-7k3m/update', label: '系统更新', en: 'DEPLOY', icon: <CloudSyncOutlined /> },
];

const PAGE_META: Record<string, { crumb: string; title: string; desc: string }> = {
  overview: {
    crumb: 'OVERVIEW',
    title: '数据概览',
    desc: '用户、积分、动作与生成任务的实时概况。',
  },
  actions: {
    crumb: 'ACTIONS',
    title: '动作管理',
    desc: '维护动作中文提示词与默认绑定事件，设置首帧 / 视频积分价格，并可在页内实际测试生成。',
  },
  'ai-config': {
    crumb: 'BAILIAN',
    title: '百炼与公共提示词',
    desc: '配置阿里云百炼模型参数、与物种无关的统一视频公共约束和公共负面提示词；物种公共提示词在「物种」页面维护。',
  },
  credits: {
    crumb: 'CREDITS',
    title: '积分配置',
    desc: '统一配置图片 / 首帧与视频的默认积分、注册赠送、邀请奖励和每人邀请码额度，并同步到动作与前台展示。',
  },
  species: {
    crumb: 'SPECIES',
    title: '宠物物种',
    desc: '管理 C 端宠物物种选项：后台新增后自动出现在创作台，C 端仅用文字展示物种名称。',
  },
  users: {
    crumb: 'USERS',
    title: '用户管理',
    desc: '检索用户、查看宠物与积分流水、调整积分或封禁账号。',
  },
  invites: {
    crumb: 'INVITES',
    title: '邀请码',
    desc: '查看全部邀请码的归属与使用情况，按需生成系统邀请码。',
  },
  'redeem-codes': {
    crumb: 'REDEEM CODES',
    title: '兑换码管理',
    desc: '生成并发布积分兑换码，查看每一枚兑换码的发布状态与兑换用户记录。',
  },
  releases: {
    crumb: 'RELEASES',
    title: '下载与版本',
    desc: '管理 Mac 与 Windows 桌面端的下载链接和当前发布版本，保留历史版本并支持随时回滚。',
  },
  update: {
    crumb: 'DEPLOY',
    title: '系统更新',
    desc: '在页面检查远程 Git 更新并一键拉取代码、自动备份、重新构建并重启线上容器。',
  },
};

function ChangePasswordModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { message } = AntdApp.useApp();
  const [form] = Form.useForm<{ currentPassword: string; newPassword: string; confirm: string }>();
  const [saving, setSaving] = useState(false);

  const handleOk = async () => {
    if (saving) return;
    let values: { currentPassword: string; newPassword: string; confirm: string };
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    setSaving(true);
    try {
      await opsApi('/auth/change-password', {
        method: 'POST',
        body: { currentPassword: values.currentPassword, newPassword: values.newPassword },
      });
      message.success('管理员密码已更新，下次登录请使用新密码');
      form.resetFields();
      onClose();
    } catch (err) {
      message.error(errorMessage(err, '密码修改失败'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title="修改管理员密码"
      okText="保存新密码"
      cancelText="取消"
      confirmLoading={saving}
      onOk={() => void handleOk()}
      onCancel={() => {
        if (!saving) {
          form.resetFields();
          onClose();
        }
      }}
      destroyOnHidden
      width={440}
    >
      <p className="admin-modal-note">修改后立即生效；当前会话保持登录。请妥善保管新密码。</p>
      <Form form={form} layout="vertical" requiredMark={false} style={{ marginTop: 14 }}>
        <Form.Item
          name="currentPassword"
          label="当前密码"
          rules={[{ required: true, message: '请输入当前密码' }]}
        >
          <Input.Password autoComplete="current-password" placeholder="输入当前密码" />
        </Form.Item>
        <Form.Item
          name="newPassword"
          label="新密码"
          rules={[
            { required: true, message: '请输入新密码' },
            { min: 8, message: '新密码至少 8 位' },
            { max: 64, message: '新密码最多 64 位' },
          ]}
        >
          <Input.Password autoComplete="new-password" placeholder="至少 8 位，建议混合字母与数字" />
        </Form.Item>
        <Form.Item
          name="confirm"
          label="确认新密码"
          dependencies={['newPassword']}
          rules={[
            { required: true, message: '请再次输入新密码' },
            ({ getFieldValue }) => ({
              validator(_, value) {
                if (!value || getFieldValue('newPassword') === value) return Promise.resolve();
                return Promise.reject(new Error('两次输入的新密码不一致'));
              },
            }),
          ]}
        >
          <Input.Password autoComplete="new-password" placeholder="再输入一次新密码" />
        </Form.Item>
      </Form>
    </Modal>
  );
}

function AdminShell({
  admin,
  onLogout,
  onUnauthorized,
}: {
  admin: AdminInfo;
  onLogout: () => void;
  onUnauthorized: () => void;
}) {
  const { message } = AntdApp.useApp();
  const location = useLocation();
  const segment = location.pathname.split('/')[2] ?? 'overview';
  const meta = PAGE_META[segment] ?? PAGE_META.overview;
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    const previous = document.title;
    document.title = `${meta.title} · 运营台 · 小宠 Animapet`;
    return () => {
      document.title = previous;
    };
  }, [meta.title]);

  const handleLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await api<{ ok: boolean }>('/api/ops-7k3m/auth/logout', { method: 'POST' });
    } catch {
      // 即使请求失败也回到登录页
    } finally {
      setLoggingOut(false);
      onLogout();
    }
  };

  return (
    <div className="admin-layout">
      <aside className="admin-side">
        <a href="/ops-7k3m/overview" className="admin-side__brand">
          <img src="/brand/logo.png" alt="" width={38} height={38} />
          <span>
            <strong className="serif">小宠运营台</strong>
            <em className="mono">OPS CONSOLE</em>
          </span>
        </a>

        <nav className="admin-nav" aria-label="后台导航">
          {NAV_ITEMS.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              className={({ isActive }) => `admin-nav__item ${isActive ? 'is-active' : ''}`}
            >
              <span className="admin-nav__icon">{item.icon}</span>
              <span className="admin-nav__text">
                <strong>{item.label}</strong>
                <em className="mono">{item.en}</em>
              </span>
            </NavLink>
          ))}
        </nav>

        <div className="admin-side__spacer" />

        <div className="admin-side__demo">
          <span className="mono">
            <i aria-hidden="true" />
            BAILIAN LIVE
          </span>
          <p>已接入百炼：用户生成与后台测试均使用「百炼」页面保存的模型与 API Key 实际调用。</p>
        </div>

        <div className="admin-side__account">
          <span className="admin-side__avatar serif" aria-hidden="true">
            {admin.username.slice(0, 1).toUpperCase()}
          </span>
          <div>
            <strong>{admin.username}</strong>
            <em className="mono">ADMINISTRATOR</em>
          </div>
        </div>
      </aside>

      <div className="admin-main">
        <header className="admin-header">
          <div className="admin-header__title">
            <span className="mono admin-header__crumb">OPS-7K3M / {meta.crumb}</span>
            <h1 className="serif">{meta.title}</h1>
            <p>{meta.desc}</p>
          </div>

          <div className="admin-header__actions">
            <a href="/" target="_blank" rel="noreferrer" className="admin-link-btn">
              <ExportOutlined />
              <span>打开前台</span>
            </a>
            <Dropdown
              trigger={['click']}
              menu={{
                items: [
                  { key: 'password', label: '修改密码', icon: <KeyOutlined /> },
                  { type: 'divider' },
                  { key: 'logout', label: '退出登录', icon: <LogoutOutlined />, danger: true },
                ],
                onClick: ({ key }) => {
                  if (key === 'password') setPasswordOpen(true);
                  if (key === 'logout') {
                    if (loggingOut) return;
                    void handleLogout().then(() => message.success('已退出运营台'));
                  }
                },
              }}
            >
              <button type="button" className="admin-user-btn">
                <span className="admin-user-btn__avatar serif">{admin.username.slice(0, 1).toUpperCase()}</span>
                <span className="admin-user-btn__name">{admin.username}</span>
                <DownOutlined style={{ fontSize: 10 }} />
              </button>
            </Dropdown>
          </div>
        </header>

        <main className="admin-content">
          <Routes>
            <Route index element={<Navigate to="overview" replace />} />
            <Route path="overview" element={<OverviewPage onUnauthorized={onUnauthorized} />} />
            <Route path="actions" element={<ActionsPage onUnauthorized={onUnauthorized} />} />
            <Route path="ai-config" element={<AiConfigPage onUnauthorized={onUnauthorized} />} />
            <Route path="credits" element={<CreditsConfigPage onUnauthorized={onUnauthorized} />} />
            <Route path="species" element={<SpeciesPage onUnauthorized={onUnauthorized} />} />
            <Route path="users" element={<UsersPage onUnauthorized={onUnauthorized} />} />
            <Route path="invites" element={<InvitesPage onUnauthorized={onUnauthorized} />} />
            <Route path="redeem-codes" element={<RedeemCodesPage onUnauthorized={onUnauthorized} />} />
            <Route path="releases" element={<ReleasesPage onUnauthorized={onUnauthorized} />} />
            <Route path="update" element={<SystemUpdatePage onUnauthorized={onUnauthorized} />} />
            <Route path="*" element={<Navigate to="overview" replace />} />
          </Routes>
        </main>
      </div>

      <ChangePasswordModal open={passwordOpen} onClose={() => setPasswordOpen(false)} />
    </div>
  );
}

function AdminRoot() {
  const [admin, setAdmin] = useState<AdminInfo | null>(null);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    let cancelled = false;
    opsApi<{ admin: AdminInfo }>('/auth/me')
      .then((res) => {
        if (!cancelled) setAdmin(res.admin);
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setChecking(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleLoggedIn = useCallback((next: AdminInfo) => setAdmin(next), []);
  const handleLogout = useCallback(() => setAdmin(null), []);
  const handleUnauthorized = useCallback(() => setAdmin(null), []);

  if (checking) {
    return (
      <div className="admin-boot">
        <Spin size="large" />
        <span>正在校验运营台会话…</span>
      </div>
    );
  }

  if (!admin) return <AdminLogin onLoggedIn={handleLoggedIn} />;

  return <AdminShell admin={admin} onLogout={handleLogout} onUnauthorized={handleUnauthorized} />;
}

const adminTheme = {
  token: {
    colorPrimary: '#d8715e',
    colorInfo: '#d8715e',
    colorSuccess: '#2f6b55',
    colorWarning: '#b9772c',
    colorError: '#b5472f',
    colorBgLayout: '#f5efe4',
    colorBgContainer: '#fcf9f3',
    colorBgElevated: '#fffdf9',
    colorBorder: 'rgba(23, 20, 16, 0.16)',
    colorBorderSecondary: 'rgba(23, 20, 16, 0.08)',
    colorText: '#171410',
    colorTextSecondary: '#62584b',
    colorTextTertiary: '#8b8071',
    colorTextQuaternary: '#a89d8e',
    borderRadius: 10,
    borderRadiusLG: 16,
    borderRadiusSM: 8,
    fontFamily:
      '"Noto Sans SC", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
    fontSize: 13.5,
    controlHeight: 38,
    boxShadowSecondary: '0 24px 60px -30px rgba(60, 38, 18, 0.35)',
  },
  components: {
    Button: { fontWeight: 500, primaryShadow: 'none', defaultShadow: 'none' },
    Table: {
      headerBg: '#f0e8da',
      headerColor: '#62584b',
      headerSplitColor: 'transparent',
      rowHoverBg: '#f5efe4',
      borderColor: 'rgba(23, 20, 16, 0.08)',
      cellPaddingBlock: 12,
      cellPaddingInline: 14,
    },
    Modal: { contentBg: '#fcf9f3', headerBg: 'transparent', titleFontSize: 18 },
    Drawer: { colorBgElevated: '#fcf9f3' },
    Segmented: { itemSelectedBg: '#171410', itemSelectedColor: '#f5efe4', trackBg: '#ece3d4' },
    Input: { activeShadow: '0 0 0 3px rgba(245, 161, 143, 0.3)' },
    Select: { optionSelectedBg: '#f8dfd2' },
    Tabs: { inkBarColor: '#d8715e', itemSelectedColor: '#171410', itemHoverColor: '#d8715e' },
    Tooltip: { colorBgSpotlight: '#171410' },
  },
};

export default function AdminApp() {
  return (
    <ConfigProvider theme={adminTheme} locale={zhCN}>
      <AntdApp>
        <AdminRoot />
      </AntdApp>
    </ConfigProvider>
  );
}

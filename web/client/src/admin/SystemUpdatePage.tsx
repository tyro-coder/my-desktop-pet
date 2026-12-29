import { useCallback, useEffect, useRef, useState } from 'react';
import {
  App as AntdApp,
  Button,
  Modal,
  Skeleton,
  Switch,
  Tag,
  Tooltip,
} from 'antd';
import {
  CloudSyncOutlined,
  HistoryOutlined,
  ReloadOutlined,
  RocketOutlined,
} from '@ant-design/icons';
import { formatDateTime } from '../lib/api';
import { errorMessage, isUnauthorized, opsApi } from './adminApi';

interface UpdateTask {
  id: string | null;
  status: 'never' | 'running' | 'success' | 'failed';
  startedAt: string | null;
  finishedAt: string | null;
  exitCode: number | null;
  backup: boolean;
  log: string;
  logFile?: string;
}

interface UpdateStatus {
  installed: boolean;
  message?: string;
  setupCommand?: string;
  repoDir?: string;
  withTls?: boolean;
  serverTime?: string;
  branch?: string | null;
  commit?: string | null;
  commitShort?: string | null;
  commitSubject?: string | null;
  commitDate?: string | null;
  upstream?: string | null;
  ahead?: number;
  behind?: number;
  dirty?: boolean;
  gitError?: string | null;
  checkedAt?: string;
  remoteCommits?: string[];
  lastUpdate?: UpdateTask;
}

const LOG_STATUS_LABEL: Record<UpdateTask['status'], string> = {
  never: '尚未更新',
  running: '更新中',
  success: '更新成功',
  failed: '更新失败',
};

const LOG_STATUS_COLOR: Record<UpdateTask['status'], string> = {
  never: 'default',
  running: 'processing',
  success: 'success',
  failed: 'error',
};

function formatTime(value?: string | null): string {
  if (!value) return '—';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return formatDateTime(parsed.toISOString());
}

export function SystemUpdatePage({ onUnauthorized }: { onUnauthorized: () => void }) {
  const { message } = AntdApp.useApp();
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [checking, setChecking] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [backup, setBackup] = useState(true);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const autoReloadRef = useRef(false);

  const load = useCallback(
    async (silent = false) => {
      if (silent) setRefreshing(true);
      else setLoading(true);
      try {
        const res = await opsApi<UpdateStatus>('/system/update');
        setStatus(res);
        setError(null);
        return res;
      } catch (err) {
        if (isUnauthorized(err)) {
          onUnauthorized();
          return null;
        }
        const msg = errorMessage(err, '系统更新状态加载失败');
        setError(msg);
        if (silent) message.error(msg);
        return null;
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [message, onUnauthorized],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const running = Boolean(status?.installed && status.lastUpdate?.status === 'running');

  // 更新进行中：轮询宿主机更新服务；app 容器重建期间请求失败不报错，继续等待新容器就绪
  useEffect(() => {
    if (!running) return;
    let cancelled = false;
    let timer: number | undefined;

    const poll = async () => {
      try {
        const res = await opsApi<UpdateStatus>('/system/update');
        if (cancelled) return;
        setStatus(res);
        setReconnecting(false);
        setError(null);
        const nextStatus = res.lastUpdate?.status;
        if (nextStatus === 'success') {
          message.success('更新完成，正在刷新页面加载新版本…');
          if (autoReloadRef.current) {
            window.setTimeout(() => window.location.reload(), 1500);
          }
          return;
        }
        if (nextStatus === 'failed') {
          message.error('更新失败，请查看下方更新日志');
          return;
        }
        timer = window.setTimeout(poll, 2000);
      } catch (err) {
        if (cancelled) return;
        if (isUnauthorized(err)) {
          onUnauthorized();
          return;
        }
        setReconnecting(true);
        timer = window.setTimeout(poll, 2500);
      }
    };

    timer = window.setTimeout(poll, 1500);
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [running, message, onUnauthorized]);

  const handleCheck = async () => {
    if (checking || running) return;
    setChecking(true);
    try {
      const res = await opsApi<UpdateStatus>('/system/update/check', { method: 'POST' });
      setStatus(res);
      setError(null);
      if (res.dirty) {
        message.warning('已检查远程版本：服务器工作区存在未提交修改，自动更新可能失败，请先处理');
      } else if ((res.behind ?? 0) > 0) {
        message.info(`发现 ${res.behind} 个新提交，可以点击「立即更新」`);
      } else if ((res.ahead ?? 0) > 0) {
        message.info(`本地领先远程 ${res.ahead} 个提交，当前无需更新`);
      } else {
        message.success('当前已是最新版本');
      }
    } catch (err) {
      if (isUnauthorized(err)) {
        onUnauthorized();
        return;
      }
      message.error(errorMessage(err, '检查更新失败'));
    } finally {
      setChecking(false);
    }
  };

  const handleStartUpdate = async () => {
    if (starting || running) return;
    setStarting(true);
    try {
      const res = await opsApi<UpdateStatus>('/system/update/run', {
        method: 'POST',
        body: { backup },
      });
      autoReloadRef.current = true;
      setStatus(res);
      setError(null);
      setConfirmOpen(false);
      message.success('更新任务已启动：正在拉取代码并重建容器，期间服务会短暂中断…');
    } catch (err) {
      if (isUnauthorized(err)) {
        onUnauthorized();
        return;
      }
      message.error(errorMessage(err, '启动更新失败'));
    } finally {
      setStarting(false);
    }
  };

  if (loading && !status) {
    return (
      <div className="admin-card">
        <Skeleton active paragraph={{ rows: 8 }} />
      </div>
    );
  }

  if (error && !status) {
    return (
      <div className="admin-card admin-error-card">
        <strong>系统更新状态暂时没有加载出来</strong>
        <p>{error}</p>
        <Button type="primary" onClick={() => void load()}>
          重新加载
        </Button>
      </div>
    );
  }

  if (!status) return null;

  if (!status.installed) {
    return (
      <div className="admin-update">
        <div className="admin-update-banner">
          <span className="admin-update-banner__icon" aria-hidden="true">
            <CloudSyncOutlined />
          </span>
          <div>
            <span className="mono">WEB DEPLOY · 网页一键更新</span>
            <p>
              更新服务尚未安装或未启动。安装后即可在本页面点击「检查更新」与「立即更新」，
              自动完成 <code>git pull</code>、数据库备份、重新构建并重启容器，无需再 SSH 手动执行更新脚本。
            </p>
          </div>
        </div>

        <div className="admin-card">
          <div className="admin-card__head">
            <div>
              <span className="mono admin-card__eyebrow">INSTALL UPDATER · 安装更新服务</span>
              <h2 className="serif">在服务器执行一次安装脚本</h2>
            </div>
            <Button icon={<ReloadOutlined />} loading={refreshing} onClick={() => void load(true)}>
              刷新状态
            </Button>
          </div>
          <p className="admin-modal-note">
            请使用部署用户（例如 <code>ubuntu</code>，不要使用 <code>sudo</code> / root）登录服务器，
            进入项目目录 <code>web/</code> 后执行：
          </p>
          <pre className="admin-update-command">./deploy/install-updater.sh</pre>
          <p className="admin-modal-note" style={{ marginTop: 12 }}>
            脚本会安装宿主机 systemd 更新服务、生成随机令牌并写入 <code>.env.prod</code>、重新创建 app 容器应用挂载。
            完成后点击右上角「刷新状态」即可使用。首次启用前请确认当前代码已是包含「系统更新」页面的版本：
          </p>
          <pre className="admin-update-command">
            {'PULL_GIT=1 BACKUP_BEFORE_UPDATE=1 ./deploy/update.sh\n# 使用内置 Caddy 时：\nWITH_TLS=1 PULL_GIT=1 BACKUP_BEFORE_UPDATE=1 ./deploy/update.sh'}
          </pre>
          {status.message && <p className="admin-update-hint">{status.message}</p>}
        </div>
      </div>
    );
  }

  const lastUpdate = status.lastUpdate ?? {
    id: null,
    status: 'never' as const,
    startedAt: null,
    finishedAt: null,
    exitCode: null,
    backup: true,
    log: '',
  };
  const behind = status.behind ?? 0;
  const ahead = status.ahead ?? 0;
  const checked = Boolean(status.checkedAt);

  return (
    <div className="admin-update">
      <div className="admin-update-banner">
        <span className="admin-update-banner__icon" aria-hidden="true">
          <CloudSyncOutlined />
        </span>
        <div>
          <span className="mono">WEB DEPLOY · 网页一键更新</span>
          <p>
            「立即更新」会由宿主机更新服务执行 <code>git pull --ff-only</code>（可选备份数据库与 uploads）→
            <code>docker compose up -d --build</code> → 等待健康检查。更新期间 app 容器会短暂重启，
            页面会自动重连并在完成后刷新。
          </p>
        </div>
      </div>

      {reconnecting && (
        <div className="admin-alert admin-update-reconnect">
          服务正在重建或重启，页面会自动重试连接，请稍候…
        </div>
      )}

      <div className="admin-card">
        <div className="admin-card__head">
          <div>
            <span className="mono admin-card__eyebrow">CURRENT VERSION · 当前部署</span>
            <h2 className="serif">服务器代码版本</h2>
          </div>
          <div className="admin-toolbar__right">
            <Button icon={<ReloadOutlined />} loading={refreshing} disabled={running} onClick={() => void load(true)}>
              刷新状态
            </Button>
          </div>
        </div>

        {status.gitError && (
          <div className="admin-alert admin-alert--error" style={{ marginBottom: 12 }}>
            Git 状态读取失败：{status.gitError}
          </div>
        )}
        {status.dirty && (
          <div className="admin-alert admin-update-warn" style={{ marginBottom: 12 }}>
            服务器工作区存在未提交的文件修改。自动更新执行 <code>git pull --ff-only</code> 可能失败，
            建议先登录服务器确认并清理后再更新。
          </div>
        )}

        <div className="admin-update-info">
          <div className="admin-update-field">
            <span className="mono">BRANCH · 当前分支</span>
            <strong className="mono">{status.branch || '—'}</strong>
            <small>远程跟踪：{status.upstream || '未设置上游分支'}</small>
          </div>
          <div className="admin-update-field">
            <span className="mono">COMMIT · 当前版本</span>
            <strong>
              <span className="mono">{status.commitShort || '—'}</span>
              {status.commitSubject ? ` · ${status.commitSubject}` : ''}
            </strong>
            <small>提交时间：{formatTime(status.commitDate)}</small>
          </div>
          <div className="admin-update-field">
            <span className="mono">DEPLOY MODE · 更新模式</span>
            <strong>{status.withTls ? 'app + mysql + 内置 Caddy' : 'app + mysql（不启用内置 Caddy）'}</strong>
            <small>更新时自动使用对应 Compose profile</small>
          </div>
          <div className="admin-update-field">
            <span className="mono">REPO DIR · 服务器目录</span>
            <strong className="mono">{status.repoDir || '—'}</strong>
            <small>更新服务时间：{formatTime(status.serverTime)}</small>
          </div>
        </div>
      </div>

      <div className="admin-card">
        <div className="admin-card__head">
          <div>
            <span className="mono admin-card__eyebrow">UPDATE · 检查与更新</span>
            <h2 className="serif">拉取最新版本</h2>
          </div>
          <div className="admin-toolbar__right">
            {checked && (
              <Tag color={behind > 0 ? 'volcano' : 'green'} bordered={false}>
                {behind > 0
                  ? `落后远程 ${behind} 个提交`
                  : ahead > 0
                    ? `本地领先 ${ahead} 个提交`
                    : '已是最新版本'}
              </Tag>
            )}
            <Tag color={running ? 'processing' : LOG_STATUS_COLOR[lastUpdate.status]} bordered={false}>
              {LOG_STATUS_LABEL[lastUpdate.status]}
            </Tag>
          </div>
        </div>

        <p className="admin-modal-note">
          「检查更新」只执行 <code>git fetch --prune</code> 并比较本地与远程差异，不会修改线上服务；
          「立即更新」会对当前分支执行 <code>git pull --ff-only</code>，无法快进时会在日志中报错并中止。
          建议每次更新前保持「自动备份」开启。
        </p>

        {checked && (status.remoteCommits?.length ?? 0) > 0 && (
          <div className="admin-update-commits">
            <span className="mono">REMOTE COMMITS · 可更新提交</span>
            <ul>
              {status.remoteCommits!.map((line) => (
                <li key={line} className="mono">
                  {line}
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="admin-update-actions">
          <Button
            icon={<CloudSyncOutlined />}
            loading={checking}
            disabled={running || starting}
            onClick={() => void handleCheck()}
          >
            检查更新
          </Button>
          <Tooltip title="开启后，更新前会执行 deploy/backup.sh 备份 MySQL 与 uploads 到 backups/ 目录">
            <span className="admin-update-switch">
              <Switch
                size="small"
                checked={backup}
                disabled={running || starting}
                onChange={setBackup}
                aria-label="更新前自动备份"
              />
              <span>更新前自动备份</span>
            </span>
          </Tooltip>
          <Button
            type="primary"
            danger
            icon={<RocketOutlined />}
            loading={starting || running}
            disabled={checking}
            onClick={() => setConfirmOpen(true)}
          >
            {running ? '更新中…' : '立即更新'}
          </Button>
          {checked && <span className="admin-updated">检查时间：{formatTime(status.checkedAt)}</span>}
        </div>
      </div>

      <div className="admin-card">
        <div className="admin-card__head">
          <div>
            <span className="mono admin-card__eyebrow">LAST UPDATE · 最近一次更新</span>
            <h2 className="serif">更新状态与日志</h2>
          </div>
          <Tag color={running ? 'processing' : LOG_STATUS_COLOR[lastUpdate.status]} bordered={false}>
            {running ? '更新中…' : LOG_STATUS_LABEL[lastUpdate.status]}
          </Tag>
        </div>

        <div className="admin-update-meta">
          <span>
            <HistoryOutlined /> 开始时间：{formatTime(lastUpdate.startedAt)}
          </span>
          <span>结束时间：{formatTime(lastUpdate.finishedAt)}</span>
          <span>退出码：{lastUpdate.exitCode === null || lastUpdate.exitCode === undefined ? '—' : lastUpdate.exitCode}</span>
          <span>更新前备份：{lastUpdate.backup ? '是' : '否'}</span>
        </div>

        {lastUpdate.status === 'never' && (
          <div className="admin-empty-line" style={{ marginTop: 12 }}>
            还没有通过页面的更新记录；更新完成后会在此显示状态与日志尾部。
          </div>
        )}

        {lastUpdate.log && (
          <pre className="admin-update-log" aria-label="更新日志">
            {lastUpdate.log}
          </pre>
        )}
        {lastUpdate.logFile && (
          <p className="admin-update-hint">完整日志文件：服务器上的 {lastUpdate.logFile}</p>
        )}
      </div>

      <Modal
        open={confirmOpen}
        title="确认立即更新线上项目？"
        okText="确认更新"
        cancelText="取消"
        okButtonProps={{ danger: true, loading: starting }}
        onOk={() => void handleStartUpdate()}
        onCancel={() => {
          if (!starting) setConfirmOpen(false);
        }}
        destroyOnHidden
      >
        <p className="admin-modal-note">
          将立即在服务器执行 <code>git pull --ff-only</code>，{backup ? '先备份 MySQL 与 uploads，' : ''}
          然后重新构建镜像并重启 app 容器。更新期间网站与接口会短暂不可用（通常几十秒到几分钟），
          正在进行的生成任务可能被中断并自动恢复轮询。更新失败时日志会保留在本页。
        </p>
      </Modal>
    </div>
  );
}

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  App as AntdApp,
  Button,
  Input,
  InputNumber,
  Modal,
  Segmented,
  Skeleton,
  Table,
  Tag,
  Tooltip,
} from 'antd';
import {
  CheckOutlined,
  CopyOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import { copyText, formatDateTime } from '../lib/api';
import {
  errorMessage,
  isUnauthorized,
  opsApi,
  type AdminInviteItem,
  type InvitesListResponse,
} from './adminApi';

type StatusFilter = 'all' | 'unused' | 'used' | 'system' | 'user';

/* -------------------------------------------------------------------------- */
/* 生成系统邀请码弹窗                                                           */
/* -------------------------------------------------------------------------- */

function GenerateInvitesModal({
  onClose,
  onGenerated,
  onUnauthorized,
}: {
  onClose: () => void;
  onGenerated: () => void;
  onUnauthorized: () => void;
}) {
  const { message } = AntdApp.useApp();
  const [count, setCount] = useState<number | null>(3);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ id: number; code: string; createdAt: string }[]>([]);
  const [copied, setCopied] = useState<string | null>(null);

  const validCount =
    typeof count === 'number' && Number.isInteger(count) && count >= 1 && count <= 20;

  const handleGenerate = async () => {
    if (submitting) return;
    if (!validCount) {
      setError('生成数量需为 1–20 的整数');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await opsApi<{ codes: { id: number; code: string; createdAt: string }[] }>(
        '/invites',
        { method: 'POST', body: { count } },
      );
      setCreated(res.codes);
      message.success(`已生成 ${res.codes.length} 个系统邀请码`);
      onGenerated();
    } catch (err) {
      if (isUnauthorized(err)) {
        onUnauthorized();
        return;
      }
      setError(errorMessage(err, '生成邀请码失败，请稍后再试'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopy = async (code: string) => {
    const ok = await copyText(code);
    if (!ok) {
      message.error('复制失败，请手动选中文字复制');
      return;
    }
    setCopied(code);
    window.setTimeout(() => setCopied((current) => (current === code ? null : current)), 1800);
    message.success(`已复制 ${code}`);
  };

  return (
    <Modal
      open
      width={520}
      title={created.length > 0 ? '系统邀请码已生成' : '生成系统邀请码'}
      onCancel={() => {
        if (!submitting) onClose();
      }}
      maskClosable={!submitting}
      footer={
        created.length > 0
          ? [
              <Button key="again" onClick={() => setCreated([])}>
                继续生成
              </Button>,
              <Button key="done" type="primary" onClick={onClose}>
                完成
              </Button>,
            ]
          : [
              <Button key="cancel" onClick={onClose} disabled={submitting}>
                取消
              </Button>,
              <Button
                key="create"
                type="primary"
                icon={<PlusOutlined />}
                loading={submitting}
                disabled={!validCount}
                onClick={() => void handleGenerate()}
              >
                生成 {validCount ? count : 0} 个邀请码
              </Button>,
            ]
      }
    >
      {created.length === 0 ? (
        <>
          <p className="admin-modal-note">
            系统邀请码由运营直接生成，不属于任何用户的邀请名额，不计入邀请奖励。生成后可在注册页直接使用，每枚仅能使用一次。
          </p>
          <div className="admin-adjust-form" style={{ marginTop: 16 }}>
            {error && <div className="admin-alert admin-alert--error">{error}</div>}
            <div className="admin-adjust-field">
              <span className="admin-adjust-field__label">生成数量（1–20 个）</span>
              <InputNumber
                min={1}
                max={20}
                precision={0}
                value={count}
                onChange={(value) => {
                  setCount(typeof value === 'number' ? value : null);
                  setError(null);
                }}
                style={{ width: '100%' }}
                placeholder="输入生成数量"
                autoFocus
              />
            </div>
            <p className="admin-modal-note" style={{ margin: 0 }}>
              新用户使用邀请码注册后获得注册积分；若使用的是用户生成的邀请码，邀请人还会获得邀请奖励积分。
            </p>
          </div>
        </>
      ) : (
        <div className="admin-created-codes">
          <p className="admin-modal-note">
            以下 {created.length} 个系统邀请码已入库，可点击复制发给新用户，或让用户自行使用。
          </p>
          <ul className="admin-created-codes__list">
            {created.map((item) => (
              <li key={item.id}>
                <span className="mono">{item.code}</span>
                <Button
                  size="small"
                  type={copied === item.code ? 'primary' : 'default'}
                  icon={copied === item.code ? <CheckOutlined /> : <CopyOutlined />}
                  onClick={() => void handleCopy(item.code)}
                >
                  {copied === item.code ? '已复制' : '复制'}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Modal>
  );
}

/* -------------------------------------------------------------------------- */
/* 邀请码页                                                                    */
/* -------------------------------------------------------------------------- */

export function InvitesPage({ onUnauthorized }: { onUnauthorized: () => void }) {
  const { message } = AntdApp.useApp();
  const [data, setData] = useState<InvitesListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [keyword, setKeyword] = useState('');
  const [generateOpen, setGenerateOpen] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

  const load = useCallback(
    async (silent = false) => {
      if (silent) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const res = await opsApi<InvitesListResponse>('/invites');
        setData(res);
      } catch (err) {
        if (isUnauthorized(err)) {
          onUnauthorized();
          return;
        }
        const msg = errorMessage(err, '邀请码列表加载失败');
        setError(msg);
        if (silent) message.error(msg);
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

  const handleCopy = async (code: string) => {
    const ok = await copyText(code);
    if (!ok) {
      message.error('复制失败，请手动选中文字复制');
      return;
    }
    setCopied(code);
    window.setTimeout(() => setCopied((current) => (current === code ? null : current)), 1800);
    message.success(`已复制 ${code}`);
  };

  const filtered = useMemo(() => {
    const list = data?.items ?? [];
    const kw = keyword.trim().toLowerCase();
    return list.filter((item) => {
      if (statusFilter === 'used' && item.status !== 'used') return false;
      if (statusFilter === 'unused' && item.status !== 'unused') return false;
      if (statusFilter === 'system' && item.createdBy !== 'admin') return false;
      if (statusFilter === 'user' && item.createdBy !== 'user') return false;
      if (kw) {
        const haystack = `${item.code} ${item.owner ?? ''} ${item.usedBy ?? ''}`.toLowerCase();
        if (!haystack.includes(kw)) return false;
      }
      return true;
    });
  }, [data, statusFilter, keyword]);

  if (loading && !data) {
    return (
      <div className="admin-card">
        <Skeleton active paragraph={{ rows: 8 }} />
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="admin-card admin-error-card">
        <strong>邀请码列表暂时没有加载出来</strong>
        <p>{error}</p>
        <Button type="primary" onClick={() => void load()}>
          重新加载
        </Button>
      </div>
    );
  }

  const summary = data?.summary;

  return (
    <div className="admin-invites">
      {summary && (
        <div className="admin-invites__summary">
          <div className="admin-invites__stats">
            <div className="admin-invite-stat admin-invite-stat--ink">
              <span className="mono">TOTAL / 邀请码总数</span>
              <strong className="serif">{summary.total}</strong>
              <em>包含系统与用户生成</em>
            </div>
            <div className="admin-invite-stat">
              <span className="mono">USED / 已使用</span>
              <strong className="serif">{summary.used}</strong>
              <em>已完成注册绑定</em>
            </div>
            <div className="admin-invite-stat">
              <span className="mono">UNUSED / 未使用</span>
              <strong className="serif">{summary.unused}</strong>
              <em>其中系统未用 {summary.unusedSystem} 个</em>
            </div>
          </div>
          <div className="admin-invites__rules">
            <span className="mono">INVITE RULES · 邀请规则</span>
            <p>
              每位用户最多生成 <b>{summary.quotaPerUser}</b> 个邀请码（一次性使用）；每成功邀请 1 位新用户注册，邀请人获得{' '}
              <b>+{summary.rewardPerInvite}</b> 积分；邀请码没有有效期限制。
            </p>
          </div>
        </div>
      )}

      <div className="admin-toolbar">
        <div className="admin-toolbar__filters">
          <Segmented
            value={statusFilter}
            onChange={(value) => setStatusFilter(value as StatusFilter)}
            options={[
              { label: '全部', value: 'all' },
              { label: '未使用', value: 'unused' },
              { label: '已使用', value: 'used' },
              { label: '用户生成', value: 'user' },
              { label: '系统生成', value: 'system' },
            ]}
          />
          <Input
            allowClear
            prefix={<SearchOutlined style={{ color: '#8b8071' }} />}
            placeholder="搜索邀请码 / 用户名"
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            style={{ width: 240 }}
          />
        </div>
        <div className="admin-toolbar__right">
          <Button icon={<ReloadOutlined />} loading={refreshing} onClick={() => void load(true)}>
            刷新
          </Button>
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setGenerateOpen(true)}>
            生成系统邀请码
          </Button>
        </div>
      </div>

      <div className="admin-card admin-card--table">
        <Table<AdminInviteItem>
          rowKey="id"
          size="middle"
          dataSource={filtered}
          scroll={{ x: 900 }}
          pagination={{
            pageSize: 12,
            showSizeChanger: false,
            showTotal: (total) => `共 ${total} 枚邀请码`,
          }}
          locale={{ emptyText: '没有符合条件的邀请码' }}
          columns={[
            {
              title: '邀请码',
              key: 'code',
              width: 210,
              render: (_, item) => (
                <div className="admin-invite-code">
                  <span className={`mono ${item.status === 'used' ? 'is-used' : ''}`}>{item.code}</span>
                  <Tooltip title={copied === item.code ? '已复制' : '复制邀请码'}>
                    <Button
                      size="small"
                      type="text"
                      icon={copied === item.code ? <CheckOutlined /> : <CopyOutlined />}
                      onClick={() => void handleCopy(item.code)}
                      aria-label={`复制邀请码 ${item.code}`}
                    />
                  </Tooltip>
                </div>
              ),
            },
            {
              title: '来源',
              key: 'origin',
              width: 176,
              render: (_, item) =>
                item.createdBy === 'admin' ? (
                  <Tag bordered={false} color="gold">
                    系统生成
                  </Tag>
                ) : (
                  <div className="admin-two-line">
                    <strong>用户生成</strong>
                    <span className="mono">@{item.owner ?? '未知用户'}</span>
                  </div>
                ),
            },
            {
              title: '状态',
              dataIndex: 'status',
              width: 96,
              render: (status: 'used' | 'unused') =>
                status === 'used' ? (
                  <Tag bordered={false} color="default">
                    已使用
                  </Tag>
                ) : (
                  <Tag bordered={false} color="green">
                    未使用
                  </Tag>
                ),
            },
            {
              title: '使用者',
              key: 'usedBy',
              width: 140,
              render: (_, item) =>
                item.usedBy ? (
                  <strong className="admin-username">@{item.usedBy}</strong>
                ) : (
                  <span className="admin-muted">—</span>
                ),
            },
            {
              title: '创建时间',
              dataIndex: 'createdAt',
              width: 150,
              render: (value: string) => (
                <span className="mono admin-muted admin-nowrap">{formatDateTime(value)}</span>
              ),
            },
            {
              title: '使用时间',
              dataIndex: 'usedAt',
              width: 150,
              render: (value: string | null) => (
                <span className="mono admin-muted admin-nowrap">{formatDateTime(value)}</span>
              ),
            },
          ]}
        />
        <p className="admin-table-note">
          用户邀请码每人最多 {summary?.quotaPerUser ?? 3} 枚，用完即止；系统邀请码不占用户名额，可用于运营活动或测试。邀请码一经使用不可撤销或再次使用。
        </p>
      </div>

      {generateOpen && (
        <GenerateInvitesModal
          onClose={() => setGenerateOpen(false)}
          onGenerated={() => void load(true)}
          onUnauthorized={onUnauthorized}
        />
      )}
    </div>
  );
}

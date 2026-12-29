import { useCallback, useEffect, useState } from 'react';
import {
  App as AntdApp,
  Button,
  Drawer,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Radio,
  Select,
  Skeleton,
  Table,
  Tabs,
  Tag,
} from 'antd';
import {
  EditOutlined,
  EyeOutlined,
  LockOutlined,
  ReloadOutlined,
  SearchOutlined,
  UnlockOutlined,
  WalletOutlined,
} from '@ant-design/icons';
import { formatDateTime } from '../lib/api';
import {
  errorMessage,
  isUnauthorized,
  opsApi,
  type AdminUserRow,
  type UserDetailResponse,
  type UsersListResponse,
} from './adminApi';

const LEDGER_TYPE_LABEL: Record<string, string> = {
  signup: '注册赠送',
  invite_reward: '邀请奖励',
  frame: '生成首帧',
  video: '生成视频',
  admin_adjust: '运营调整',
  redeem: '兑换码兑换',
};

function StatusTag({ status }: { status: 'active' | 'banned' }) {
  return status === 'active' ? (
    <Tag color="green" bordered={false}>
      正常
    </Tag>
  ) : (
    <Tag color="red" bordered={false}>
      已封禁
    </Tag>
  );
}

/* -------------------------------------------------------------------------- */
/* 调整积分弹窗                                                                */
/* -------------------------------------------------------------------------- */

function AdjustCreditsModal({
  target,
  onClose,
  onDone,
  onUnauthorized,
}: {
  target: AdminUserRow;
  onClose: () => void;
  onDone: (newCredits: number, delta: number) => void;
  onUnauthorized: () => void;
}) {
  const [direction, setDirection] = useState<'add' | 'deduct'>('add');
  const [amount, setAmount] = useState<number | null>(5);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const validAmount = typeof amount === 'number' && Number.isInteger(amount) && amount > 0 && amount <= 100000;
  const delta = validAmount ? (direction === 'add' ? amount : -amount) : 0;
  const after = target.credits + delta;
  const insufficient = direction === 'deduct' && validAmount && after < 0;
  const canSubmit = validAmount && !insufficient && reason.trim().length >= 2 && !saving;

  const handleSubmit = async () => {
    if (!canSubmit || !validAmount) return;
    if (reason.trim().length < 2) {
      setError('请填写调整原因（至少 2 个字），便于后续核对流水');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await opsApi<{ user: { id: number; credits: number }; entry: { id: number } }>(
        `/users/${target.id}/credits`,
        {
          method: 'POST',
          body: { delta, reason: reason.trim() },
        },
      );
      onDone(res.user.credits, delta);
    } catch (err) {
      if (isUnauthorized(err)) {
        onUnauthorized();
        return;
      }
      setError(errorMessage(err, '积分调整失败，请稍后再试'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      width={480}
      title={`调整积分 · @${target.username}`}
      okText={direction === 'add' ? `确认增加 ${validAmount ? amount : 0} 积分` : `确认扣减 ${validAmount ? amount : 0} 积分`}
      cancelText="取消"
      okButtonProps={{ danger: direction === 'deduct', disabled: !canSubmit }}
      confirmLoading={saving}
      maskClosable={!saving}
      onOk={() => void handleSubmit()}
      onCancel={() => {
        if (!saving) onClose();
      }}
      destroyOnHidden
    >
      <div className="admin-credit-current">
        <span className="mono">CURRENT BALANCE</span>
        <strong className="serif">{target.credits}</strong>
        <em>当前积分</em>
      </div>

      {error && <div className="admin-alert admin-alert--error">{error}</div>}

      <div className="admin-adjust-form">
        <div className="admin-adjust-field">
          <span className="admin-adjust-field__label">调整方向</span>
          <Radio.Group
            value={direction}
            onChange={(event) => {
              setDirection(event.target.value);
              setError(null);
            }}
            optionType="button"
            buttonStyle="solid"
          >
            <Radio.Button value="add">增加积分</Radio.Button>
            <Radio.Button value="deduct">扣减积分</Radio.Button>
          </Radio.Group>
        </div>

        <div className="admin-adjust-field">
          <span className="admin-adjust-field__label">变动数量（整数，1–100000）</span>
          <InputNumber
            min={1}
            max={100000}
            precision={0}
            value={amount}
            onChange={(value) => {
              setAmount(typeof value === 'number' ? value : null);
              setError(null);
            }}
            style={{ width: '100%' }}
            placeholder="输入积分数"
            autoFocus
          />
        </div>

        <div className="admin-adjust-field">
          <span className="admin-adjust-field__label">调整原因（至少 2 个字，会写入积分流水）</span>
          <Input
            value={reason}
            maxLength={120}
            showCount
            onChange={(event) => {
              setReason(event.target.value);
              setError(null);
            }}
            placeholder="例如：邀请活动补发 / 误扣返还 / 测试补偿"
          />
        </div>

        <div className={`admin-adjust-preview ${insufficient ? 'is-error' : ''}`}>
          <span>
            {validAmount ? (direction === 'add' ? `+${amount}` : `-${amount}`) : '±0'} → 调整后余额{' '}
            <b className="mono">{insufficient ? '不可为负' : after}</b>
          </span>
          {insufficient && <em>扣减后余额不能为负，当前仅有 {target.credits} 积分。</em>}
          <em>积分变动会立即生效，并记录到该用户的积分流水。</em>
        </div>
      </div>
    </Modal>
  );
}

/* -------------------------------------------------------------------------- */
/* 用户管理页                                                                  */
/* -------------------------------------------------------------------------- */

interface UserQuery {
  q: string;
  status: '' | 'active' | 'banned';
}

export function UsersPage({ onUnauthorized }: { onUnauthorized: () => void }) {
  const { message } = AntdApp.useApp();
  const [query, setQuery] = useState<UserQuery>({ q: '', status: '' });
  const [searchDraft, setSearchDraft] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 10;

  const [data, setData] = useState<UsersListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [drawerId, setDrawerId] = useState<number | null>(null);
  const [detail, setDetail] = useState<UserDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [adjustTarget, setAdjustTarget] = useState<AdminUserRow | null>(null);
  const [statusBusyId, setStatusBusyId] = useState<number | null>(null);

  const load = useCallback(
    async (silent = false) => {
      if (silent) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams();
        if (query.q) params.set('q', query.q);
        if (query.status) params.set('status', query.status);
        params.set('page', String(page));
        params.set('pageSize', String(pageSize));
        const res = await opsApi<UsersListResponse>(`/users?${params.toString()}`);
        setData(res);
      } catch (err) {
        if (isUnauthorized(err)) {
          onUnauthorized();
          return;
        }
        const msg = errorMessage(err, '用户列表加载失败');
        setError(msg);
        if (silent) message.error(msg);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [query, page, message, onUnauthorized],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const loadDetail = useCallback(
    async (id: number) => {
      setDetailLoading(true);
      setDetailError(null);
      try {
        const res = await opsApi<UserDetailResponse>(`/users/${id}`);
        setDetail(res);
      } catch (err) {
        if (isUnauthorized(err)) {
          onUnauthorized();
          return;
        }
        setDetail(null);
        setDetailError(errorMessage(err, '用户详情加载失败'));
      } finally {
        setDetailLoading(false);
      }
    },
    [onUnauthorized],
  );

  const openDrawer = (user: AdminUserRow) => {
    setDrawerId(user.id);
    setDetail(null);
    void loadDetail(user.id);
  };

  const closeDrawer = () => {
    setDrawerId(null);
    setDetail(null);
    setDetailError(null);
  };

  const applySearch = (value: string) => {
    setSearchDraft(value);
    setQuery((prev) => ({ ...prev, q: value.trim() }));
    setPage(1);
  };

  const handleToggleStatus = async (user: AdminUserRow) => {
    if (statusBusyId !== null) return;
    const nextStatus = user.status === 'active' ? 'banned' : 'active';
    setStatusBusyId(user.id);
    try {
      await opsApi<{ id: number; status: 'active' | 'banned' }>(`/users/${user.id}/status`, {
        method: 'PATCH',
        body: { status: nextStatus },
      });
      message.success(
        nextStatus === 'banned'
          ? `@${user.username} 已封禁，现有会话已立即失效`
          : `@${user.username} 已解封，可重新登录`,
      );
      setData((prev) =>
        prev
          ? { ...prev, items: prev.items.map((item) => (item.id === user.id ? { ...item, status: nextStatus } : item)) }
          : prev,
      );
      void load(true);
      if (drawerId === user.id) void loadDetail(user.id);
    } catch (err) {
      if (isUnauthorized(err)) {
        onUnauthorized();
        return;
      }
      message.error(errorMessage(err, '状态更新失败'));
    } finally {
      setStatusBusyId(null);
    }
  };

  const handleAdjusted = (newCredits: number, delta: number) => {
    const target = adjustTarget;
    setAdjustTarget(null);
    if (!target) return;
    message.success(
      `已为 @${target.username} ${delta > 0 ? '增加' : '扣减'} ${Math.abs(delta)} 积分，当前余额 ${newCredits}`,
    );
    void load(true);
    if (drawerId === target.id) void loadDetail(target.id);
  };

  const drawerUser = detail?.user ?? null;

  return (
    <div className="admin-users">
      <div className="admin-toolbar">
        <div className="admin-toolbar__filters">
          <Input.Search
            allowClear
            enterButton={<SearchOutlined />}
            placeholder="搜索用户名或用户 ID"
            value={searchDraft}
            onChange={(event) => {
              setSearchDraft(event.target.value);
              if (event.target.value === '') applySearch('');
            }}
            onSearch={(value) => applySearch(value)}
            style={{ width: 280 }}
          />
          <Select
            value={query.status || 'all'}
            onChange={(value) => {
              setQuery((prev) => ({ ...prev, status: value === 'all' ? '' : (value as 'active' | 'banned') }));
              setPage(1);
            }}
            style={{ width: 140 }}
            options={[
              { label: '全部状态', value: 'all' },
              { label: '正常', value: 'active' },
              { label: '已封禁', value: 'banned' },
            ]}
          />
          {(query.q || query.status) && (
            <Button
              type="text"
              onClick={() => {
                setSearchDraft('');
                setQuery({ q: '', status: '' });
                setPage(1);
              }}
            >
              清除筛选
            </Button>
          )}
        </div>
        <div className="admin-toolbar__right">
          <Button icon={<ReloadOutlined />} loading={refreshing} onClick={() => void load(true)}>
            刷新
          </Button>
        </div>
      </div>

      <div className="admin-card admin-card--table">
        {loading && !data ? (
          <Skeleton active paragraph={{ rows: 7 }} />
        ) : error && !data ? (
          <div className="admin-error-card">
            <strong>用户列表暂时没有加载出来</strong>
            <p>{error}</p>
            <Button type="primary" onClick={() => void load()}>
              重新加载
            </Button>
          </div>
        ) : (
          <Table<AdminUserRow>
            rowKey="id"
            size="middle"
            loading={loading && Boolean(data)}
            dataSource={data?.items ?? []}
            scroll={{ x: 930 }}
            locale={{ emptyText: '没有符合条件的用户' }}
            pagination={{
              current: data?.page ?? page,
              pageSize,
              total: data?.total ?? 0,
              showSizeChanger: false,
              showTotal: (total) => `共 ${total} 位用户`,
              onChange: (nextPage) => setPage(nextPage),
            }}
            columns={[
              {
                title: 'ID',
                dataIndex: 'id',
                width: 44,
                render: (id: number) => <span className="mono admin-muted">#{id}</span>,
              },
              {
                title: '用户',
                key: 'user',
                width: 168,
                render: (_, user) => (
                  <div className="admin-user-cell">
                    <span className="admin-user-cell__avatar serif">{user.username.slice(0, 1).toUpperCase()}</span>
                    <div>
                      <button type="button" className="admin-user-cell__name" onClick={() => openDrawer(user)}>
                        {user.username}
                      </button>
                      <span className="mono">
                        {user.invitedBy ? `邀请人 @${user.invitedBy}` : '无邀请人'}
                      </span>
                    </div>
                  </div>
                ),
              },
              {
                title: '积分',
                dataIndex: 'credits',
                width: 64,
                align: 'right',
                render: (credits: number) => <strong className="mono admin-credits">{credits}</strong>,
              },
              {
                title: '状态',
                dataIndex: 'status',
                width: 78,
                render: (status: 'active' | 'banned') => <StatusTag status={status} />,
              },
              {
                title: '作品',
                key: 'assets',
                width: 140,
                render: (_, user) => (
                  <span className="mono admin-assets">
                    宠物 {user.petCount} · 首帧 {user.frameCount} · 视频 {user.videoCount}
                  </span>
                ),
              },
              {
                title: '邀请码',
                key: 'invite',
                width: 110,
                render: (_, user) =>
                  user.inviteCodeUsed ? (
                    <span className="mono admin-invite-used">{user.inviteCodeUsed}</span>
                  ) : (
                    <span className="admin-muted">—</span>
                  ),
              },
              {
                title: '注册时间',
                dataIndex: 'createdAt',
                width: 126,
                render: (value: string) => (
                  <span className="mono admin-muted admin-nowrap">{formatDateTime(value)}</span>
                ),
              },
              {
                title: '操作',
                key: 'ops',
                width: 200,
                fixed: 'right',
                render: (_, user) => (
                  <div className="admin-row-ops">
                    <Button size="small" icon={<EyeOutlined />} onClick={() => openDrawer(user)}>
                      详情
                    </Button>
                    <Button size="small" type="text" icon={<WalletOutlined />} onClick={() => setAdjustTarget(user)}>
                      积分
                    </Button>
                    <Popconfirm
                      title={user.status === 'active' ? `封禁 @${user.username}？` : `解封 @${user.username}？`}
                      description={
                        user.status === 'active'
                          ? '封禁后该用户会立即下线，且无法登录。'
                          : '解封后该用户可以重新登录并继续使用。'
                      }
                      okText={user.status === 'active' ? '确认封禁' : '确认解封'}
                      cancelText="取消"
                      okButtonProps={{ danger: user.status === 'active' }}
                      onConfirm={() => void handleToggleStatus(user)}
                    >
                      <Button
                        size="small"
                        type="text"
                        danger={user.status === 'active'}
                        loading={statusBusyId === user.id}
                        icon={user.status === 'active' ? <LockOutlined /> : <UnlockOutlined />}
                      >
                        {user.status === 'active' ? '封禁' : '解封'}
                      </Button>
                    </Popconfirm>
                  </div>
                ),
              },
            ]}
          />
        )}
      </div>

      <Drawer
        open={drawerId !== null}
        onClose={closeDrawer}
        width={660}
        title={
          drawerUser ? (
            <div className="admin-drawer-title">
              <span className="admin-user-cell__avatar serif">{drawerUser.username.slice(0, 1).toUpperCase()}</span>
              <div>
                <strong className="serif">@{drawerUser.username}</strong>
                <span className="mono">USER #{drawerUser.id}</span>
              </div>
              <StatusTag status={drawerUser.status} />
            </div>
          ) : (
            '用户详情'
          )
        }
        extra={
          drawerUser ? (
            <div className="admin-drawer-extra">
              <Button
                type="primary"
                size="small"
                icon={<WalletOutlined />}
                onClick={() => setAdjustTarget(drawerUser)}
              >
                调整积分
              </Button>
              <Popconfirm
                title={drawerUser.status === 'active' ? `封禁 @${drawerUser.username}？` : `解封 @${drawerUser.username}？`}
                description={
                  drawerUser.status === 'active'
                    ? '封禁后该用户会立即下线，且无法登录。'
                    : '解封后该用户可以重新登录并继续使用。'
                }
                okText={drawerUser.status === 'active' ? '确认封禁' : '确认解封'}
                cancelText="取消"
                okButtonProps={{ danger: drawerUser.status === 'active' }}
                onConfirm={() => void handleToggleStatus(drawerUser)}
              >
                <Button
                  size="small"
                  danger={drawerUser.status === 'active'}
                  loading={statusBusyId === drawerUser.id}
                  icon={drawerUser.status === 'active' ? <LockOutlined /> : <UnlockOutlined />}
                >
                  {drawerUser.status === 'active' ? '封禁' : '解封'}
                </Button>
              </Popconfirm>
            </div>
          ) : undefined
        }
      >
        {detailLoading && !detail ? (
          <Skeleton active paragraph={{ rows: 8 }} />
        ) : detailError && !detail ? (
          <div className="admin-error-card">
            <strong>详情暂时没有加载出来</strong>
            <p>{detailError}</p>
            <Button type="primary" onClick={() => drawerId && void loadDetail(drawerId)}>
              重新加载
            </Button>
          </div>
        ) : detail && drawerUser ? (
          <div className="admin-drawer-body">
            <div className="admin-detail-stats">
              <div>
                <span className="mono">CREDITS</span>
                <strong className="serif">{drawerUser.credits}</strong>
                <em>当前积分</em>
              </div>
              <div>
                <span className="mono">PETS</span>
                <strong className="serif">{drawerUser.petCount}</strong>
                <em>宠物</em>
              </div>
              <div>
                <span className="mono">FRAMES</span>
                <strong className="serif">{drawerUser.frameCount}</strong>
                <em>首帧</em>
              </div>
              <div>
                <span className="mono">VIDEOS</span>
                <strong className="serif">{drawerUser.videoCount}</strong>
                <em>已完成视频</em>
              </div>
            </div>

            <dl className="admin-detail-meta">
              <div>
                <dt>注册时间</dt>
                <dd className="mono">{formatDateTime(drawerUser.createdAt)}</dd>
              </div>
              <div>
                <dt>最近登录</dt>
                <dd className="mono">{formatDateTime(drawerUser.lastLoginAt)}</dd>
              </div>
              <div>
                <dt>注册邀请码</dt>
                <dd className="mono">{drawerUser.inviteCodeUsed ?? '—'}</dd>
              </div>
              <div>
                <dt>邀请人</dt>
                <dd>{drawerUser.invitedBy ? `@${drawerUser.invitedBy}` : '—'}</dd>
              </div>
            </dl>

            <Tabs
              defaultActiveKey="ledger"
              items={[
                {
                  key: 'ledger',
                  label: `积分流水（${detail.ledger.length}）`,
                  children:
                    detail.ledger.length === 0 ? (
                      <div className="admin-empty-line">暂无积分流水</div>
                    ) : (
                      <ul className="admin-ledger-list admin-ledger-list--drawer">
                        {detail.ledger.map((entry) => (
                          <li key={entry.id} className="admin-ledger-item">
                            <span
                              className={`admin-ledger-item__delta mono ${
                                entry.delta > 0 ? 'is-plus' : 'is-minus'
                              }`}
                            >
                              {entry.delta > 0 ? `+${entry.delta}` : entry.delta}
                            </span>
                            <div className="admin-ledger-item__body">
                              <div>
                                <strong>{LEDGER_TYPE_LABEL[entry.type] ?? entry.type}</strong>
                                <span className="admin-ledger-item__type">余额 {entry.balanceAfter}</span>
                              </div>
                              <p>{entry.reason}</p>
                            </div>
                            <span className="admin-ledger-item__time mono">
                              {formatDateTime(entry.createdAt)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    ),
                },
                {
                  key: 'pets',
                  label: `宠物（${detail.pets.length}）`,
                  children:
                    detail.pets.length === 0 ? (
                      <div className="admin-empty-line">该用户还没有添加宠物</div>
                    ) : (
                      <div className="admin-pet-grid">
                        {detail.pets.map((pet) => (
                          <div key={pet.id} className="admin-pet-card">
                            <img src={pet.refImageUrl} alt={`${pet.name} 的参考照片`} />
                            <div>
                              <strong className="serif">{pet.name}</strong>
                              <span className="mono">
                                {pet.speciesLabel || (pet.species === 'cat' ? '猫' : pet.species === 'dog' ? '狗' : pet.species)} · #{pet.id}
                              </span>
                              <em className="mono">{formatDateTime(pet.createdAt)}</em>
                            </div>
                          </div>
                        ))}
                      </div>
                    ),
                },
                {
                  key: 'invites',
                  label: `邀请码（${detail.inviteCodes.length}）`,
                  children:
                    detail.inviteCodes.length === 0 ? (
                      <div className="admin-empty-line">该用户还没有生成邀请码</div>
                    ) : (
                      <ul className="admin-invite-list">
                        {detail.inviteCodes.map((item) => (
                          <li key={item.id}>
                            <span className="mono admin-invite-list__code">{item.code}</span>
                            {item.usedAt ? (
                              <span className="admin-invite-list__used">
                                已被 {item.usedBy ? `@${item.usedBy}` : '他人'} 使用 · {formatDateTime(item.usedAt)}
                              </span>
                            ) : (
                              <span className="admin-invite-list__unused">未使用 · 生成于 {formatDateTime(item.createdAt)}</span>
                            )}
                          </li>
                        ))}
                      </ul>
                    ),
                },
              ]}
            />
          </div>
        ) : null}
      </Drawer>

      {adjustTarget && (
        <AdjustCreditsModal
          target={adjustTarget}
          onClose={() => setAdjustTarget(null)}
          onDone={handleAdjusted}
          onUnauthorized={onUnauthorized}
        />
      )}
    </div>
  );
}

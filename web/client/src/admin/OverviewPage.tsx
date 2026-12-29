import { useCallback, useEffect, useState } from 'react';
import { App as AntdApp, Button, Skeleton, Table, Tag } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { formatDateTime } from '../lib/api';
import { errorMessage, isUnauthorized, opsApi, type OverviewResponse } from './adminApi';

const LEDGER_TYPE_LABEL: Record<string, string> = {
  signup: '注册赠送',
  invite_reward: '邀请奖励',
  frame: '生成首帧',
  video: '生成视频',
  admin_adjust: '运营调整',
  redeem: '兑换码兑换',
  refund: '生成失败退款',
};

export function OverviewPage({ onUnauthorized }: { onUnauthorized: () => void }) {
  const { message } = AntdApp.useApp();
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);

  const load = useCallback(
    async (silent = false) => {
      if (silent) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const res = await opsApi<OverviewResponse>('/overview');
        setData(res);
        setUpdatedAt(new Date().toISOString());
      } catch (err) {
        if (isUnauthorized(err)) {
          onUnauthorized();
          return;
        }
        const msg = errorMessage(err, '概览数据加载失败');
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

  if (loading && !data) {
    return (
      <div className="admin-card">
        <Skeleton active paragraph={{ rows: 6 }} />
        <Skeleton active paragraph={{ rows: 6 }} style={{ marginTop: 28 }} />
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="admin-card admin-error-card">
        <strong>概览数据暂时没有加载出来</strong>
        <p>{error}</p>
        <Button type="primary" onClick={() => void load()}>
          重新加载
        </Button>
      </div>
    );
  }

  if (!data) return null;
  const { stats, settings } = data;

  const cards = [
    {
      key: 'users',
      label: '注册用户',
      en: 'USERS',
      value: stats.users,
      tone: 'ink',
      meta: [
        { label: '正常', value: stats.activeUsers },
        { label: '已封禁', value: stats.bannedUsers },
      ],
    },
    {
      key: 'credits',
      label: '流通积分',
      en: 'CREDITS',
      value: stats.creditsInCirculation,
      tone: 'peach',
      meta: [
        { label: '累计发放', value: stats.creditsGranted },
        { label: '累计消耗', value: stats.creditsSpent },
      ],
    },
    {
      key: 'pets',
      label: '宠物',
      en: 'PETS',
      value: stats.pets,
      tone: 'paper',
      meta: [
        { label: '首帧', value: stats.frames },
        { label: '动作视频', value: stats.videos },
      ],
    },
    {
      key: 'videos',
      label: '动作视频',
      en: 'VIDEOS',
      value: stats.videos,
      tone: 'paper',
      meta: [
        { label: '已完成', value: stats.videosReady },
        { label: '合成中', value: stats.videosProcessing },
      ],
    },
    {
      key: 'actions',
      label: '已上架动作',
      en: 'ACTIONS',
      value: stats.actionsPublished,
      tone: 'paper',
      meta: [{ label: '动作总数（含草稿）', value: stats.actionsTotal }],
    },
    {
      key: 'invites',
      label: '邀请码',
      en: 'INVITES',
      value: stats.invitesTotal,
      tone: 'paper',
      meta: [
        { label: '已使用', value: stats.invitesUsed },
        { label: '系统未用', value: stats.invitesUnusedSystem },
      ],
    },
  ];

  return (
    <div className="admin-overview">
      <div className="admin-toolbar admin-toolbar--plain">
        <div className="admin-rules mono">
          <span>RULES</span>
          <em>注册赠送 {settings.signupCredits} 积分</em>
          <em>首帧 {settings.defaultFrameCredits} / 视频 {settings.defaultVideoCredits} 积分</em>
          <em>邀请奖励 +{settings.inviteRewardCredits} 积分</em>
          <em>每人 {settings.inviteQuota} 个邀请码</em>
        </div>
        <div className="admin-toolbar__right">
          {updatedAt && <span className="admin-updated mono">更新于 {formatDateTime(updatedAt)}</span>}
          <Button
            icon={<ReloadOutlined />}
            loading={refreshing}
            onClick={() => void load(true)}
          >
            刷新数据
          </Button>
        </div>
      </div>

      <div className="admin-stats">
        {cards.map((card) => (
          <div key={card.key} className={`admin-stat admin-stat--${card.tone}`}>
            <div className="admin-stat__head">
              <span className="admin-stat__label">{card.label}</span>
              <span className="admin-stat__en mono">{card.en}</span>
            </div>
            <strong className="admin-stat__value serif">{card.value.toLocaleString('zh-CN')}</strong>
            <div className="admin-stat__meta">
              {card.meta.map((item) => (
                <span key={item.label}>
                  <em>{item.label}</em>
                  <b className="mono">{item.value.toLocaleString('zh-CN')}</b>
                </span>
              ))}
            </div>
          </div>
        ))}
      </div>

      <div className="admin-two-col">
        <section className="admin-card">
          <div className="admin-card__head">
            <div>
              <span className="admin-card__eyebrow mono">RECENT USERS</span>
              <h2 className="serif">最近注册</h2>
            </div>
            <span className="admin-card__hint mono">最新 6 位</span>
          </div>
          <Table
            rowKey="id"
            size="small"
            pagination={false}
            dataSource={data.recentUsers}
            locale={{ emptyText: '暂时还没有注册用户' }}
            columns={[
              {
                title: 'ID',
                dataIndex: 'id',
                width: 64,
                render: (id: number) => <span className="mono admin-muted">#{id}</span>,
              },
              {
                title: '用户名',
                dataIndex: 'username',
                render: (name: string) => <strong className="admin-username">{name}</strong>,
              },
              {
                title: '积分',
                dataIndex: 'credits',
                width: 84,
                align: 'right',
                render: (credits: number) => <span className="mono">{credits}</span>,
              },
              {
                title: '状态',
                dataIndex: 'status',
                width: 84,
                render: (status: string) =>
                  status === 'active' ? (
                    <Tag color="green" bordered={false}>
                      正常
                    </Tag>
                  ) : (
                    <Tag color="red" bordered={false}>
                      已封禁
                    </Tag>
                  ),
              },
              {
                title: '注册时间',
                dataIndex: 'createdAt',
                width: 148,
                render: (value: string) => (
                  <span className="mono admin-muted admin-nowrap">{formatDateTime(value)}</span>
                ),
              },
            ]}
          />
        </section>

        <section className="admin-card">
          <div className="admin-card__head">
            <div>
              <span className="admin-card__eyebrow mono">RECENT LEDGER</span>
              <h2 className="serif">最近积分流水</h2>
            </div>
            <span className="admin-card__hint mono">最新 10 条</span>
          </div>
          {data.recentLedger.length === 0 ? (
            <div className="admin-empty-line">还没有积分流水</div>
          ) : (
            <ul className="admin-ledger-list">
              {data.recentLedger.map((item) => (
                <li key={item.id} className="admin-ledger-item">
                  <span
                    className={`admin-ledger-item__delta mono ${item.delta > 0 ? 'is-plus' : 'is-minus'}`}
                  >
                    {item.delta > 0 ? `+${item.delta}` : item.delta}
                  </span>
                  <div className="admin-ledger-item__body">
                    <div>
                      <strong>{item.username}</strong>
                      <span className="admin-ledger-item__type">
                        {LEDGER_TYPE_LABEL[item.type] ?? item.type}
                      </span>
                    </div>
                    <p>{item.reason}</p>
                  </div>
                  <span className="admin-ledger-item__time mono">{formatDateTime(item.createdAt)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  App as AntdApp,
  Button,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Segmented,
  Skeleton,
  Switch,
  Table,
  Tag,
  Tooltip,
} from 'antd';
import {
  CheckOutlined,
  CloudUploadOutlined,
  CopyOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import { copyText, formatDateTime } from '../lib/api';
import { errorMessage, isUnauthorized, opsApi } from './adminApi';

type RedeemFilter = 'all' | 'available' | 'draft' | 'used';

interface AdminRedeemCode {
  id: number;
  code: string;
  credits: number;
  batch: string;
  status: 'draft' | 'published';
  state: 'available' | 'draft' | 'used';
  used: boolean;
  usedBy: string | null;
  usedByUserId: number | null;
  usedAt: string | null;
  publishedAt: string | null;
  createdAt: string;
  createdBy: string | null;
}

interface RedeemListResponse {
  items: AdminRedeemCode[];
  summary: {
    total: number;
    available: number;
    used: number;
    draft: number;
  };
}

interface GeneratedRedeemCode {
  id: number;
  code: string;
  credits: number;
  batch: string;
  status: 'draft' | 'published';
  publishedAt: string | null;
  createdAt: string;
}

/* -------------------------------------------------------------------------- */
/* 生成兑换码弹窗                                                              */
/* -------------------------------------------------------------------------- */

function GenerateRedeemModal({
  onClose,
  onGenerated,
  onUnauthorized,
}: {
  onClose: () => void;
  onGenerated: () => void;
  onUnauthorized: () => void;
}) {
  const { message } = AntdApp.useApp();
  const [credits, setCredits] = useState<number | null>(50);
  const [count, setCount] = useState<number | null>(5);
  const [batch, setBatch] = useState('');
  const [publish, setPublish] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<GeneratedRedeemCode[]>([]);
  const [createdPublished, setCreatedPublished] = useState(true);
  const [copied, setCopied] = useState<string | null>(null);

  const validCredits =
    typeof credits === 'number' && Number.isInteger(credits) && credits >= 1 && credits <= 100000;
  const validCount = typeof count === 'number' && Number.isInteger(count) && count >= 1 && count <= 50;
  const validBatch = batch.trim().length <= 60;
  const valid = validCredits && validCount && validBatch;

  const handleGenerate = async () => {
    if (submitting) return;
    if (!valid) {
      setError(
        !validCredits
          ? '积分额度需为 1–100000 的整数'
          : !validCount
            ? '生成数量需为 1–50 的整数'
            : '批次备注最多 60 个字',
      );
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await opsApi<{ codes: GeneratedRedeemCode[] }>('/redeem-codes', {
        method: 'POST',
        body: {
          credits,
          count,
          batch: batch.trim(),
          publish,
        },
      });
      setCreated(res.codes);
      setCreatedPublished(publish);
      message.success(`已生成 ${res.codes.length} 个兑换码${publish ? '并发布' : '（未发布草稿）'}`);
      onGenerated();
    } catch (err) {
      if (isUnauthorized(err)) {
        onUnauthorized();
        return;
      }
      setError(errorMessage(err, '生成兑换码失败，请稍后再试'));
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
      width={560}
      title={created.length > 0 ? '兑换码已生成' : '生成兑换码'}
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
                disabled={!valid}
                onClick={() => void handleGenerate()}
              >
                生成 {validCount ? count : 0} 个兑换码
              </Button>,
            ]
      }
    >
      {created.length === 0 ? (
        <>
          <p className="admin-modal-note">
            兑换码用于给用户充值积分，不接入真实支付。每枚兑换码只能兑换一次；生成后可立即发布，也可先保存为未发布草稿再统一发布。
          </p>
          <div className="admin-adjust-form" style={{ marginTop: 16 }}>
            {error && <div className="admin-alert admin-alert--error">{error}</div>}
            <div className="admin-redeem-form-grid">
              <div className="admin-adjust-field">
                <span className="admin-adjust-field__label">积分额度（每个兑换码，1–100000）</span>
                <InputNumber
                  min={1}
                  max={100000}
                  precision={0}
                  value={credits}
                  onChange={(value) => {
                    setCredits(typeof value === 'number' ? value : null);
                    setError(null);
                  }}
                  style={{ width: '100%' }}
                  placeholder="例如：50"
                  aria-label="积分额度"
                />
              </div>
              <div className="admin-adjust-field">
                <span className="admin-adjust-field__label">生成数量（1–50 个）</span>
                <InputNumber
                  min={1}
                  max={50}
                  precision={0}
                  value={count}
                  onChange={(value) => {
                    setCount(typeof value === 'number' ? value : null);
                    setError(null);
                  }}
                  style={{ width: '100%' }}
                  placeholder="例如：5"
                  aria-label="生成数量"
                />
              </div>
            </div>
            <div className="admin-adjust-field">
              <span className="admin-adjust-field__label">批次备注（可选，最多 60 字）</span>
              <Input
                value={batch}
                maxLength={60}
                onChange={(event) => {
                  setBatch(event.target.value);
                  setError(null);
                }}
                placeholder="例如：双十二活动 / 社群福利"
                aria-label="批次备注"
              />
            </div>
            <div className="admin-redeem-publish">
              <Switch checked={publish} onChange={setPublish} aria-label="生成后立即发布" />
              <div>
                <strong>{publish ? '生成后立即发布' : '先保存为未发布草稿'}</strong>
                <span>
                  {publish
                    ? '生成后用户即可在创作台兑换'
                    : '稍后可在列表中逐条发布，或一键发布全部草稿'}
                </span>
              </div>
            </div>
            <div className="admin-adjust-preview">
              <span>
                共 <b className="mono">{validCount ? count : 0}</b> 个兑换码，每个可兑换{' '}
                <b className="mono">{validCredits ? credits : 0}</b> 积分
              </span>
              <em>兑换记录会自动关联兑换用户与时间，方便后台对账。</em>
            </div>
          </div>
        </>
      ) : (
        <div className="admin-created-codes">
          <p className="admin-modal-note">
            以下 {created.length} 个兑换码已生成（每枚 +{created[0].credits} 积分，
            {createdPublished ? '已发布，可直接发给用户兑换' : '当前为未发布草稿，请在列表中发布后再发放'}）。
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
/* 兑换码管理页                                                                */
/* -------------------------------------------------------------------------- */

export function RedeemCodesPage({ onUnauthorized }: { onUnauthorized: () => void }) {
  const { message } = AntdApp.useApp();
  const [data, setData] = useState<RedeemListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<RedeemFilter>('all');
  const [keyword, setKeyword] = useState('');
  const [generateOpen, setGenerateOpen] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [publishingId, setPublishingId] = useState<number | null>(null);
  const [publishingAll, setPublishingAll] = useState(false);

  const load = useCallback(
    async (silent = false) => {
      if (silent) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const res = await opsApi<RedeemListResponse>('/redeem-codes');
        setData(res);
      } catch (err) {
        if (isUnauthorized(err)) {
          onUnauthorized();
          return;
        }
        const msg = errorMessage(err, '兑换码列表加载失败');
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

  const handleTogglePublish = async (item: AdminRedeemCode, checked: boolean) => {
    if (publishingId !== null || item.used) return;
    setPublishingId(item.id);
    try {
      await opsApi<{ id: number; code: string; status: 'draft' | 'published'; publishedAt: string | null }>(
        `/redeem-codes/${item.id}/publish`,
        { method: 'PATCH', body: { published: checked } },
      );
      message.success(checked ? `兑换码 ${item.code} 已发布` : `兑换码 ${item.code} 已下架为未发布`);
      await load(true);
    } catch (err) {
      if (isUnauthorized(err)) {
        onUnauthorized();
        return;
      }
      message.error(errorMessage(err, '发布状态更新失败'));
    } finally {
      setPublishingId(null);
    }
  };

  const handlePublishAll = async () => {
    if (publishingAll) return;
    setPublishingAll(true);
    try {
      const res = await opsApi<{ published: number }>('/redeem-codes/publish-all', { method: 'POST' });
      message.success(
        res.published > 0 ? `已发布 ${res.published} 个草稿兑换码` : '没有需要发布的草稿兑换码',
      );
      await load(true);
    } catch (err) {
      if (isUnauthorized(err)) {
        onUnauthorized();
        return;
      }
      message.error(errorMessage(err, '批量发布失败'));
    } finally {
      setPublishingAll(false);
    }
  };

  const filtered = useMemo(() => {
    const list = data?.items ?? [];
    const kw = keyword.trim().toLowerCase();
    return list.filter((item) => {
      if (filter !== 'all' && item.state !== filter) return false;
      if (kw) {
        const haystack = `${item.code} ${item.batch} ${item.usedBy ?? ''} ${item.createdBy ?? ''}`.toLowerCase();
        if (!haystack.includes(kw)) return false;
      }
      return true;
    });
  }, [data, filter, keyword]);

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
        <strong>兑换码列表暂时没有加载出来</strong>
        <p>{error}</p>
        <Button type="primary" onClick={() => void load()}>
          重新加载
        </Button>
      </div>
    );
  }

  const summary = data?.summary;

  return (
    <div className="admin-redeem">
      {summary && (
        <div className="admin-invites__summary">
          <div className="admin-invites__stats">
            <div className="admin-invite-stat admin-invite-stat--ink">
              <span className="mono">TOTAL / 兑换码总数</span>
              <strong className="serif">{summary.total}</strong>
              <em>包含草稿、可兑换与已兑换</em>
            </div>
            <div className="admin-invite-stat">
              <span className="mono">AVAILABLE / 可兑换</span>
              <strong className="serif">{summary.available}</strong>
              <em>已发布且尚未兑换</em>
            </div>
            <div className="admin-invite-stat">
              <span className="mono">USED / 已兑换</span>
              <strong className="serif">{summary.used}</strong>
              <em>已记录兑换用户与时间</em>
            </div>
            <div className="admin-invite-stat">
              <span className="mono">DRAFT / 未发布草稿</span>
              <strong className="serif">{summary.draft}</strong>
              <em>发布后才可被用户兑换</em>
            </div>
          </div>
          <div className="admin-invites__rules">
            <span className="mono">REDEEM RULES · 兑换规则</span>
            <p>
              兑换码用于给用户充值积分，不接入真实支付。每枚兑换码只能兑换一次；已兑换的兑换码会保留
              <b>兑换用户与时间</b>记录，且不能再修改发布状态。
            </p>
          </div>
        </div>
      )}

      <div className="admin-toolbar">
        <div className="admin-toolbar__filters">
          <Segmented
            value={filter}
            onChange={(value) => setFilter(value as RedeemFilter)}
            options={[
              { label: '全部', value: 'all' },
              { label: '可兑换', value: 'available' },
              { label: '未发布', value: 'draft' },
              { label: '已兑换', value: 'used' },
            ]}
          />
          <Input
            allowClear
            prefix={<SearchOutlined style={{ color: '#8b8071' }} />}
            placeholder="搜索兑换码 / 批次 / 兑换用户"
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            style={{ width: 260 }}
          />
        </div>
        <div className="admin-toolbar__right">
          <Button icon={<ReloadOutlined />} loading={refreshing} onClick={() => void load(true)}>
            刷新
          </Button>
          {summary && summary.draft > 0 && (
            <Popconfirm
              title={`发布全部 ${summary.draft} 个未发布兑换码？`}
              description="发布后这些兑换码立即可被用户兑换。"
              okText="全部发布"
              cancelText="取消"
              onConfirm={() => void handlePublishAll()}
            >
              <Button icon={<CloudUploadOutlined />} loading={publishingAll} disabled={publishingId !== null}>
                发布全部草稿（{summary.draft}）
              </Button>
            </Popconfirm>
          )}
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setGenerateOpen(true)}>
            生成兑换码
          </Button>
        </div>
      </div>

      <div className="admin-card admin-card--table">
        <Table<AdminRedeemCode>
          rowKey="id"
          size="middle"
          dataSource={filtered}
          scroll={{ x: 910 }}
          pagination={{
            pageSize: 12,
            showSizeChanger: false,
            showTotal: (total) => `共 ${total} 枚兑换码`,
          }}
          locale={{ emptyText: '没有符合条件的兑换码' }}
          columns={[
            {
              title: '兑换码',
              key: 'code',
              width: 210,
              render: (_, item) => (
                <div className="admin-invite-code">
                  <span className={`mono ${item.used ? 'is-used' : ''}`}>{item.code}</span>
                  <Tooltip title={copied === item.code ? '已复制' : '复制兑换码'}>
                    <Button
                      size="small"
                      type="text"
                      icon={copied === item.code ? <CheckOutlined /> : <CopyOutlined />}
                      onClick={() => void handleCopy(item.code)}
                      aria-label={`复制兑换码 ${item.code}`}
                    />
                  </Tooltip>
                </div>
              ),
            },
            {
              title: '积分',
              dataIndex: 'credits',
              width: 84,
              align: 'right',
              render: (credits: number) => <strong className="mono admin-credits">+{credits}</strong>,
            },
            {
              title: '批次备注',
              dataIndex: 'batch',
              width: 140,
              render: (batch: string) =>
                batch ? (
                  <Tooltip title={batch}>
                    <span className="admin-batch-text">{batch}</span>
                  </Tooltip>
                ) : (
                  <span className="admin-muted">—</span>
                ),
            },
            {
              title: '发布状态',
              key: 'state',
              width: 128,
              render: (_, item) =>
                item.state === 'used' ? (
                  <Tag bordered={false} color="green">
                    已兑换
                  </Tag>
                ) : (
                  <div className="admin-status-switch">
                    <Switch
                      size="small"
                      checked={item.status === 'published'}
                      loading={publishingId === item.id}
                      disabled={publishingId !== null && publishingId !== item.id}
                      onChange={(checked) => void handleTogglePublish(item, checked)}
                      aria-label={`${item.code} 发布开关`}
                    />
                    <span className={item.status === 'published' ? 'is-live' : 'is-draft'}>
                      {item.status === 'published' ? '已发布' : '未发布'}
                    </span>
                  </div>
                ),
            },
            {
              title: '兑换记录',
              key: 'usage',
              width: 220,
              render: (_, item) =>
                item.used ? (
                  <div className="admin-two-line">
                    <strong>@{item.usedBy ?? '未知用户'}</strong>
                    <span className="mono">{formatDateTime(item.usedAt)} 兑换</span>
                  </div>
                ) : (
                  <span className="admin-muted">尚未兑换</span>
                ),
            },
            {
              title: '创建时间',
              dataIndex: 'createdAt',
              width: 134,
              render: (value: string) => (
                <span className="mono admin-muted admin-nowrap">{formatDateTime(value)}</span>
              ),
            },
          ]}
        />
        <p className="admin-table-note">
          兑换码不记名、一次性使用：生成后可选择立即发布或保存为草稿；发布后用户可在创作台「积分明细」中输入兑换码即时到账；已兑换记录不可修改发布状态。
        </p>
      </div>

      {generateOpen && (
        <GenerateRedeemModal
          onClose={() => setGenerateOpen(false)}
          onGenerated={() => void load(true)}
          onUnauthorized={onUnauthorized}
        />
      )}
    </div>
  );
}

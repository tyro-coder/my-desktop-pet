import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  App as AntdApp,
  Button,
  Form,
  Input,
  Modal,
  Skeleton,
  Switch,
  Table,
  Tooltip,
} from 'antd';
import { EditOutlined, PlusOutlined, ReloadOutlined, SearchOutlined } from '@ant-design/icons';
import { formatDateTime } from '../lib/api';
import { errorMessage, isUnauthorized, opsApi } from './adminApi';

interface AdminSpecies {
  id: number;
  key: string;
  label: string;
  status: 'active' | 'disabled';
  sortOrder: number;
  petCount: number;
  actionCount: number;
  createdAt: string;
  updatedAt: string;
}

interface SpeciesListResponse {
  items: AdminSpecies[];
}

function SpeciesFormModal({
  species,
  onClose,
  onSaved,
  onUnauthorized,
}: {
  species: AdminSpecies | null;
  onClose: () => void;
  onSaved: () => void;
  onUnauthorized: () => void;
}) {
  const { message } = AntdApp.useApp();
  const [form] = Form.useForm<{ key: string; label: string }>();
  const [saving, setSaving] = useState(false);
  const isEdit = Boolean(species);

  const handleOk = async () => {
    if (saving) return;
    let values: { key: string; label: string };
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    setSaving(true);
    try {
      if (species) {
        await opsApi(`/species/${species.id}`, {
          method: 'PATCH',
          body: { label: values.label.trim() },
        });
        message.success(`物种「${values.label.trim()}」已保存`);
      } else {
        await opsApi('/species', {
          method: 'POST',
          body: { key: values.key.trim(), label: values.label.trim() },
        });
        message.success(`物种「${values.label.trim()}」已新增`);
      }
      onSaved();
      onClose();
    } catch (err) {
      if (isUnauthorized(err)) {
        onUnauthorized();
        return;
      }
      message.error(errorMessage(err, '保存物种失败，请稍后再试'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      width={460}
      title={species ? `编辑物种 · ${species.label}` : '新增宠物物种'}
      okText={species ? '保存修改' : '新增物种'}
      cancelText="取消"
      confirmLoading={saving}
      maskClosable={!saving}
      onOk={() => void handleOk()}
      onCancel={() => {
        if (!saving) onClose();
      }}
      destroyOnHidden
    >
      <p className="admin-modal-note">
        {species
          ? '物种标识创建后不可修改；名称更新后会同步到创作台与动作管理的物种显示。'
          : '新增物种后会立即出现在创作台的宠物物种选择中（纯文字展示），可在动作管理中为该物种配置动作与生成提示词。'}
      </p>
      <Form
        form={form}
        layout="vertical"
        requiredMark={false}
        style={{ marginTop: 14 }}
        initialValues={{ key: species?.key ?? '', label: species?.label ?? '' }}
      >
        <Form.Item
          name="key"
          label="物种标识（英文小写，创建后不可修改）"
          rules={[
            { required: true, message: '请输入物种标识' },
            { min: 2, message: '物种标识至少 2 位' },
            { max: 24, message: '物种标识最多 24 位' },
            {
              pattern: /^[a-z][a-z0-9_]{1,23}$/,
              message: '以小写字母开头，仅可包含小写字母、数字与下划线',
            },
          ]}
          extra={species ? '物种标识用于动作 ID 与 .pet 命名，不支持修改。' : '例如 rabbit、hamster、bird、turtle。'}
        >
          <Input
            placeholder="例如 rabbit"
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            disabled={isEdit}
            maxLength={24}
          />
        </Form.Item>
        <Form.Item
          name="label"
          label="物种名称（C 端展示文字）"
          rules={[
            { required: true, whitespace: true, message: '请输入物种名称' },
            { max: 12, message: '物种名称最多 12 个字' },
          ]}
        >
          <Input placeholder="例如 兔子、仓鼠" maxLength={12} />
        </Form.Item>
      </Form>
    </Modal>
  );
}

export function SpeciesPage({ onUnauthorized }: { onUnauthorized: () => void }) {
  const { message } = AntdApp.useApp();
  const [data, setData] = useState<SpeciesListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [keyword, setKeyword] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<AdminSpecies | null>(null);
  const [togglingId, setTogglingId] = useState<number | null>(null);

  const load = useCallback(
    async (silent = false) => {
      if (silent) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const res = await opsApi<SpeciesListResponse>('/species');
        setData(res);
      } catch (err) {
        if (isUnauthorized(err)) {
          onUnauthorized();
          return;
        }
        const msg = errorMessage(err, '物种列表加载失败');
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

  const handleToggleStatus = async (item: AdminSpecies, active: boolean) => {
    if (togglingId !== null) return;
    setTogglingId(item.id);
    try {
      await opsApi(`/species/${item.id}`, {
        method: 'PATCH',
        body: { status: active ? 'active' : 'disabled' },
      });
      message.success(
        active
          ? `物种「${item.label}」已启用，C 端可重新选择`
          : `物种「${item.label}」已停用，C 端新宠物不可再选择`,
      );
      await load(true);
    } catch (err) {
      if (isUnauthorized(err)) {
        onUnauthorized();
        return;
      }
      message.error(errorMessage(err, '物种状态更新失败'));
    } finally {
      setTogglingId(null);
    }
  };

  const filtered = useMemo(() => {
    const list = data?.items ?? [];
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((item) =>
      `${item.key} ${item.label}`.toLowerCase().includes(kw),
    );
  }, [data, keyword]);

  if (loading && !data) {
    return (
      <div className="admin-card">
        <Skeleton active paragraph={{ rows: 6 }} />
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="admin-card admin-error-card">
        <strong>物种列表暂时没有加载出来</strong>
        <p>{error}</p>
        <Button type="primary" onClick={() => void load()}>
          重新加载
        </Button>
      </div>
    );
  }

  return (
    <div className="admin-species">
      <div className="admin-invites__rules admin-species__banner">
        <span className="mono">SPECIES RULES · 物种说明</span>
        <p>
          新增物种后会立即出现在创作台的宠物物种选择中，C 端只用<strong>文字</strong>展示物种名称，不使用物种图片。
          可在动作管理中为该物种新建动作并填写专属提示词，生成时将按百炼配置实际产出首帧与视频；停用物种后新宠物不可再选择，已创建的宠物不受影响。
        </p>
      </div>

      <div className="admin-toolbar">
        <div className="admin-toolbar__filters">
          <Input
            allowClear
            prefix={<SearchOutlined style={{ color: '#8b8071' }} />}
            placeholder="搜索物种名称或标识"
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            style={{ width: 240 }}
          />
        </div>
        <div className="admin-toolbar__right">
          <Button icon={<ReloadOutlined />} loading={refreshing} onClick={() => void load(true)}>
            刷新
          </Button>
          <Button
            type="primary"
            icon={<PlusOutlined />}
            onClick={() => {
              setEditing(null);
              setFormOpen(true);
            }}
          >
            新增物种
          </Button>
        </div>
      </div>

      <div className="admin-card admin-card--table">
        <Table<AdminSpecies>
          rowKey="id"
          size="middle"
          dataSource={filtered}
          scroll={{ x: 720 }}
          pagination={{
            pageSize: 12,
            showSizeChanger: false,
            showTotal: (total) => `共 ${total} 个物种`,
          }}
          locale={{ emptyText: '没有符合条件的物种' }}
          columns={[
            {
              title: '物种标识',
              dataIndex: 'key',
              width: 170,
              render: (key: string) => <span className="mono admin-release-version">{key}</span>,
            },
            {
              title: '物种名称',
              dataIndex: 'label',
              width: 150,
              render: (label: string) => <strong>{label}</strong>,
            },
            {
              title: '宠物数量',
              dataIndex: 'petCount',
              width: 110,
              align: 'right',
              render: (count: number) => <span className="mono">{count}</span>,
            },
            {
              title: '动作数量',
              dataIndex: 'actionCount',
              width: 110,
              align: 'right',
              render: (count: number) => <span className="mono">{count}</span>,
            },
            {
              title: '状态',
              key: 'status',
              width: 140,
              render: (_, item) => (
                <div className="admin-status-switch">
                  <Switch
                    size="small"
                    checked={item.status === 'active'}
                    loading={togglingId === item.id}
                    disabled={togglingId !== null && togglingId !== item.id}
                    onChange={(checked) => void handleToggleStatus(item, checked)}
                    aria-label={`${item.label} 启用开关`}
                  />
                  <span className={item.status === 'active' ? 'is-live' : 'is-draft'}>
                    {item.status === 'active' ? '启用中' : '已停用'}
                  </span>
                </div>
              ),
            },
            {
              title: '创建时间',
              dataIndex: 'createdAt',
              width: 150,
              render: (value: string) => (
                <Tooltip title={formatDateTime(value)}>
                  <span className="mono admin-muted admin-nowrap">{formatDateTime(value)}</span>
                </Tooltip>
              ),
            },
            {
              title: '操作',
              key: 'ops',
              width: 96,
              fixed: 'right',
              render: (_, item) => (
                <div className="admin-row-ops">
                  <Button
                    size="small"
                    type="text"
                    icon={<EditOutlined />}
                    onClick={() => {
                      setEditing(item);
                      setFormOpen(true);
                    }}
                  >
                    编辑
                  </Button>
                </div>
              ),
            },
          ]}
        />
        <p className="admin-table-note">
          默认内置猫 / 狗两个物种；物种标识用于动作 ID 与 .pet 文件命名，创建后不可修改。新增物种后，C 端宠物表单纯文字展示物种，动作管理可按该物种新建动作。
        </p>
      </div>

      {formOpen && (
        <SpeciesFormModal
          key={editing?.id ?? 'new'}
          species={editing}
          onClose={() => {
            setFormOpen(false);
            setEditing(null);
          }}
          onSaved={() => void load(true)}
          onUnauthorized={onUnauthorized}
        />
      )}
    </div>
  );
}

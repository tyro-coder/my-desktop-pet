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
  Tag,
  Tooltip,
} from 'antd';
import { EditOutlined, PlusOutlined, ReloadOutlined, SearchOutlined } from '@ant-design/icons';
import { formatDateTime } from '../lib/api';
import { errorMessage, isUnauthorized, opsApi } from './adminApi';
import { chinesePromptRule, PROMPT_MAX_LENGTH } from './promptRules';

const { TextArea } = Input;

interface AdminSpecies {
  id: number;
  key: string;
  label: string;
  subjectPrompt: string;
  framePrompt: string;
  videoPrompt: string;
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

interface SpeciesFormValues {
  key: string;
  label: string;
  subjectPrompt: string;
  framePrompt: string;
  videoPrompt: string;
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
  const [form] = Form.useForm<SpeciesFormValues>();
  const [saving, setSaving] = useState(false);
  const isEdit = Boolean(species);

  const handleOk = async () => {
    if (saving) return;
    let values: SpeciesFormValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    const payload = {
      ...(isEdit ? {} : { key: values.key.trim() }),
      label: values.label.trim(),
      subjectPrompt: (values.subjectPrompt ?? '').trim(),
      framePrompt: (values.framePrompt ?? '').trim(),
      videoPrompt: (values.videoPrompt ?? '').trim(),
    };
    setSaving(true);
    try {
      if (species) {
        await opsApi(`/species/${species.id}`, {
          method: 'PATCH',
          body: payload,
        });
        message.success(`物种「${values.label.trim()}」已保存`);
      } else {
        await opsApi('/species', {
          method: 'POST',
          body: payload,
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
      width={680}
      title={species ? `编辑物种 · ${species.label}` : '新增宠物物种'}
      okText={species ? '保存修改' : '新增物种'}
      cancelText="取消"
      confirmLoading={saving}
      maskClosable={!saving}
      closable={!saving}
      onOk={() => void handleOk()}
      onCancel={() => {
        if (!saving) onClose();
      }}
      destroyOnHidden
    >
      <p className="admin-modal-note">
        {species
          ? '物种标识创建后不可修改；名称更新后会同步到创作台与动作管理的物种显示。下方为该物种的公共提示词，生成该物种的首帧与视频时自动拼接。'
          : '新增物种后会立即出现在创作台的宠物物种选择中（纯文字展示）。每个物种维护一套公共提示词；下方留空时会按物种名称自动生成默认内容，创建后仍可随时修改。'}
      </p>
      <Form
        form={form}
        layout="vertical"
        requiredMark={false}
        style={{ marginTop: 14 }}
        initialValues={{
          key: species?.key ?? '',
          label: species?.label ?? '',
          subjectPrompt: species?.subjectPrompt ?? '',
          framePrompt: species?.framePrompt ?? '',
          videoPrompt: species?.videoPrompt ?? '',
        }}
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

        <div className="admin-modal-divider">
          <span className="mono">SPECIES COMMON PROMPTS · 物种公共提示词</span>
          <p>
            每个物种独立维护，仅支持中文（不能包含英文字母）。与物种无关的统一视频约束（首尾帧一致、无缝循环、无音频）和统一负面提示词在「百炼与公共提示词」页面维护。
          </p>
        </div>

        <Form.Item
          name="subjectPrompt"
          label="物种主体约束（图生图 · 保留该物种主角特征 · 去除非本体物件）"
          rules={[chinesePromptRule('物种主体约束', isEdit)]}
          extra={
            isEdit
              ? '以用户上传的参考照片图生图，保留该物种主角关键特征；去除牵引绳、项圈等外部物件，保留宠物衣物。'
              : '留空将按物种名称自动生成默认模板。'
          }
        >
          <TextArea
            rows={4}
            maxLength={PROMPT_MAX_LENGTH}
            showCount
            placeholder={isEdit ? undefined : '留空将按物种名称自动生成默认物种主体约束'}
          />
        </Form.Item>

        <Form.Item
          name="framePrompt"
          label="物种首帧规范（透明背景 · 构图 · 光线）"
          rules={[chinesePromptRule('物种首帧规范', isEdit)]}
          extra={
            isEdit
              ? '该物种首帧图的棚拍质感、透明背景、主体占比、四周留白、正方形构图与边界约束。'
              : '留空将按物种名称自动生成默认模板。'
          }
        >
          <TextArea
            rows={4}
            maxLength={PROMPT_MAX_LENGTH}
            showCount
            placeholder={isEdit ? undefined : '留空将按物种名称自动生成默认物种首帧规范'}
          />
        </Form.Item>

        <Form.Item
          name="videoPrompt"
          label="物种视频约束（锁定该物种身份与外貌）"
          rules={[chinesePromptRule('物种视频约束', isEdit)]}
          extra={
            isEdit
              ? '该物种在全片中的身份特征、毛色花纹、脸部、眼睛、耳朵、体型与尾巴一致性约束；统一的循环与无音频要求无需在此重复。'
              : '留空将按物种名称自动生成默认模板。'
          }
        >
          <TextArea
            rows={4}
            maxLength={PROMPT_MAX_LENGTH}
            showCount
            placeholder={isEdit ? undefined : '留空将按物种名称自动生成默认物种视频约束'}
          />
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
          每个物种在此维护一套<strong>物种公共提示词</strong>（主体约束、首帧规范、视频身份约束），生成时自动与<strong>统一视频公共约束</strong>及动作专属提示词拼接；动作管理可为该物种新建动作并填写专属提示词。停用物种后新宠物不可再选择，已创建的宠物不受影响。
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
          scroll={{ x: 900 }}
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
              title: '物种公共提示词',
              key: 'prompts',
              width: 170,
              render: (_, item) => (
                <Tooltip
                  title={
                    <div style={{ maxWidth: 420, whiteSpace: 'pre-wrap' }}>
                      <div>主体约束：{item.subjectPrompt}</div>
                      <div style={{ marginTop: 6 }}>首帧规范：{item.framePrompt}</div>
                      <div style={{ marginTop: 6 }}>视频约束：{item.videoPrompt}</div>
                    </div>
                  }
                >
                  <Tag color="green" style={{ cursor: 'help' }}>
                    主体 / 首帧 / 视频已配置
                  </Tag>
                </Tooltip>
              ),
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
          默认内置猫 / 狗两个物种（各自带一套默认物种公共提示词，可在编辑中修改）；物种标识用于动作 ID 与 .pet 文件命名，创建后不可修改。新增物种会自动生成默认物种公共提示词模板，C 端宠物表单纯文字展示物种，动作管理可按该物种新建动作。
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

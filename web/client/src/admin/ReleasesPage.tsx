import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  App as AntdApp,
  Button,
  Form,
  Input,
  Modal,
  Popconfirm,
  Radio,
  Segmented,
  Skeleton,
  Switch,
  Table,
  Tooltip,
  Upload,
} from 'antd';
import {
  CheckOutlined,
  CopyOutlined,
  DeleteOutlined,
  EditOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
  UploadOutlined,
} from '@ant-design/icons';
import { copyText, formatDateTime } from '../lib/api';
import { errorMessage, isUnauthorized, opsApi } from './adminApi';

type ReleasePlatform = 'mac' | 'win';
type ReleaseFilter = 'all' | 'published' | 'draft';

interface AdminRelease {
  id: number;
  platform: ReleasePlatform;
  version: string;
  downloadUrl: string;
  sourceUrl: string;
  hasFile: boolean;
  fileName: string | null;
  fileSize: number;
  fileType: string | null;
  notes: string;
  status: 'draft' | 'published';
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  createdBy: string | null;
}

interface ReleasesListResponse {
  items: AdminRelease[];
  summary: {
    total: number;
    published: number;
    draft: number;
    current: {
      mac: AdminRelease | null;
      win: AdminRelease | null;
    };
  };
}

const PLATFORM_LABEL: Record<ReleasePlatform, string> = {
  mac: 'Mac',
  win: 'Windows',
};

function formatVersion(version: string): string {
  return /^v/i.test(version) ? version : `v${version}`;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

const INSTALLER_ACCEPT = '.dmg,.pkg,.msi,.exe,.zip,.appimage,.deb';
const INSTALLER_MAX_BYTES = 500 * 1024 * 1024;

function PlatformPill({ platform }: { platform: ReleasePlatform }) {
  return (
    <span className={`admin-release-platform admin-release-platform--${platform}`}>
      <i aria-hidden="true" />
      {platform === 'mac' ? 'Mac' : 'Windows'}
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/* 新建 / 编辑版本弹窗                                                          */
/* -------------------------------------------------------------------------- */

function ReleaseFormModal({
  release,
  onClose,
  onSaved,
  onUnauthorized,
}: {
  release: AdminRelease | null;
  onClose: () => void;
  onSaved: () => void;
  onUnauthorized: () => void;
}) {
  const { message } = AntdApp.useApp();
  const [form] = Form.useForm<{
    platform: ReleasePlatform;
    version: string;
    downloadUrl: string;
    notes: string;
    publish: boolean;
  }>();
  const [file, setFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const [removingFile, setRemovingFile] = useState(false);
  const isEdit = Boolean(release);

  const handleRemoveFile = async () => {
    if (!release || removingFile) return;
    setRemovingFile(true);
    try {
      await opsApi<{ release: AdminRelease }>(`/releases/${release.id}/file`, { method: 'DELETE' });
      message.success('已移除安装包，后续将使用填写的下载链接');
      onSaved();
      onClose();
    } catch (err) {
      if (isUnauthorized(err)) {
        onUnauthorized();
        return;
      }
      message.error(errorMessage(err, '移除安装包失败'));
    } finally {
      setRemovingFile(false);
    }
  };

  const handleOk = async () => {
    if (saving) return;
    let values: {
      platform: ReleasePlatform;
      version: string;
      downloadUrl: string;
      notes: string;
      publish: boolean;
    };
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    const version = values.version.trim();
    const downloadUrl = (values.downloadUrl ?? '').trim();
    const notes = (values.notes ?? '').trim();
    if (!file && !release?.hasFile && !downloadUrl) {
      message.error('请填写下载链接，或上传安装包文件');
      return;
    }
    setSaving(true);
    try {
      if (release) {
        await opsApi<{ release: AdminRelease }>(`/releases/${release.id}`, {
          method: 'PATCH',
          body: { version, downloadUrl, notes },
        });
        if (file) {
          const formData = new FormData();
          formData.append('file', file, file.name);
          await opsApi<{ release: AdminRelease }>(`/releases/${release.id}/file`, {
            method: 'POST',
            formData,
          });
        }
        message.success(`已保存 ${PLATFORM_LABEL[release.platform]} ${formatVersion(version)}`);
        onSaved();
        onClose();
        return;
      }

      if (file) {
        const created = await opsApi<{ release: AdminRelease }>('/releases', {
          method: 'POST',
          body: { platform: values.platform, version, downloadUrl: '', notes, publish: false },
        });
        try {
          const formData = new FormData();
          formData.append('file', file, file.name);
          await opsApi<{ release: AdminRelease }>(`/releases/${created.release.id}/file`, {
            method: 'POST',
            formData,
          });
          if (values.publish) {
            await opsApi<{ release: AdminRelease }>(`/releases/${created.release.id}/publish`, {
              method: 'PATCH',
              body: { published: true },
            });
          }
        } catch (uploadError) {
          await opsApi(`/releases/${created.release.id}`, { method: 'DELETE' }).catch(() => undefined);
          throw uploadError;
        }
        message.success(
          values.publish
            ? `${PLATFORM_LABEL[values.platform]} ${formatVersion(version)} 已上传安装包并设为当前版本`
            : `${PLATFORM_LABEL[values.platform]} ${formatVersion(version)} 已上传安装包并保存为草稿`,
        );
      } else {
        await opsApi<{ release: AdminRelease }>('/releases', {
          method: 'POST',
          body: { platform: values.platform, version, downloadUrl, notes, publish: values.publish },
        });
        message.success(
          values.publish
            ? `${PLATFORM_LABEL[values.platform]} ${formatVersion(version)} 已创建并设为当前版本`
            : `${PLATFORM_LABEL[values.platform]} ${formatVersion(version)} 已保存为未发布草稿`,
        );
      }
      onSaved();
      onClose();
    } catch (err) {
      if (isUnauthorized(err)) {
        onUnauthorized();
        return;
      }
      message.error(errorMessage(err, '保存版本失败，请稍后再试'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      width={560}
      title={release ? `编辑版本 · ${PLATFORM_LABEL[release.platform]}` : '新建下载版本'}
      okText={isEdit ? '保存修改' : '保存版本'}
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
        {isEdit
          ? '平台创建后不可修改。可上传新的安装包替换原文件，或填写外部下载链接；上传安装包后会生成永久稳定的下载地址。'
          : '同一平台同一时间只有一个当前发布版本；发布新版本会自动将旧版本下架为草稿并保留在列表中，可随时重新发布回滚。推荐直接上传安装包，系统会自动生成永久下载链接。'}
      </p>
      <Form
        form={form}
        layout="vertical"
        requiredMark={false}
        style={{ marginTop: 14 }}
        initialValues={{
          platform: release?.platform ?? 'mac',
          version: release?.version ?? '',
          downloadUrl: release?.sourceUrl ?? '',
          notes: release?.notes ?? '',
          publish: true,
        }}
      >
        <Form.Item
          name="platform"
          label="平台"
          rules={[{ required: true, message: '请选择平台' }]}
          extra={isEdit ? '平台创建后不可修改，如需更换请新建版本。' : undefined}
        >
          <Radio.Group optionType="button" buttonStyle="solid" disabled={isEdit} aria-label="平台">
            <Radio.Button value="mac">Mac 平台</Radio.Button>
            <Radio.Button value="win">Windows 平台</Radio.Button>
          </Radio.Group>
        </Form.Item>
        <Form.Item
          name="version"
          label="版本号"
          rules={[
            { required: true, whitespace: true, message: '请输入版本号' },
            { max: 32, message: '版本号最多 32 个字符' },
            {
              pattern: /^[A-Za-z0-9][A-Za-z0-9._+-]*$/,
              message: '版本号只能包含字母、数字、点、下划线、加号和连字符',
            },
          ]}
        >
          <Input placeholder="例如：0.1.2 或 v0.1.2" autoComplete="off" spellCheck={false} maxLength={32} />
        </Form.Item>

        <Form.Item
          label="上传安装包文件（推荐，最大 500MB）"
          extra={
            isEdit && release?.hasFile
              ? `当前已上传：${release.fileName ?? '安装包'}（${formatBytes(release.fileSize)}）；重新选择文件会替换原安装包。`
              : '支持 dmg / pkg / msi / exe / zip / AppImage / deb。上传后下载链接为永久地址，不随签名链接过期。'
          }
        >
          <Upload
            accept={INSTALLER_ACCEPT}
            maxCount={1}
            fileList={
              file
                ? [{ uid: 'installer-file', name: file.name, size: file.size, status: 'done' as const }]
                : []
            }
            beforeUpload={(candidate) => {
              if (candidate.size > INSTALLER_MAX_BYTES) {
                message.error('安装包不能超过 500MB');
                return Upload.LIST_IGNORE;
              }
              setFile(candidate);
              return false;
            }}
            onRemove={() => {
              setFile(null);
              return false;
            }}
            disabled={saving || removingFile}
          >
            <Button icon={<UploadOutlined />} disabled={saving || removingFile}>
              选择安装包文件
            </Button>
          </Upload>
          {isEdit && release?.hasFile && (
            <div style={{ marginTop: 8 }}>
              <Button
                size="small"
                danger
                type="link"
                style={{ padding: 0 }}
                loading={removingFile}
                disabled={saving}
                onClick={() => void handleRemoveFile()}
              >
                移除已上传安装包，改用外部下载链接
              </Button>
            </div>
          )}
        </Form.Item>

        <Form.Item
          name="downloadUrl"
          label="下载链接（可选；未上传安装包时必填）"
          rules={[
            { max: 500, message: '下载链接最多 500 个字符' },
            {
              validator: async (_rule, value?: string) => {
                const text = (value ?? '').trim();
                if (!text) return;
                if (!/^(https?:\/\/\S+|\/\S+)$/i.test(text)) {
                  throw new Error('请输入 http(s) 开头的完整链接，或以 / 开头的站内路径');
                }
              },
            },
          ]}
          extra={
            isEdit && release?.hasFile
              ? '已上传安装包时此字段仅作为备用；如需改用外部链接，请先移除已上传安装包。'
              : '也可以填写已有的安装包下载地址，例如 COS 公网链接。'
          }
        >
          <Input
            placeholder="例如：https://downloads.example.com/animapet-0.1.2.dmg"
            autoComplete="off"
            spellCheck={false}
          />
        </Form.Item>
        <Form.Item
          name="notes"
          label="更新说明（可选，最多 200 字）"
          rules={[{ max: 200, message: '更新说明最多 200 个字' }]}
        >
          <Input.TextArea
            rows={2}
            maxLength={200}
            showCount
            placeholder="例如：macOS Universal 安装包（Apple Silicon / Intel）"
          />
        </Form.Item>
        {!isEdit && (
          <Form.Item
            name="publish"
            label="发布设置"
            valuePropName="checked"
            extra="开启后立即成为该平台的当前下载版本；关闭则保存为未发布草稿，稍后可在列表中发布。"
          >
            <Switch checkedChildren="立即发布" unCheckedChildren="保存草稿" aria-label="立即发布" />
          </Form.Item>
        )}
      </Form>
    </Modal>
  );
}

/* -------------------------------------------------------------------------- */
/* 下载与版本管理页                                                             */
/* -------------------------------------------------------------------------- */

export function ReleasesPage({ onUnauthorized }: { onUnauthorized: () => void }) {
  const { message } = AntdApp.useApp();
  const [data, setData] = useState<ReleasesListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<ReleaseFilter>('all');
  const [keyword, setKeyword] = useState('');
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<AdminRelease | null>(null);
  const [publishingId, setPublishingId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);

  const load = useCallback(
    async (silent = false) => {
      if (silent) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const res = await opsApi<ReleasesListResponse>('/releases');
        setData(res);
      } catch (err) {
        if (isUnauthorized(err)) {
          onUnauthorized();
          return;
        }
        const msg = errorMessage(err, '下载版本列表加载失败');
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

  const openCreate = () => {
    setEditing(null);
    setFormOpen(true);
  };

  const openEdit = (item: AdminRelease) => {
    setEditing(item);
    setFormOpen(true);
  };

  const closeForm = () => {
    setFormOpen(false);
    setEditing(null);
  };

  const handleCopyUrl = async (item: AdminRelease) => {
    const link = item.downloadUrl.startsWith('/')
      ? `${window.location.origin}${item.downloadUrl}`
      : item.downloadUrl;
    const ok = await copyText(link);
    if (!ok) {
      message.error('复制失败，请手动选中文字复制');
      return;
    }
    setCopiedId(item.id);
    window.setTimeout(() => setCopiedId((current) => (current === item.id ? null : current)), 1800);
    message.success('下载链接已复制');
  };

  const handleTogglePublish = async (item: AdminRelease, checked: boolean) => {
    if (publishingId !== null) return;
    setPublishingId(item.id);
    try {
      await opsApi<{ release: AdminRelease }>(`/releases/${item.id}/publish`, {
        method: 'PATCH',
        body: { published: checked },
      });
      message.success(
        checked
          ? `已设为 ${PLATFORM_LABEL[item.platform]} 当前版本 ${formatVersion(item.version)}`
          : `已下架 ${PLATFORM_LABEL[item.platform]} ${formatVersion(item.version)}`,
      );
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

  const handleDelete = async (item: AdminRelease) => {
    if (deletingId !== null) return;
    setDeletingId(item.id);
    try {
      await opsApi<{ ok: boolean }>(`/releases/${item.id}`, { method: 'DELETE' });
      message.success(`已删除 ${PLATFORM_LABEL[item.platform]} ${formatVersion(item.version)}`);
      await load(true);
    } catch (err) {
      if (isUnauthorized(err)) {
        onUnauthorized();
        return;
      }
      message.error(errorMessage(err, '删除版本失败'));
    } finally {
      setDeletingId(null);
    }
  };

  const filtered = useMemo(() => {
    const list = data?.items ?? [];
    const kw = keyword.trim().toLowerCase();
    return list.filter((item) => {
      if (filter !== 'all' && item.status !== filter) return false;
      if (kw) {
        const haystack = `${PLATFORM_LABEL[item.platform]} ${item.version} ${item.notes} ${item.downloadUrl} ${item.sourceUrl} ${item.fileName ?? ''} ${item.createdBy ?? ''}`.toLowerCase();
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
        <strong>下载版本列表暂时没有加载出来</strong>
        <p>{error}</p>
        <Button type="primary" onClick={() => void load()}>
          重新加载
        </Button>
      </div>
    );
  }

  const summary = data?.summary;

  return (
    <div className="admin-releases admin-redeem">
      {summary && (
        <div className="admin-invites__summary">
          <div className="admin-invites__stats">
            <div className="admin-invite-stat admin-invite-stat--ink">
              <span className="mono">TOTAL / 版本总数</span>
              <strong className="serif">{summary.total}</strong>
              <em>
                已发布 {summary.published} · 草稿 {summary.draft}
              </em>
            </div>
            <div className="admin-invite-stat">
              <span className="mono">MAC / 当前版本</span>
              <strong className="serif">
                {summary.current.mac ? formatVersion(summary.current.mac.version) : '未发布'}
              </strong>
              <em>
                {summary.current.mac?.publishedAt
                  ? `发布于 ${formatDateTime(summary.current.mac.publishedAt).slice(0, 10)}`
                  : '尚未发布下载版本'}
              </em>
            </div>
            <div className="admin-invite-stat">
              <span className="mono">WINDOWS / 当前版本</span>
              <strong className="serif">
                {summary.current.win ? formatVersion(summary.current.win.version) : '未发布'}
              </strong>
              <em>
                {summary.current.win?.publishedAt
                  ? `发布于 ${formatDateTime(summary.current.win.publishedAt).slice(0, 10)}`
                  : '尚未发布下载版本'}
              </em>
            </div>
            <div className="admin-invite-stat">
              <span className="mono">DRAFT / 未发布草稿</span>
              <strong className="serif">{summary.draft}</strong>
              <em>保留历史版本，可随时发布回滚</em>
            </div>
          </div>
          <div className="admin-invites__rules">
            <span className="mono">RELEASE RULES · 发布规则</span>
            <p>
              每个平台同一时间只展示<b>一个当前版本</b>；发布新版本会自动下架旧版本为草稿并保留，
              可随时重新发布回滚。品牌介绍页与下载接口只读取当前发布版本。
            </p>
          </div>
        </div>
      )}

      <div className="admin-toolbar">
        <div className="admin-toolbar__filters">
          <Segmented
            value={filter}
            onChange={(value) => setFilter(value as ReleaseFilter)}
            options={[
              { label: '全部', value: 'all' },
              { label: '当前发布', value: 'published' },
              { label: '未发布草稿', value: 'draft' },
            ]}
          />
          <Input
            allowClear
            prefix={<SearchOutlined style={{ color: '#8b8071' }} />}
            placeholder="搜索版本号 / 平台 / 链接 / 说明"
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            style={{ width: 260 }}
          />
        </div>
        <div className="admin-toolbar__right">
          <Button icon={<ReloadOutlined />} loading={refreshing} onClick={() => void load(true)}>
            刷新
          </Button>
          <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
            新建版本
          </Button>
        </div>
      </div>

      <div className="admin-card admin-card--table">
        <Table<AdminRelease>
          rowKey="id"
          size="middle"
          dataSource={filtered}
          scroll={{ x: 900 }}
          pagination={{
            pageSize: 10,
            showSizeChanger: false,
            showTotal: (total) => `共 ${total} 个版本`,
          }}
          locale={{ emptyText: '没有符合条件的版本' }}
          columns={[
            {
              title: '平台',
              key: 'platform',
              width: 112,
              render: (_, item) => <PlatformPill platform={item.platform} />,
            },
            {
              title: '版本',
              key: 'version',
              width: 82,
              render: (_, item) => (
                <strong className="mono admin-release-version">{formatVersion(item.version)}</strong>
              ),
            },
            {
              title: '下载链接',
              key: 'downloadUrl',
              width: 170,
              render: (_, item) => (
                <div className="admin-release-url-cell">
                  <Tooltip title={item.downloadUrl}>
                    <a
                      className="admin-release-url"
                      href={item.downloadUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {item.downloadUrl}
                    </a>
                  </Tooltip>
                  <span className="admin-muted" style={{ fontSize: 11, display: 'block', marginTop: 2 }}>
                    {item.hasFile
                      ? `已上传：${item.fileName ?? '安装包'} · ${formatBytes(item.fileSize)}`
                      : '外部下载链接'}
                  </span>
                  <Tooltip title={copiedId === item.id ? '已复制' : '复制下载链接'}>
                    <Button
                      size="small"
                      type="text"
                      icon={copiedId === item.id ? <CheckOutlined /> : <CopyOutlined />}
                      onClick={() => void handleCopyUrl(item)}
                      aria-label={`复制 ${PLATFORM_LABEL[item.platform]} ${formatVersion(item.version)} 下载链接`}
                    />
                  </Tooltip>
                </div>
              ),
            },
            {
              title: '更新说明',
              dataIndex: 'notes',
              width: 146,
              render: (notes: string) =>
                notes ? (
                  <Tooltip title={notes}>
                    <span className="admin-batch-text">{notes}</span>
                  </Tooltip>
                ) : (
                  <span className="admin-muted">—</span>
                ),
            },
            {
              title: '状态',
              key: 'status',
              width: 118,
              render: (_, item) => (
                <div className="admin-status-switch">
                  <Switch
                    size="small"
                    checked={item.status === 'published'}
                    loading={publishingId === item.id}
                    disabled={publishingId !== null && publishingId !== item.id}
                    onChange={(checked) => void handleTogglePublish(item, checked)}
                    aria-label={`${PLATFORM_LABEL[item.platform]} ${formatVersion(item.version)} 当前版本开关`}
                  />
                  <span className={item.status === 'published' ? 'is-live' : 'is-draft'}>
                    {item.status === 'published' ? '当前版本' : '未发布'}
                  </span>
                </div>
              ),
            },
            {
              title: '发布时间',
              dataIndex: 'publishedAt',
              width: 128,
              render: (value: string | null) =>
                value ? (
                  <span className="mono admin-muted admin-nowrap">{formatDateTime(value)}</span>
                ) : (
                  <span className="admin-muted">—</span>
                ),
            },
            {
              title: '操作',
              key: 'ops',
              width: 156,
              fixed: 'right',
              render: (_, item) => (
                <div className="admin-row-ops">
                  <Button
                    size="small"
                    type="text"
                    icon={<EditOutlined />}
                    onClick={() => openEdit(item)}
                  >
                    编辑
                  </Button>
                  <Popconfirm
                    title={`删除 ${PLATFORM_LABEL[item.platform]} ${formatVersion(item.version)}？`}
                    description={
                      item.status === 'published'
                        ? '这是当前发布版本，删除后品牌介绍页将不再展示该平台下载入口。'
                        : '删除后不可恢复。'
                    }
                    okText="删除"
                    cancelText="取消"
                    okButtonProps={{ danger: true }}
                    onConfirm={() => void handleDelete(item)}
                  >
                    <Button
                      size="small"
                      type="text"
                      danger
                      icon={<DeleteOutlined />}
                      loading={deletingId === item.id}
                      disabled={deletingId !== null && deletingId !== item.id}
                    >
                      删除
                    </Button>
                  </Popconfirm>
                </div>
              ),
            },
          ]}
        />
        <p className="admin-table-note">
          每个平台同一时间只展示一个当前版本；发布新版本时旧版本自动变为未发布草稿并保留在列表中，可随时重新发布回滚。删除当前版本会让品牌介绍页暂时隐藏该平台下载入口。
        </p>
      </div>

      {formOpen && (
        <ReleaseFormModal
          key={editing?.id ?? 'new'}
          release={editing}
          onClose={closeForm}
          onSaved={() => void load(true)}
          onUnauthorized={onUnauthorized}
        />
      )}
    </div>
  );
}

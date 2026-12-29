import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  App as AntdApp,
  Button,
  Col,
  Form,
  Input,
  InputNumber,
  Modal,
  Progress,
  Radio,
  Row,
  Segmented,
  Select,
  Skeleton,
  Switch,
  Table,
  Tag,
  Tooltip,
  Upload,
} from 'antd';
import {
  EditOutlined,
  ExperimentOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
  UploadOutlined,
} from '@ant-design/icons';
import {
  errorMessage,
  isUnauthorized,
  opsApi,
  type ActionsResponse,
  type AdminAction,
  type FixtureGroup,
  type FixtureOption,
  type FixtureSpecies,
  type Species,
  type TestJob,
} from './adminApi';
import { chinesePromptRule, PROMPT_MAX_LENGTH } from './promptRules';

const { TextArea } = Input;

function findFixture(
  groups: FixtureGroup[] | undefined,
  fixtureSpecies: FixtureSpecies,
  key: string,
): FixtureOption | undefined {
  return groups?.find((group) => group.species === fixtureSpecies)?.options.find((option) => option.key === key);
}

/* -------------------------------------------------------------------------- */
/* 积分快捷编辑                                                                */
/* -------------------------------------------------------------------------- */

function CreditInput({
  value,
  ariaLabel,
  onCommit,
}: {
  value: number;
  ariaLabel: string;
  onCommit: (next: number) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<number | null>(value);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setDraft(value);
  }, [value]);

  const commit = async () => {
    if (saving) return;
    if (draft == null || draft === value) {
      setDraft(value);
      return;
    }
    if (!Number.isInteger(draft) || draft < 0 || draft > 1000) {
      setDraft(value);
      return;
    }
    setSaving(true);
    const ok = await onCommit(draft);
    if (!ok) setDraft(value);
    setSaving(false);
  };

  return (
    <InputNumber
      size="small"
      min={0}
      max={1000}
      step={1}
      precision={0}
      value={draft}
      disabled={saving}
      aria-label={ariaLabel}
      style={{ width: 64 }}
      onChange={(next) => setDraft(typeof next === 'number' ? next : null)}
      onBlur={() => void commit()}
      onPressEnter={(event) => {
        (event.target as HTMLInputElement).blur();
      }}
    />
  );
}

/* -------------------------------------------------------------------------- */
/* 新建 / 编辑动作弹窗                                                         */
/* -------------------------------------------------------------------------- */

interface ActionFormValues {
  species: Species;
  actionId: string;
  name: string;
  description: string;
  triggerKey: string;
  frameCredits: number;
  videoCredits: number;
  status: 'draft' | 'published';
  promptZh: string;
}

function buildInitialValues(action: AdminAction | null, meta: ActionsResponse | null): ActionFormValues {
  if (action) {
    return {
      species: action.species,
      actionId: action.actionId,
      name: action.name,
      description: action.description,
      triggerKey: action.triggerKey,
      frameCredits: action.frameCredits,
      videoCredits: action.videoCredits,
      status: action.status,
      promptZh: action.promptZh,
    };
  }
  const defaultSpecies =
    meta?.speciesOptions.find((item) => item.status === 'active')?.value ?? 'cat';
  return {
    species: defaultSpecies,
    actionId: '',
    name: '',
    description: '',
    triggerKey: 'idle',
    frameCredits: meta?.defaultCredits?.frame ?? 4,
    videoCredits: meta?.defaultCredits?.video ?? 16,
    status: 'draft',
    promptZh: '',
  };
}

function ActionFormModal({
  open,
  action,
  meta,
  onClose,
  onSaved,
  onUnauthorized,
}: {
  open: boolean;
  action: AdminAction | null;
  meta: ActionsResponse | null;
  onClose: () => void;
  onSaved: (saved: AdminAction, created: boolean) => void;
  onUnauthorized: () => void;
}) {
  const { message } = AntdApp.useApp();
  const [form] = Form.useForm<ActionFormValues>();
  const [saving, setSaving] = useState(false);
  const species =
    Form.useWatch('species', form) ??
    action?.species ??
    meta?.speciesOptions.find((item) => item.status === 'active')?.value ??
    'cat';
  const triggerKey = Form.useWatch('triggerKey', form) ?? action?.triggerKey ?? 'idle';

  const speciesLocked = Boolean(action && action.frameCount > 0);
  const selectedTrigger = meta?.triggerOptions.find((item) => item.value === triggerKey);
  const speciesOptions = meta?.speciesOptions ?? [];

  useEffect(() => {
    if (!open) setSaving(false);
  }, [open]);

  const handleFinish = async (values: ActionFormValues) => {
    if (saving) return;
    setSaving(true);
    try {
      const payload = {
        species: values.species,
        actionId: values.actionId.trim(),
        name: values.name.trim(),
        description: (values.description ?? '').trim(),
        triggerKey: values.triggerKey,
        frameCredits: values.frameCredits,
        videoCredits: values.videoCredits,
        status: values.status,
        promptZh: values.promptZh.trim(),
      };
      const res = action
        ? await opsApi<{ action: AdminAction }>(`/actions/${action.id}`, {
            method: 'PATCH',
            body: payload,
          })
        : await opsApi<{ action: AdminAction }>('/actions', {
            method: 'POST',
            body: payload,
          });
      message.success(action ? `「${res.action.name}」已保存` : `动作「${res.action.name}」已创建`);
      onSaved(res.action, !action);
    } catch (err) {
      if (isUnauthorized(err)) {
        onUnauthorized();
        return;
      }
      message.error(errorMessage(err, '保存失败，请稍后再试'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      width={880}
      title={action ? `编辑动作 · ${action.name}` : '新建动作'}
      okText={action ? '保存修改' : '创建动作'}
      cancelText="取消"
      confirmLoading={saving}
      maskClosable={!saving}
      closable={!saving}
      onOk={() => form.submit()}
      onCancel={() => {
        if (!saving) onClose();
      }}
      destroyOnHidden
      styles={{ body: { maxHeight: '68vh', overflowY: 'auto', paddingRight: 8 } }}
    >
      <p className="admin-modal-note">
        动作 ID 会拼成 <span className="mono">{species}_{'{actionId}'}</span> 作为 .pet 动作包标识；提示词仅后台可见，用于调用百炼生成首帧与视频。
      </p>
      <Form<ActionFormValues>
        key={action ? `edit-${action.id}` : 'create'}
        form={form}
        layout="vertical"
        requiredMark={false}
        initialValues={buildInitialValues(action, meta)}
        onFinish={(values) => void handleFinish(values)}
        style={{ marginTop: 16 }}
      >
        <Row gutter={14}>
          <Col xs={24} md={10}>
            <Form.Item
              name="species"
              label="适用物种"
              rules={[{ required: true, message: '请选择适用物种' }]}
              extra={speciesLocked ? '该动作已有作品生成，物种不可修改' : undefined}
            >
              <Select
                disabled={speciesLocked}
                options={speciesOptions.map((item) => ({
                  value: item.value,
                  label: item.status === 'active' ? item.label : `${item.label}（已停用）`,
                  disabled: item.status !== 'active' && item.value !== action?.species,
                }))}
                placeholder="选择适用物种"
              />
            </Form.Item>
          </Col>
          <Col xs={24} md={7}>
            <Form.Item
              name="actionId"
              label="动作 ID（英文小写）"
              rules={[
                { required: true, message: '请填写动作 ID' },
                { min: 3, message: '动作 ID 至少 3 位' },
                { max: 48, message: '动作 ID 最多 48 位' },
                {
                  pattern: /^[a-z][a-z0-9_]+$/,
                  message: '以小写字母开头，仅可包含小写字母、数字与下划线',
                },
              ]}
            >
              <Input placeholder="如 idle_day_nest" autoCapitalize="none" spellCheck={false} />
            </Form.Item>
          </Col>
          <Col xs={24} md={7}>
            <Form.Item
              name="name"
              label="动作名称"
              rules={[
                { required: true, whitespace: true, message: '请填写动作名称' },
                { max: 16, message: '动作名称最多 16 个字' },
              ]}
            >
              <Input placeholder="如 窝里待机" maxLength={16} />
            </Form.Item>
          </Col>
        </Row>

        <Row gutter={14}>
          <Col xs={24} md={8}>
            <Form.Item
              name="triggerKey"
              label="默认绑定事件"
              rules={[{ required: true, message: '请选择默认绑定事件' }]}
              extra={selectedTrigger ? `${selectedTrigger.hint}（${selectedTrigger.value}）` : undefined}
            >
              <Select
                options={(meta?.triggerOptions ?? []).map((item) => ({
                  value: item.value,
                  label: `${item.label} · ${item.value}`,
                }))}
              />
            </Form.Item>
          </Col>
        </Row>

        <Row gutter={14}>
          <Col xs={12} md={6}>
            <Form.Item
              name="frameCredits"
              label="首帧积分价格"
              rules={[{ required: true, message: '请输入首帧积分' }]}
            >
              <InputNumber min={0} max={1000} precision={0} style={{ width: '100%' }} />
            </Form.Item>
          </Col>
          <Col xs={12} md={6}>
            <Form.Item
              name="videoCredits"
              label="视频积分价格"
              rules={[{ required: true, message: '请输入视频积分' }]}
            >
              <InputNumber min={0} max={1000} precision={0} style={{ width: '100%' }} />
            </Form.Item>
          </Col>
          <Col xs={24} md={12}>
            <Form.Item name="status" label="上架状态" rules={[{ required: true }]}>
              <Radio.Group optionType="button" buttonStyle="solid">
                <Radio.Button value="draft">草稿（用户不可见）</Radio.Button>
                <Radio.Button value="published">上架（用户可选）</Radio.Button>
              </Radio.Group>
            </Form.Item>
          </Col>
        </Row>

        <Form.Item name="description" label="动作简介（用户端展示）" rules={[{ max: 120, message: '最多 120 字' }]}>
          <TextArea rows={2} maxLength={120} showCount placeholder="一句话说明这个动作会做什么" />
        </Form.Item>

        <div className="admin-form-divider">
          <span className="mono">PROMPT · 动作专属中文提示词</span>
          <em>仅支持中文，不能包含英文字母</em>
        </div>

        <div className="admin-ai-inline-note">
          物种公共提示词在「物种」页面按物种维护，与物种无关的统一视频公共约束和统一公共负面提示词在「百炼与公共提示词」页面维护，生成时会自动拼接；这里只需描述
          <strong>该动作独有的场景、姿态与动作过程</strong>，不要重复填写公共约束，也不要写死宠物品种或添加牵引绳等外部物件。
        </div>

        <Form.Item
          name="promptZh"
          label="动作中文提示词（仅支持中文）"
          rules={[chinesePromptRule('动作中文提示词')]}
        >
          <TextArea
            rows={5}
            maxLength={PROMPT_MAX_LENGTH}
            showCount
            placeholder="只描述该动作独有的场景、姿态与动作循环过程，例如：画面中只有宠物和一个小球，它用前爪拨弄小球并轻快跟上，结尾回到起始姿态形成无缝循环。"
          />
        </Form.Item>
      </Form>
    </Modal>
  );
}

/* -------------------------------------------------------------------------- */
/* 测试生成弹窗（流程与 C 端一致：上传照片 → 生成首帧 → 确认后生成视频）            */
/* -------------------------------------------------------------------------- */

interface TestFormValues {
  species: Species;
  name: string;
  actionId: string;
  triggerKey: string;
  promptZh: string;
}

function snapshotText(snapshot: Record<string, unknown>, key: string): string {
  const value = snapshot[key];
  return typeof value === 'string' && value.trim() ? value : '—';
}

function ActionTestModal({
  sourceAction,
  meta,
  onClose,
  onUnauthorized,
}: {
  sourceAction: AdminAction;
  meta: ActionsResponse | null;
  onClose: () => void;
  onUnauthorized: () => void;
}) {
  const { message } = AntdApp.useApp();
  const [form] = Form.useForm<TestFormValues>();
  const [job, setJob] = useState<TestJob | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [startingVideo, setStartingVideo] = useState(false);
  const [pollError, setPollError] = useState<string | null>(null);
  const initialValues: TestFormValues = useMemo(
    () => ({
      species: sourceAction.species,
      name: sourceAction.name,
      actionId: sourceAction.actionId,
      triggerKey: sourceAction.triggerKey,
      promptZh: sourceAction.promptZh,
    }),
    [sourceAction],
  );

  useEffect(() => {
    if (!file) {
      setPreviewUrl(null);
      return undefined;
    }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const frameReady = Boolean(job?.frameReady && job.frameUrl);
  const videoReady = Boolean(job?.videoUrl);
  const videoProcessing = Boolean(job && (job.videoStatus === 'processing' || (job.status === 'processing' && frameReady)));
  const frameFailed = Boolean(job && job.status === 'failed' && !frameReady);
  const videoFailed = Boolean(job && job.status === 'failed' && frameReady);
  const formVisible = !job || frameFailed;

  // 视频生成阶段轮询测试任务；首帧生成与 C 端一样是同步等待
  useEffect(() => {
    if (!job || job.status !== 'processing') return undefined;
    let cancelled = false;
    let timer: number | undefined;
    const tick = async () => {
      try {
        const res = await opsApi<{ job: TestJob }>(`/test-jobs/${job.id}`);
        if (cancelled) return;
        setJob(res.job);
        if (res.job.status === 'ready') {
          setPollError(null);
          return;
        }
        if (res.job.status === 'failed') {
          setPollError(null);
          return;
        }
        timer = window.setTimeout(() => void tick(), 1200);
      } catch (err) {
        if (cancelled) return;
        if (isUnauthorized(err)) {
          onUnauthorized();
          onClose();
          return;
        }
        setPollError(errorMessage(err, '测试任务查询失败'));
        timer = window.setTimeout(() => void tick(), 2000);
      }
    };
    timer = window.setTimeout(() => void tick(), 1200);
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [job, onClose, onUnauthorized]);

  const handleGenerateFrame = async (values: TestFormValues) => {
    if (submitting) return;
    if (!file) {
      message.error('请先上传一张宠物参考照片');
      return;
    }
    setSubmitting(true);
    setPollError(null);
    setJob(null);
    try {
      const formData = new FormData();
      formData.append('species', values.species);
      formData.append('name', (values.name ?? '').trim() || '测试动作');
      formData.append('actionId', (values.actionId ?? '').trim());
      formData.append('triggerKey', values.triggerKey);
      formData.append('promptZh', (values.promptZh ?? '').trim());
      formData.append('image', file, file.name);
      const res = await opsApi<{ job: TestJob }>('/actions/test', {
        method: 'POST',
        formData,
      });
      setJob(res.job);
      if (res.job.status === 'failed') {
        message.error(res.job.errorMessage || '首帧生成失败');
      } else if (res.job.frameReady) {
        message.success('首帧已生成，请确认效果后生成动作视频');
      }
    } catch (err) {
      if (isUnauthorized(err)) {
        onUnauthorized();
        return;
      }
      message.error(errorMessage(err, '首帧生成失败'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleGenerateVideo = async () => {
    if (!job || startingVideo || videoProcessing) return;
    setStartingVideo(true);
    setPollError(null);
    try {
      const res = await opsApi<{ job: TestJob }>('/test-jobs/' + job.id + '/video', {
        method: 'POST',
        body: {},
      });
      setJob(res.job);
      message.success('动作视频已开始生成，请保持页面打开');
    } catch (err) {
      if (isUnauthorized(err)) {
        onUnauthorized();
        return;
      }
      message.error(errorMessage(err, '发起视频生成失败'));
    } finally {
      setStartingVideo(false);
    }
  };

  const handleBackToForm = () => {
    setPollError(null);
    setJob(null);
  };

  const footer = formVisible
    ? [
        <Button key="cancel" onClick={onClose} disabled={submitting}>
          取消
        </Button>,
        <Button
          key="frame"
          type="primary"
          icon={<ExperimentOutlined />}
          loading={submitting}
          onClick={() => form.submit()}
        >
          {submitting ? '正在生成首帧…' : frameFailed ? '重新生成首帧' : '生成首帧'}
        </Button>,
      ]
    : videoReady
      ? [
          <Button key="again" onClick={handleBackToForm}>
            重新上传 / 修改
          </Button>,
          <Button key="close" type="primary" onClick={onClose}>
            完成
          </Button>,
        ]
      : videoProcessing
        ? [
            <Button key="close" onClick={onClose}>
              关闭（后台继续生成）
            </Button>,
          ]
        : [
            <Button key="again" onClick={handleBackToForm} disabled={startingVideo}>
              重新上传 / 修改
            </Button>,
            <Button
              key="video"
              type="primary"
              icon={<ExperimentOutlined />}
              loading={startingVideo}
              onClick={() => void handleGenerateVideo()}
            >
              {videoFailed ? '重新生成动作视频' : '生成动作视频'}
            </Button>,
          ];

  const statusLabel = videoReady
    ? '视频已生成'
    : videoProcessing
      ? '视频生成中'
      : videoFailed
        ? '视频生成失败'
        : '首帧已生成';

  return (
    <Modal
      open
      width={920}
      title={`测试动作 · ${sourceAction.name}`}
      onCancel={onClose}
      footer={footer}
      maskClosable={!submitting && !videoProcessing}
      destroyOnHidden
      styles={{ body: { maxHeight: '70vh', overflowY: 'auto', paddingRight: 8 } }}
    >
      <div style={{ display: formVisible ? undefined : 'none' }}>
        <p className="admin-modal-note">
          测试不会扣除任何用户积分，流程与 C 端一致：先上传一张宠物参考照片并生成首帧，确认首帧效果后再生成动作视频。
          本次测试会实际调用「百炼与公共提示词」页面配置的模型与 API Key，物种公共提示词、统一公共提示词与百炼参数会自动带入测试快照。
        </p>

        {frameFailed && job?.errorMessage && (
          <div className="admin-alert admin-alert--error" role="alert" style={{ marginTop: 12 }}>
            首帧生成失败：{job.errorMessage}
          </div>
        )}
        {pollError && (
          <div className="admin-alert admin-alert--error" role="alert" style={{ marginTop: 12 }}>
            {pollError}
          </div>
        )}

        <Form<TestFormValues>
          form={form}
          layout="vertical"
          requiredMark={false}
          initialValues={initialValues}
          onFinish={(values) => void handleGenerateFrame(values)}
          style={{ marginTop: 14 }}
          disabled={submitting}
        >
          <div className="admin-test-upload">
            <div className="admin-test-upload__preview checker">
              {previewUrl ? (
                <img src={previewUrl} alt="测试参考照片预览" />
              ) : (
                <span className="mono">REF · 参考照片</span>
              )}
            </div>
            <div className="admin-test-upload__body">
              <span className="mono">REFERENCE PHOTO · 宠物参考照片（必填）</span>
              <strong>{file ? file.name : '上传一张正面清晰的宠物照片'}</strong>
              <em>支持 JPG / PNG / WebP，最大 8MB；照片仅用于本次测试的首帧生成，不会保存为正式宠物。</em>
              <div className="admin-test-upload__actions">
                <Upload
                  accept="image/jpeg,image/png,image/webp"
                  maxCount={1}
                  showUploadList={false}
                  beforeUpload={(candidate) => {
                    if (!/^image\/(jpeg|png|webp)$/.test(candidate.type)) {
                      message.error('仅支持 JPG、PNG 或 WebP 格式的宠物照片');
                      return Upload.LIST_IGNORE;
                    }
                    if (candidate.size > 8 * 1024 * 1024) {
                      message.error('照片不能超过 8MB');
                      return Upload.LIST_IGNORE;
                    }
                    setFile(candidate);
                    return false;
                  }}
                  disabled={submitting}
                >
                  <Button icon={<UploadOutlined />} disabled={submitting}>
                    {file ? '更换照片' : '选择参考照片'}
                  </Button>
                </Upload>
                {file && (
                  <Button type="text" danger disabled={submitting} onClick={() => setFile(null)}>
                    移除
                  </Button>
                )}
              </div>
            </div>
          </div>

          <Row gutter={14}>
            <Col xs={24} sm={12}>
              <Form.Item name="species" label="适用物种" rules={[{ required: true }]}>
                <Select
                  options={(meta?.speciesOptions ?? []).map((item) => ({
                    value: item.value,
                    label: item.status === 'active' ? item.label : `${item.label}（已停用）`,
                  }))}
                />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item name="triggerKey" label="默认绑定事件" rules={[{ required: true }]}>
                <Select
                  options={(meta?.triggerOptions ?? []).map((item) => ({
                    value: item.value,
                    label: `${item.label} · ${item.value}`,
                  }))}
                />
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={14}>
            <Col xs={24} sm={12}>
              <Form.Item name="name" label="测试动作名称">
                <Input maxLength={40} />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item name="actionId" label="动作 ID（仅展示用）">
                <Input maxLength={64} placeholder="可选" />
              </Form.Item>
            </Col>
          </Row>

          <div className="admin-ai-inline-note">
            动作提示词仅支持中文，不能包含英文字母；物种主体约束、物种首帧规范、物种视频约束从「物种」页面自动读取，统一视频公共约束与统一负面提示词从「百炼与公共提示词」页面自动读取并拼接，无需在此重复填写。
          </div>
          <Form.Item
            name="promptZh"
            label="动作中文提示词（仅支持中文）"
            rules={[chinesePromptRule('动作中文提示词', false)]}
          >
            <TextArea
              rows={4}
              maxLength={PROMPT_MAX_LENGTH}
              showCount
              placeholder="只描述该动作独有的场景、姿态与动作过程…"
            />
          </Form.Item>
        </Form>
      </div>

      {!formVisible && job && (
        <div className="admin-test-result">
          <div className="admin-test-stage">
            <div className="admin-test-stage__bar">
              <span className="mono">
                {String(job.promptSnapshot?.speciesLabel ?? job.species)} · {job.actionId || 'test'} ·{' '}
                {videoReady ? `${Math.round((job.durationMs ?? 0) / 100) / 10}s LOOP` : '首帧确认'}
              </span>
              <span className="admin-test-stage__ready mono">
                {videoReady ? 'READY' : videoProcessing ? 'GENERATING' : videoFailed ? 'FAILED' : 'FRAME READY'}
              </span>
            </div>
            <div className="admin-test-stage__screen checker">
              {videoReady && job.videoUrl ? (
                <video
                  className="admin-test-stage__video"
                  src={job.videoUrl}
                  poster={job.frameUrl ?? undefined}
                  autoPlay
                  loop
                  muted
                  playsInline
                  controls
                />
              ) : frameReady && job.frameUrl ? (
                <img className="admin-test-stage__frame-img" src={job.frameUrl} alt="测试生成的首帧" />
              ) : (
                <span>正在生成首帧…</span>
              )}
            </div>
            <div className="admin-test-stage__frame">
              {job.frameUrl && <img src={job.frameUrl} alt="测试生成的首帧" />}
              <div>
                <span className="mono">FRAME · 首帧</span>
                <strong>{job.name}</strong>
                <em className="mono">{job.actionId ? `${job.species}_${job.actionId}` : '（未填写动作 ID）'}</em>
              </div>
            </div>
          </div>

          <div className="admin-test-info">
            <div className="admin-test-info__meta">
              <div>
                <span className="mono">STATUS</span>
                <strong>{statusLabel}</strong>
              </div>
              <div>
                <span className="mono">DURATION</span>
                <strong>{job.durationMs ? `${Math.round(job.durationMs / 100) / 10}s` : '—'}</strong>
              </div>
              <div>
                <span className="mono">TRIGGER</span>
                <strong>{snapshotText(job.promptSnapshot, 'triggerKey')}</strong>
              </div>
            </div>

            {pollError && (
              <div className="admin-alert admin-alert--error" role="alert">
                {pollError}
              </div>
            )}

            {videoProcessing && (
              <div className="admin-test-running">
                <div className="admin-test-running__ring">
                  <Progress
                    type="circle"
                    percent={job.progress ?? 4}
                    size={96}
                    strokeColor="#d8715e"
                    trailColor="rgba(23,20,16,0.08)"
                  />
                </div>
                <div>
                  <span className="mono admin-test-running__eyebrow">GENERATING · 实际生成</span>
                  <h3 className="serif">正在生成动作视频…</h3>
                  <p>首帧已确认，完成后会在左侧显示预览；请保持页面打开，也可以关闭弹窗后台继续生成。</p>
                </div>
              </div>
            )}

            {videoFailed && (
              <div className="admin-alert admin-alert--error" role="alert">
                动作视频生成失败：{job.errorMessage || '请检查百炼配置后重试'}。首帧已保留，可以重新生成视频或重新上传照片。
              </div>
            )}

            {!videoReady && !videoProcessing && !videoFailed && frameReady && (
              <div className="admin-alert admin-test-frame-ready">
                首帧已生成，请确认效果后点击下方「生成动作视频」；如需更换照片或修改提示词，可点击「重新上传 / 修改」。
              </div>
            )}

            <div className="admin-prompt-block">
              <span className="mono">PROMPT · 动作中文提示词</span>
              <pre>{snapshotText(job.promptSnapshot, 'promptZh')}</pre>
            </div>
            <div className="admin-prompt-block">
              <span className="mono">COMPOSED · 自动拼接后的最终中文提示词</span>
              <pre>{snapshotText(job.promptSnapshot, 'composedPromptZh')}</pre>
            </div>
            <div className="admin-prompt-pair">
              <div className="admin-prompt-block">
                <span className="mono">SPECIES SUBJECT · 物种主体约束</span>
                <pre>{snapshotText(job.promptSnapshot, 'speciesSubject')}</pre>
              </div>
              <div className="admin-prompt-block">
                <span className="mono">SPECIES FRAME · 物种首帧规范</span>
                <pre>{snapshotText(job.promptSnapshot, 'speciesFrame')}</pre>
              </div>
            </div>
            <div className="admin-prompt-pair">
              <div className="admin-prompt-block">
                <span className="mono">SPECIES VIDEO · 物种视频约束</span>
                <pre>{snapshotText(job.promptSnapshot, 'speciesVideo')}</pre>
              </div>
              <div className="admin-prompt-block">
                <span className="mono">UNIFIED VIDEO · 统一视频公共约束</span>
                <pre>{snapshotText(job.promptSnapshot, 'commonVideo')}</pre>
              </div>
            </div>
            <div className="admin-prompt-block">
              <span className="mono">UNIFIED NEGATIVE · 统一公共负面提示词</span>
              <pre>{snapshotText(job.promptSnapshot, 'commonNegative')}</pre>
            </div>
            {(() => {
              const bailian = job.promptSnapshot?.bailian as Record<string, unknown> | undefined;
              if (!bailian) return null;
              return (
                <div className="admin-prompt-block">
                  <span className="mono">BAILIAN PARAMS · 百炼参数快照</span>
                  <div className="admin-ai-snapshot">
                    <span>图片模型：{String(bailian.imageModel ?? '—')}</span>
                    <span>视频模型：{String(bailian.videoModel ?? '—')}</span>
                    <span>分辨率：{String(bailian.resolution ?? '—')}</span>
                    <span>时长：{String(bailian.durationSeconds ?? '—')} 秒</span>
                    <span>音频：{bailian.audio ? '开启' : '关闭（无音频）'}</span>
                    <span>提示词扩写：{bailian.promptExtend ? '开启' : '关闭'}</span>
                    <span>水印：{bailian.watermark ? '添加' : '关闭'}</span>
                  </div>
                </div>
              );
            })()}
            <p className="admin-modal-note" style={{ marginTop: 4 }}>
              以上为本次测试的提示词与百炼参数快照；测试不会扣除用户积分，API Key 不会写入快照。
            </p>
          </div>
        </div>
      )}
    </Modal>
  );
}

/* -------------------------------------------------------------------------- */
/* 动作管理页                                                                  */
/* -------------------------------------------------------------------------- */

export function ActionsPage({ onUnauthorized }: { onUnauthorized: () => void }) {
  const { message } = AntdApp.useApp();
  const [data, setData] = useState<ActionsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [speciesFilter, setSpeciesFilter] = useState<'all' | Species>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'published' | 'draft'>('all');
  const [keyword, setKeyword] = useState('');
  const [togglingId, setTogglingId] = useState<number | null>(null);
  const [formState, setFormState] = useState<{ open: boolean; action: AdminAction | null }>({
    open: false,
    action: null,
  });
  const [testAction, setTestAction] = useState<AdminAction | null>(null);

  const load = useCallback(
    async (silent = false) => {
      if (silent) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const res = await opsApi<ActionsResponse>('/actions');
        setData(res);
      } catch (err) {
        if (isUnauthorized(err)) {
          onUnauthorized();
          return;
        }
        const msg = errorMessage(err, '动作列表加载失败');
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

  const replaceAction = (saved: AdminAction) => {
    setData((prev) =>
      prev
        ? {
            ...prev,
            actions: prev.actions.some((item) => item.id === saved.id)
              ? prev.actions.map((item) => (item.id === saved.id ? saved : item))
              : [...prev.actions, saved],
          }
        : prev,
    );
  };

  const patchAction = async (action: AdminAction, patch: Partial<AdminAction>, successText: string): Promise<boolean> => {
    try {
      const res = await opsApi<{ action: AdminAction }>(`/actions/${action.id}`, {
        method: 'PATCH',
        body: patch,
      });
      replaceAction(res.action);
      message.success(successText);
      return true;
    } catch (err) {
      if (isUnauthorized(err)) {
        onUnauthorized();
        return false;
      }
      message.error(errorMessage(err, '更新失败，请稍后再试'));
      return false;
    }
  };

  const handleTogglePublish = async (action: AdminAction, checked: boolean) => {
    setTogglingId(action.id);
    try {
      const res = await opsApi<{ action: AdminAction }>(`/actions/${action.id}`, {
        method: 'PATCH',
        body: { status: checked ? 'published' : 'draft' },
      });
      replaceAction(res.action);
      message.success(checked ? `「${action.name}」已上架，用户端可见` : `「${action.name}」已下架`);
    } catch (err) {
      if (isUnauthorized(err)) {
        onUnauthorized();
        return;
      }
      message.error(errorMessage(err, '上下架操作失败'));
    } finally {
      setTogglingId(null);
    }
  };

  const filtered = useMemo(() => {
    const list = data?.actions ?? [];
    const kw = keyword.trim().toLowerCase();
    return list.filter((action) => {
      if (speciesFilter !== 'all' && action.species !== speciesFilter) return false;
      if (statusFilter !== 'all' && action.status !== statusFilter) return false;
      if (kw) {
        const haystack = `${action.name} ${action.actionId} ${action.speciesLabel} ${action.triggerKey} ${action.triggerLabel}`.toLowerCase();
        if (!haystack.includes(kw)) return false;
      }
      return true;
    });
  }, [data, speciesFilter, statusFilter, keyword]);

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
        <strong>动作列表暂时没有加载出来</strong>
        <p>{error}</p>
        <Button type="primary" onClick={() => void load()}>
          重新加载
        </Button>
      </div>
    );
  }

  return (
    <div className="admin-actions">
      <div className="admin-toolbar">
        <div className="admin-toolbar__filters">
          <Segmented
            value={speciesFilter}
            onChange={(value) => setSpeciesFilter(value as 'all' | Species)}
            options={[
              { label: '全部物种', value: 'all' },
              ...(data?.speciesOptions ?? []).map((item) => ({
                label: item.label,
                value: item.value,
              })),
            ]}
          />
          <Select
            value={statusFilter}
            onChange={(value) => setStatusFilter(value)}
            style={{ width: 136 }}
            options={[
              { label: '全部状态', value: 'all' },
              { label: '已上架', value: 'published' },
              { label: '草稿', value: 'draft' },
            ]}
          />
          <Input
            allowClear
            prefix={<SearchOutlined style={{ color: '#8b8071' }} />}
            placeholder="搜索名称 / 动作 ID / 触发事件"
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            style={{ width: 250 }}
          />
        </div>
        <div className="admin-toolbar__right">
          <Button icon={<ReloadOutlined />} loading={refreshing} onClick={() => void load(true)}>
            刷新
          </Button>
          <Button
            type="primary"
            icon={<PlusOutlined />}
            onClick={() => setFormState({ open: true, action: null })}
          >
            新建动作
          </Button>
        </div>
      </div>

      <div className="admin-card admin-card--table">
        <Table<AdminAction>
          rowKey="id"
          size="middle"
          dataSource={filtered}
          pagination={false}
          scroll={{ x: 840 }}
          locale={{ emptyText: '没有符合条件的动作，换个筛选条件或新建一个动作' }}
          columns={[
            {
              title: '动作',
              key: 'action',
              width: 252,
              fixed: 'left',
              render: (_, action) => {
                const fixture = findFixture(data?.fixtureOptions, action.fixtureSpecies, action.fixtureKey);
                return (
                  <div className="admin-action-cell">
                    <span className="admin-action-cell__thumb checker">
                      {fixture?.posterUrl ? <img src={fixture.posterUrl} alt="" /> : null}
                    </span>
                    <div>
                      <div className="admin-action-cell__title">
                        <Tooltip
                          title={
                            <div style={{ maxHeight: 300, overflowY: 'auto', whiteSpace: 'pre-wrap', fontSize: 12 }}>
                              {action.promptZh}
                            </div>
                          }
                          overlayStyle={{ maxWidth: 420 }}
                        >
                          <strong className="serif">{action.name}</strong>
                        </Tooltip>
                        <Tag
                          bordered={false}
                          color={action.species === 'cat' ? 'orange' : action.species === 'dog' ? 'blue' : 'purple'}
                        >
                          {action.speciesLabel || action.species}
                        </Tag>
                      </div>
                      <span className="admin-action-cell__slug mono">
                        {action.species}_{action.actionId}
                      </span>
                      <span className="admin-action-cell__counts mono">
                        首帧 {action.frameCount} · 视频 {action.videoCount}
                      </span>
                    </div>
                  </div>
                );
              },
            },
            {
              title: '默认绑定事件',
              key: 'trigger',
              width: 124,
              render: (_, action) => (
                <div className="admin-two-line">
                  <strong>{action.triggerLabel}</strong>
                  <span className="mono">{action.triggerKey}</span>
                </div>
              ),
            },
            {
              title: '首帧积分',
              key: 'frameCredits',
              width: 92,
              render: (_, action) => (
                <CreditInput
                  value={action.frameCredits}
                  ariaLabel={`${action.speciesLabel || action.species} · ${action.name} 首帧积分`}
                  onCommit={(next) =>
                    patchAction(action, { frameCredits: next }, `「${action.name}」首帧价格已设为 ${next} 积分`)
                  }
                />
              ),
            },
            {
              title: '视频积分',
              key: 'videoCredits',
              width: 92,
              render: (_, action) => (
                <CreditInput
                  value={action.videoCredits}
                  ariaLabel={`${action.speciesLabel || action.species} · ${action.name} 视频积分`}
                  onCommit={(next) =>
                    patchAction(action, { videoCredits: next }, `「${action.name}」视频价格已设为 ${next} 积分`)
                  }
                />
              ),
            },
            {
              title: '上架状态',
              key: 'status',
              width: 114,
              render: (_, action) => {
                const published = action.status === 'published';
                return (
                  <div className="admin-status-switch">
                    <Switch
                      size="small"
                      checked={published}
                      loading={togglingId === action.id}
                      onChange={(checked) => void handleTogglePublish(action, checked)}
                      aria-label={`${action.name} 上架开关`}
                    />
                    <span className={published ? 'is-live' : 'is-draft'}>{published ? '已上架' : '草稿'}</span>
                  </div>
                );
              },
            },
            {
              title: '操作',
              key: 'ops',
              width: 148,
              fixed: 'right',
              render: (_, action) => (
                <div className="admin-row-ops">
                  <Button
                    size="small"
                    icon={<ExperimentOutlined />}
                    onClick={() => setTestAction(action)}
                  >
                    测试
                  </Button>
                  <Button
                    size="small"
                    type="text"
                    icon={<EditOutlined />}
                    onClick={() => setFormState({ open: true, action })}
                  >
                    编辑
                  </Button>
                </div>
              ),
            },
          ]}
        />
        <p className="admin-table-note">
          积分价格可直接在表格内修改，失焦或回车即保存；悬停动作名称可预览中文提示词。上架后该动作会立即出现在对应物种的用户创作台；下架不会删除历史作品。
        </p>
      </div>

      {formState.open && (
        <ActionFormModal
          open={formState.open}
          action={formState.action}
          meta={data}
          onClose={() => setFormState({ open: false, action: null })}
          onSaved={(saved, created) => {
            replaceAction(saved);
            if (created) {
              void load(true);
            }
            setFormState({ open: false, action: null });
          }}
          onUnauthorized={onUnauthorized}
        />
      )}

      {testAction && (
        <ActionTestModal
          sourceAction={testAction}
          meta={data}
          onClose={() => setTestAction(null)}
          onUnauthorized={onUnauthorized}
        />
      )}
    </div>
  );
}

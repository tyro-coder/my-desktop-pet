import { useCallback, useEffect, useState } from 'react';
import {
  App as AntdApp,
  Button,
  Col,
  Form,
  Input,
  InputNumber,
  Row,
  Select,
  Skeleton,
  Switch,
  Tag,
} from 'antd';
import { ApiOutlined, ReloadOutlined, SaveOutlined } from '@ant-design/icons';
import { errorMessage, isUnauthorized, opsApi, type AiConfigResponse } from './adminApi';
import { chinesePromptRule, PROMPT_MAX_LENGTH } from './promptRules';

interface AiConfigFormValues {
  baseUrl: string;
  apiKey: string;
  imageModel: string;
  videoModel: string;
  resolution: '480P' | '720P' | '1080P';
  durationSeconds: number;
  audio: boolean;
  promptExtend: boolean;
  watermark: boolean;
  subject: string;
  frame: string;
  video: string;
  negative: string;
}

const { TextArea } = Input;

export function AiConfigPage({ onUnauthorized }: { onUnauthorized: () => void }) {
  const { message } = AntdApp.useApp();
  const [form] = Form.useForm<AiConfigFormValues>();
  const [config, setConfig] = useState<AiConfigResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [clearApiKey, setClearApiKey] = useState(false);
  const apiKeyValue = Form.useWatch('apiKey', form);

  const applyForm = useCallback(
    (res: AiConfigResponse) => {
      form.setFieldsValue({
        baseUrl: res.bailian.baseUrl,
        apiKey: '',
        imageModel: res.bailian.imageModel,
        videoModel: res.bailian.videoModel,
        resolution: res.bailian.resolution,
        durationSeconds: res.bailian.durationSeconds,
        audio: res.bailian.audio,
        promptExtend: res.bailian.promptExtend,
        watermark: res.bailian.watermark,
        subject: res.prompts.subject,
        frame: res.prompts.frame,
        video: res.prompts.video,
        negative: res.prompts.negative,
      });
      setClearApiKey(false);
    },
    [form],
  );

  const load = useCallback(
    async (silent = false) => {
      if (silent) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const res = await opsApi<AiConfigResponse>('/ai-config');
        setConfig(res);
        applyForm(res);
      } catch (err) {
        if (isUnauthorized(err)) {
          onUnauthorized();
          return;
        }
        const msg = errorMessage(err, '百炼配置加载失败');
        setError(msg);
        if (silent) message.error(msg);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [applyForm, message, onUnauthorized],
  );

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (apiKeyValue && clearApiKey) setClearApiKey(false);
  }, [apiKeyValue, clearApiKey]);

  const handleSave = async (values: AiConfigFormValues) => {
    if (saving) return;
    setSaving(true);
    try {
      const res = await opsApi<AiConfigResponse>('/ai-config', {
        method: 'PUT',
        body: {
          bailian: {
            baseUrl: values.baseUrl.trim(),
            apiKey: (values.apiKey ?? '').trim(),
            clearApiKey,
            imageModel: values.imageModel.trim(),
            videoModel: values.videoModel.trim(),
            resolution: values.resolution,
            durationSeconds: values.durationSeconds,
            audio: values.audio,
            promptExtend: values.promptExtend,
            watermark: values.watermark,
          },
          prompts: {
            subject: values.subject.trim(),
            frame: values.frame.trim(),
            video: values.video.trim(),
            negative: values.negative.trim(),
          },
        },
      });
      setConfig(res);
      applyForm(res);
      message.success('百炼与公共提示词配置已保存');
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

  if (loading && !config) {
    return (
      <div className="admin-card">
        <Skeleton active paragraph={{ rows: 10 }} />
      </div>
    );
  }

  if (error && !config) {
    return (
      <div className="admin-card admin-error-card">
        <strong>百炼配置暂时没有加载出来</strong>
        <p>{error}</p>
        <Button type="primary" onClick={() => void load()}>
          重新加载
        </Button>
      </div>
    );
  }

  return (
    <div className="admin-ai">
      <div className="admin-ai-banner">
        <span className="admin-ai-banner__icon" aria-hidden="true">
          <ApiOutlined />
        </span>
        <div>
          <span className="mono">BAILIAN &amp; PROMPT RULES · 百炼与提示词规范</span>
          <p>
            所有提示词<strong>仅支持中文</strong>（不能包含英文字母）。动作管理只维护动作独有的中文描述；
            公共主体约束、首帧公共规范、视频公共约束与公共负面提示词统一在此维护，生成时自动拼接。
            API Key 只保存到后台并在页面中脱敏展示，不会通过公开接口返回。
          </p>
        </div>
      </div>

      {config && (
        <div className="admin-ai-status">
          <span className={`admin-ai-chip ${config.bailian.apiKeyConfigured ? 'is-ok' : 'is-warn'}`}>
            <i aria-hidden="true" />
            {config.bailian.apiKeyConfigured
              ? `API Key 已配置 ${config.bailian.apiKeyMasked ?? ''}`
              : 'API Key 未配置'}
          </span>
          <span className="admin-ai-chip mono">{config.bailian.imageModel}</span>
          <span className="admin-ai-chip mono">{config.bailian.videoModel}</span>
          <span className="admin-ai-chip mono">{config.bailian.resolution}</span>
          <span className="admin-ai-chip">{config.bailian.audio ? '视频含音频' : '视频无音频'}</span>
          <span className="admin-ai-chip">{config.bailian.promptExtend ? '开启提示词扩写' : '关闭提示词扩写'}</span>
          <span className="admin-ai-chip">{config.bailian.watermark ? '添加水印' : '无水印'}</span>
        </div>
      )}

      <Form<AiConfigFormValues>
        form={form}
        layout="vertical"
        requiredMark={false}
        onFinish={(values) => void handleSave(values)}
        className="admin-ai-form"
      >
        <div className="admin-card admin-ai-card">
          <div className="admin-card__head">
            <div>
              <span className="mono admin-card__eyebrow">BAILIAN · 模型接入</span>
              <h2 className="serif">百炼配置</h2>
            </div>
            <div className="admin-ai-card__actions">
              <Tag bordered={false} color="green">
                已接入 · 实际调用
              </Tag>
              <Button
                icon={<ReloadOutlined />}
                loading={refreshing}
                disabled={saving}
                onClick={() => void load(true)}
              >
                刷新
              </Button>
            </div>
          </div>
          <p className="admin-modal-note">
            此处保存的服务地址、API Key、图片 / 视频模型与参数会直接用于 C 端首帧、动作视频与后台动作测试的真实生成。请确认模型名称、分辨率与时长在百炼账号中可用，并妥善保管 API Key。
          </p>

          <Row gutter={14} style={{ marginTop: 14 }}>
            <Col xs={24} md={12}>
              <Form.Item
                name="baseUrl"
                label="服务地址（Base URL）"
                rules={[
                  { required: true, message: '请输入百炼服务地址' },
                  { max: 300, message: '服务地址最多 300 个字符' },
                  {
                    pattern: /^https?:\/\/[^\s]+$/i,
                    message: '请输入以 http 或 https 开头的完整服务地址',
                  },
                ]}
              >
                <Input placeholder="https://dashscope.aliyuncs.com" autoComplete="off" spellCheck={false} />
              </Form.Item>
            </Col>
            <Col xs={24} md={12}>
              <Form.Item
                name="apiKey"
                label="百炼 API Key"
                rules={[
                  {
                    validator: async (_rule, value?: string) => {
                      const text = (value ?? '').trim();
                      if (!text) return;
                      if (!/^\S{8,200}$/.test(text)) {
                        throw new Error('API Key 格式不正确，至少 8 位且不能包含空格');
                      }
                    },
                  },
                ]}
                extra={
                  clearApiKey ? (
                    <span className="admin-ai-clear">
                      保存后将清除已保存的 API Key。
                      <Button type="link" size="small" onClick={() => setClearApiKey(false)}>
                        取消清除
                      </Button>
                    </span>
                  ) : config?.bailian.apiKeyConfigured ? (
                    <span>
                      当前已配置 <b className="mono">{config.bailian.apiKeyMasked ?? '****'}</b>，留空表示不修改。
                      <Button
                        type="link"
                        size="small"
                        danger
                        onClick={() => {
                          form.setFieldValue('apiKey', '');
                          setClearApiKey(true);
                        }}
                      >
                        清除已保存的 Key
                      </Button>
                    </span>
                  ) : (
                    '尚未配置 API Key；未配置时用户端无法生成，输入后保存即可，页面不会回显完整内容。'
                  )
                }
              >
                <Input.Password
                  placeholder={
                    config?.bailian.apiKeyConfigured
                      ? '留空保持不变，输入新的 API Key 可替换'
                      : '输入百炼 API Key'
                  }
                  autoComplete="new-password"
                  maxLength={200}
                  disabled={clearApiKey}
                />
              </Form.Item>
            </Col>
          </Row>

          <Row gutter={14}>
            <Col xs={24} md={8}>
              <Form.Item
                name="imageModel"
                label="图片模型（首帧图生图）"
                rules={[
                  { required: true, message: '请输入图片模型名称' },
                  { max: 64, message: '模型名称最多 64 个字符' },
                  { pattern: /^[A-Za-z0-9._:-]+$/, message: '模型名称格式不正确' },
                ]}
              >
                <Input placeholder="wan2.6-image" autoComplete="off" spellCheck={false} />
              </Form.Item>
            </Col>
            <Col xs={24} md={8}>
              <Form.Item
                name="videoModel"
                label="视频模型（首帧图生视频）"
                rules={[
                  { required: true, message: '请输入视频模型名称' },
                  { max: 64, message: '模型名称最多 64 个字符' },
                  { pattern: /^[A-Za-z0-9._:-]+$/, message: '模型名称格式不正确' },
                ]}
              >
                <Input placeholder="wan2.6-i2v-flash" autoComplete="off" spellCheck={false} />
              </Form.Item>
            </Col>
            <Col xs={12} md={4}>
              <Form.Item name="resolution" label="视频分辨率" rules={[{ required: true }]}>
                <Select
                  options={[
                    { label: '480P', value: '480P' },
                    { label: '720P', value: '720P' },
                    { label: '1080P', value: '1080P' },
                  ]}
                />
              </Form.Item>
            </Col>
            <Col xs={12} md={4}>
              <Form.Item
                name="durationSeconds"
                label="视频时长（秒，2–15）"
                rules={[
                  { required: true, message: '请输入视频时长' },
                  { type: 'number', min: 2, max: 15, message: '视频时长需在 2–15 秒之间' },
                ]}
              >
                <InputNumber min={2} max={15} precision={0} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>

          <Row gutter={14}>
            <Col xs={24} md={8}>
              <Form.Item
                name="audio"
                label="视频音频"
                valuePropName="checked"
                extra="默认关闭：不生成音轨，输出无音频视频。"
              >
                <Switch checkedChildren="生成音频" unCheckedChildren="无音频" />
              </Form.Item>
            </Col>
            <Col xs={24} md={8}>
              <Form.Item
                name="promptExtend"
                label="提示词扩写"
                valuePropName="checked"
                extra="默认关闭：按后台中文提示词原样生成，不做扩写。"
              >
                <Switch checkedChildren="开启扩写" unCheckedChildren="关闭扩写" />
              </Form.Item>
            </Col>
            <Col xs={24} md={8}>
              <Form.Item
                name="watermark"
                label="画面水印"
                valuePropName="checked"
                extra="默认关闭：输出画面不添加水印。"
              >
                <Switch checkedChildren="添加水印" unCheckedChildren="无水印" />
              </Form.Item>
            </Col>
          </Row>
        </div>

        <div className="admin-card admin-ai-card">
          <div className="admin-card__head">
            <div>
              <span className="mono admin-card__eyebrow">COMMON PROMPTS · 公共提示词</span>
              <h2 className="serif">公共提示词（自动拼接）</h2>
            </div>
            <Tag bordered={false} color="volcano">
              仅支持中文
            </Tag>
          </div>
          <p className="admin-modal-note">
            以下公共约束会与动作管理中的「动作专属中文提示词」自动拼接，动作提示词无需重复填写这些内容。任何提示词都不能包含英文字母。
          </p>

          <Form.Item
            name="subject"
            label="公共主体约束（图生图 · 保留主角特征 · 去除非本体物件）"
            rules={[chinesePromptRule('公共主体约束')]}
            extra="根据用户上传的参考照片图生图，保留宠物主角关键特征，不写死某一个宠物品种；去除牵引绳、项圈、胸背带等外部物件，保留宠物衣物。"
          >
            <TextArea rows={4} maxLength={PROMPT_MAX_LENGTH} showCount />
          </Form.Item>

          <Form.Item
            name="frame"
            label="首帧公共规范（绿幕 · 构图 · 光线）"
            rules={[chinesePromptRule('首帧公共规范')]}
            extra="首帧图的棚拍质感、纯绿幕背景、主体占比、四周留白、正方形构图与边界约束。"
          >
            <TextArea rows={4} maxLength={PROMPT_MAX_LENGTH} showCount />
          </Form.Item>

          <Form.Item
            name="video"
            label="视频公共约束（首尾帧一致 · 无缝循环 · 无音频）"
            rules={[chinesePromptRule('视频公共约束')]}
            extra="以首帧图开场并锁定主角身份，固定机位，首帧与末帧姿态一致形成无缝循环，视频不生成音轨与音频。"
          >
            <TextArea rows={4} maxLength={PROMPT_MAX_LENGTH} showCount />
          </Form.Item>

          <Form.Item
            name="negative"
            label="公共负面提示词"
            rules={[chinesePromptRule('公共负面提示词')]}
            extra="需要避免出现的画面元素，例如镜头运动、多只宠物、人物、文字水印、身份漂移、多余肢体、牵引绳等外部物件、音频相关元素。"
          >
            <TextArea rows={4} maxLength={PROMPT_MAX_LENGTH} showCount />
          </Form.Item>

          <div className="admin-ai-order">
            <span className="mono">拼接顺序</span>
            <p>公共主体约束 → 首帧公共规范 → 视频公共约束 → 动作专属中文提示词；公共负面提示词作为独立的负面约束使用。</p>
          </div>
        </div>

        <div className="admin-ai-actions">
          <span className="mono">API Key 不会在页面或接口中回显明文；修改后需点击保存才会生效。</span>
          <div>
            <Button
              onClick={() => {
                if (config) applyForm(config);
              }}
              disabled={saving || !config}
            >
              重置修改
            </Button>
            <Button type="primary" htmlType="submit" icon={<SaveOutlined />} loading={saving}>
              保存配置
            </Button>
          </div>
        </div>
      </Form>
    </div>
  );
}

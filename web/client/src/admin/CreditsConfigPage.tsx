import { useCallback, useEffect, useState } from 'react';
import {
  App as AntdApp,
  Button,
  Col,
  Form,
  InputNumber,
  Row,
  Skeleton,
  Switch,
  Tag,
} from 'antd';
import { ReloadOutlined, SaveOutlined, SettingOutlined } from '@ant-design/icons';
import { errorMessage, isUnauthorized, opsApi, type CreditsConfigResponse } from './adminApi';

interface CreditsConfigFormValues {
  defaultFrameCredits: number;
  defaultVideoCredits: number;
  signupCredits: number;
  inviteRewardCredits: number;
  inviteQuota: number;
  applyToActions: boolean;
}

export function CreditsConfigPage({ onUnauthorized }: { onUnauthorized: () => void }) {
  const { message } = AntdApp.useApp();
  const [form] = Form.useForm<CreditsConfigFormValues>();
  const [data, setData] = useState<CreditsConfigResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const frameCredits = Form.useWatch('defaultFrameCredits', form) ?? data?.config.defaultFrameCredits ?? 4;
  const videoCredits = Form.useWatch('defaultVideoCredits', form) ?? data?.config.defaultVideoCredits ?? 16;

  const applyForm = useCallback(
    (res: CreditsConfigResponse) => {
      form.setFieldsValue({
        defaultFrameCredits: res.config.defaultFrameCredits,
        defaultVideoCredits: res.config.defaultVideoCredits,
        signupCredits: res.config.signupCredits,
        inviteRewardCredits: res.config.inviteRewardCredits,
        inviteQuota: res.config.inviteQuota,
        applyToActions: true,
      });
    },
    [form],
  );

  const load = useCallback(
    async (silent = false) => {
      if (silent) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const res = await opsApi<CreditsConfigResponse>('/credits-config');
        setData(res);
        applyForm(res);
      } catch (err) {
        if (isUnauthorized(err)) {
          onUnauthorized();
          return;
        }
        const msg = errorMessage(err, '积分配置加载失败');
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

  const handleSave = async (values: CreditsConfigFormValues) => {
    if (saving) return;
    setSaving(true);
    try {
      const res = await opsApi<CreditsConfigResponse>('/credits-config', {
        method: 'PUT',
        body: {
          defaultFrameCredits: values.defaultFrameCredits,
          defaultVideoCredits: values.defaultVideoCredits,
          signupCredits: values.signupCredits,
          inviteRewardCredits: values.inviteRewardCredits,
          inviteQuota: values.inviteQuota,
          applyToActions: values.applyToActions,
        },
      });
      setData(res);
      applyForm(res);
      const updated = res.actionsUpdated ?? 0;
      message.success(
        values.applyToActions
          ? `积分配置已保存，并同步更新 ${updated} 个动作的首帧 / 视频积分`
          : '积分配置已保存（仅对之后新建的动作生效默认价格）',
      );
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
        <strong>积分配置暂时没有加载出来</strong>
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
          <SettingOutlined />
        </span>
        <div>
          <span className="mono">CREDITS &amp; RULES · 积分与规则配置</span>
          <p>
            统一配置图片（首帧）与视频的默认积分价格、新用户注册赠送积分、邀请奖励与每人邀请码额度。
            勾选同步后，会立即覆盖全部动作的首帧 / 视频积分，C 端创作台、官网与登录注册页的展示同步生效；
            如个别动作需要不同价格，仍可在「动作管理」里单独改价。
          </p>
        </div>
      </div>

      {data && (
        <div className="admin-ai-status">
          <span className="admin-ai-chip is-ok">
            <i aria-hidden="true" />
            首帧 {data.config.defaultFrameCredits} 积分
          </span>
          <span className="admin-ai-chip is-ok">视频 {data.config.defaultVideoCredits} 积分</span>
          <span className="admin-ai-chip">完整动作 {data.config.defaultFrameCredits + data.config.defaultVideoCredits} 积分</span>
          <span className="admin-ai-chip">注册赠送 {data.config.signupCredits} 积分</span>
          <span className="admin-ai-chip">邀请 +{data.config.inviteRewardCredits} 积分</span>
          <span className="admin-ai-chip">每人 {data.config.inviteQuota} 个邀请码</span>
          <span className="admin-ai-chip mono">
            {data.publishedActionCount} / {data.actionCount} 个动作已上架
          </span>
        </div>
      )}

      <Form<CreditsConfigFormValues>
        form={form}
        layout="vertical"
        requiredMark={false}
        onFinish={(values) => void handleSave(values)}
        className="admin-ai-form"
      >
        <div className="admin-card admin-ai-card">
          <div className="admin-card__head">
            <div>
              <span className="mono admin-card__eyebrow">GENERATION CREDITS · 生成积分</span>
              <h2 className="serif">图片 / 视频积分配置</h2>
            </div>
            <div className="admin-ai-card__actions">
              <Tag bordered={false} color="volcano">
                实时生效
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
            当前预览：每次首帧扣 <b>{frameCredits}</b> 积分，每次动作视频扣 <b>{videoCredits}</b> 积分，
            一个完整动作共 <b>{Number(frameCredits) + Number(videoCredits)}</b> 积分。生成失败会自动退回已扣积分。
          </p>

          <Row gutter={14} style={{ marginTop: 14 }}>
            <Col xs={24} md={12}>
              <Form.Item
                name="defaultFrameCredits"
                label="图片 / 首帧默认积分"
                rules={[
                  { required: true, message: '请输入图片 / 首帧默认积分' },
                  { type: 'number', min: 0, max: 1000, message: '积分需在 0–1000 之间' },
                ]}
                extra="用户每生成一张首帧图片扣除的积分。"
              >
                <InputNumber min={0} max={1000} precision={0} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col xs={24} md={12}>
              <Form.Item
                name="defaultVideoCredits"
                label="视频默认积分"
                rules={[
                  { required: true, message: '请输入视频默认积分' },
                  { type: 'number', min: 0, max: 1000, message: '积分需在 0–1000 之间' },
                ]}
                extra="用户每生成一段动作视频扣除的积分。"
              >
                <InputNumber min={0} max={1000} precision={0} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>

          <Form.Item
            name="applyToActions"
            label="同步到全部现有动作"
            valuePropName="checked"
            extra="开启后保存会覆盖动作管理里所有动作当前的首帧 / 视频定价；关闭则只修改默认值，仅对之后新建的动作生效。"
          >
            <Switch checkedChildren="保存时同步" unCheckedChildren="不同步" />
          </Form.Item>
        </div>

        <div className="admin-card admin-ai-card">
          <div className="admin-card__head">
            <div>
              <span className="mono admin-card__eyebrow">SIGNUP &amp; INVITE · 注册与邀请</span>
              <h2 className="serif">赠送与邀请规则</h2>
            </div>
            <Tag bordered={false} color="gold">
              公开页面同步展示
            </Tag>
          </div>
          <p className="admin-modal-note">
            注册赠送、邀请奖励与邀请码额度保存后立即生效，并同步到官网与登录注册页的说明文案。
          </p>

          <Row gutter={14} style={{ marginTop: 14 }}>
            <Col xs={24} md={8}>
              <Form.Item
                name="signupCredits"
                label="新用户注册赠送积分"
                rules={[
                  { required: true, message: '请输入注册赠送积分' },
                  { type: 'number', min: 0, max: 1000, message: '积分需在 0–1000 之间' },
                ]}
                extra="默认 4 积分，刚好可生成第一张首帧。"
              >
                <InputNumber min={0} max={1000} precision={0} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col xs={24} md={8}>
              <Form.Item
                name="inviteRewardCredits"
                label="每邀请 1 位好友奖励积分"
                rules={[
                  { required: true, message: '请输入邀请奖励积分' },
                  { type: 'number', min: 0, max: 1000, message: '积分需在 0–1000 之间' },
                ]}
                extra="好友使用邀请码完成注册后，邀请人获得的积分。"
              >
                <InputNumber min={0} max={1000} precision={0} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col xs={24} md={8}>
              <Form.Item
                name="inviteQuota"
                label="每人可生成的邀请码数量"
                rules={[
                  { required: true, message: '请输入邀请码数量' },
                  { type: 'number', min: 0, max: 20, message: '邀请码数量需在 0–20 之间' },
                ]}
                extra="每位普通用户最多可生成的一次性邀请码数量。"
              >
                <InputNumber min={0} max={20} precision={0} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>
        </div>

        <div className="admin-ai-actions">
          <span className="mono">修改后点击保存立即生效；积分与邀请规则变更不会追溯已产生的历史流水。</span>
          <div>
            <Button
              onClick={() => {
                if (data) applyForm(data);
              }}
              disabled={saving || !data}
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

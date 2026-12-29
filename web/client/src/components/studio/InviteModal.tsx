import { useCallback, useEffect, useRef, useState } from 'react';
import {
  api,
  copyText,
  formatDateTime,
  type InviteCodeItem,
  type InvitesResponse,
} from '../../lib/api';
import { Modal } from '../Modal';
import { ArrowUpRight, Check, Copy, Plus } from '../Icons';

interface InviteModalProps {
  open: boolean;
  onClose: () => void;
  rewardPerInvite: number;
  quota: number;
  onNotify: (message: string, tone?: 'ok' | 'error') => void;
  onQuotaChange?: (remaining: number) => void;
}

export function InviteModal({ open, onClose, rewardPerInvite, quota, onNotify, onQuotaChange }: InviteModalProps) {
  const [data, setData] = useState<InvitesResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const copyTimer = useRef<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api<InvitesResponse>('/api/invites');
      setData(res);
      onQuotaChange?.(res.remaining);
    } catch (err) {
      setError(err instanceof Error ? err.message : '邀请码加载失败');
    } finally {
      setLoading(false);
    }
  }, [onQuotaChange]);

  useEffect(() => {
    if (!open) return;
    setCopied(null);
    void load();
  }, [open, load]);

  useEffect(
    () => () => {
      if (copyTimer.current) window.clearTimeout(copyTimer.current);
    },
    [],
  );

  const handleCopy = async (key: string, text: string, label: string) => {
    const ok = await copyText(text);
    if (!ok) {
      onNotify('复制失败，请手动选择文字复制', 'error');
      return;
    }
    setCopied(key);
    if (copyTimer.current) window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopied(null), 1800);
    onNotify(label, 'ok');
  };

  const handleGenerate = async () => {
    if (generating) return;
    setGenerating(true);
    setError(null);
    try {
      const res = await api<{ code: InviteCodeItem; usedQuota: number; quota: number; remaining: number }>(
        '/api/invites',
        { method: 'POST' },
      );
      setData((prev) =>
        prev
          ? {
              ...prev,
              codes: [res.code, ...prev.codes],
              usedQuota: res.usedQuota,
              quota: res.quota,
              remaining: res.remaining,
            }
          : prev,
      );
      onQuotaChange?.(res.remaining);
      onNotify('新邀请码已生成，快分享给朋友吧', 'ok');
    } catch (err) {
      const message = err instanceof Error ? err.message : '邀请码生成失败';
      setError(message);
    } finally {
      setGenerating(false);
    }
  };

  const effectiveQuota = data?.quota ?? quota;
  const usedQuota = data?.usedQuota ?? 0;
  const remaining = data?.remaining ?? Math.max(0, effectiveQuota - usedQuota);
  const reward = data?.rewardPerInvite ?? rewardPerInvite;
  const codes = data?.codes ?? [];
  const sortedCodes = [...codes].sort((a, b) => (a.status === b.status ? 0 : a.status === 'unused' ? -1 : 1));

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="md"
      eyebrow="INVITE · 邀请有礼"
      title="邀请朋友，一起把毛孩子带到工位上"
      footer={
        <>
          <span className="invite-foot__note">
            {remaining > 0
              ? `还可生成 ${remaining} 个邀请码 · 好友注册成功后 +${reward} 积分自动到账`
              : `本账号的 ${effectiveQuota} 个邀请码名额已全部用完`}
          </span>
          <button
            type="button"
            className="btn btn--peach btn--sm modal-submit"
            onClick={() => void handleGenerate()}
            disabled={generating || loading || remaining <= 0 || !data}
          >
            <span>{generating ? '正在生成…' : remaining > 0 ? `生成邀请码 · 还剩 ${remaining} 个` : '名额已用完'}</span>
            <span className="btn__icon">
              {generating ? <span className="mini-spinner" aria-hidden="true" /> : <Plus width={16} height={16} />}
            </span>
          </button>
        </>
      }
    >
      <div className="invite-panel">
        <div className="invite-facts">
          <div>
            <span className="mono">YOU GET</span>
            <strong className="serif">
              +{reward}
              <small>积分</small>
            </strong>
            <p>每成功邀请 1 位好友完成注册</p>
          </div>
          <div>
            <span className="mono">FRIEND GETS</span>
            <strong className="serif">
              2<small>积分</small>
            </strong>
            <p>新朋友注册成功后立即到账</p>
          </div>
          <div>
            <span className="mono">QUOTA</span>
            <strong className="serif">
              {usedQuota}
              <small>/ {effectiveQuota} 已生成</small>
            </strong>
            <p>每个邀请码只能使用一次</p>
          </div>
        </div>

        <div className="invite-meter" aria-hidden="true">
          {Array.from({ length: effectiveQuota }).map((_, index) => (
            <i key={index} className={index < usedQuota ? 'is-filled' : ''} />
          ))}
        </div>

        {error && (
          <div className="studio-alert" role="alert">
            {error}
          </div>
        )}

        {loading && !data ? (
          <div className="invite-empty">
            <span className="mini-spinner mini-spinner--dark" aria-hidden="true" />
            <p>正在读取邀请码…</p>
          </div>
        ) : sortedCodes.length === 0 ? (
          <div className="invite-empty">
            <span className="mono">NO CODES YET</span>
            <p>你还没有生成过邀请码。点击下方按钮生成第一枚，分享给朋友即可。</p>
          </div>
        ) : (
          <ul className="invite-list">
            {sortedCodes.map((item) => {
              const usable = item.status === 'unused';
              return (
                <li key={item.id} className={`invite-item ${usable ? '' : 'is-used'}`}>
                  <div className="invite-item__main">
                    <span className="invite-item__code mono">{item.code}</span>
                    <span className={`invite-item__status ${usable ? 'is-usable' : ''}`}>
                      {usable ? '可使用' : item.usedBy ? `已被 @${item.usedBy} 使用` : '已使用'}
                    </span>
                  </div>
                  <div className="invite-item__meta mono">
                    {usable ? `生成于 ${formatDateTime(item.createdAt)}` : `使用于 ${formatDateTime(item.usedAt)}`}
                  </div>
                  {usable && (
                    <div className="invite-item__actions">
                      <button
                        type="button"
                        className="chip-btn"
                        onClick={() => void handleCopy(`code:${item.id}`, item.code, '邀请码已复制')}
                      >
                        {copied === `code:${item.id}` ? <Check width={14} height={14} /> : <Copy width={14} height={14} />}
                        {copied === `code:${item.id}` ? '已复制' : '复制邀请码'}
                      </button>
                      <button
                        type="button"
                        className="chip-btn"
                        onClick={() =>
                          void handleCopy(
                            `link:${item.id}`,
                            `${window.location.origin}/register?invite=${encodeURIComponent(item.code)}`,
                            '邀请链接已复制',
                          )
                        }
                      >
                        {copied === `link:${item.id}` ? <ArrowUpRight width={14} height={14} /> : <Copy width={14} height={14} />}
                        {copied === `link:${item.id}` ? '已复制' : '复制注册链接'}
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        <p className="invite-panel__note">
          邀请码一经生成即占用名额、不会过期；好友在注册页填写邀请码并完成注册后，奖励自动记入你的账户。站内不接入在线支付，也可使用兑换码充值积分。
        </p>
      </div>
    </Modal>
  );
}

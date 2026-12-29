import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, formatDateTime, type LedgerEntry, type LedgerResponse } from '../../lib/api';
import { Modal } from '../Modal';
import { ArrowUpRight, Refresh } from '../Icons';

interface LedgerModalProps {
  open: boolean;
  onClose: () => void;
  credits: number;
  defaultFrameCredits: number;
  defaultVideoCredits: number;
  onSyncCredits: (credits: number) => void;
}

interface RedeemResponse {
  ok: boolean;
  credits: number;
  redeem: {
    id: number;
    code: string;
    credits: number;
    usedAt: string;
  };
}

const TYPE_LABEL: Record<string, string> = {
  signup: '注册赠送',
  invite_reward: '邀请奖励',
  frame: '生成首帧',
  video: '生成视频',
  admin_adjust: '运营调整',
  redeem: '兑换码兑换',
  refund: '生成失败退款',
};

export function LedgerModal({
  open,
  onClose,
  credits,
  defaultFrameCredits,
  defaultVideoCredits,
  onSyncCredits,
}: LedgerModalProps) {
  const [data, setData] = useState<LedgerResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [redeeming, setRedeeming] = useState(false);
  const [redeemError, setRedeemError] = useState<string | null>(null);
  const [redeemSuccess, setRedeemSuccess] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api<LedgerResponse>('/api/me/ledger');
      setData(res);
      onSyncCredits(res.credits);
    } catch (err) {
      setError(err instanceof Error ? err.message : '积分明细加载失败');
    } finally {
      setLoading(false);
    }
  }, [onSyncCredits]);

  useEffect(() => {
    if (!open) return;
    setCode('');
    setRedeemError(null);
    setRedeemSuccess(null);
    void load();
  }, [open, load]);

  const handleRedeem = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (redeeming) return;
    const value = code.trim();
    if (!value) {
      setRedeemError('请输入兑换码');
      return;
    }
    setRedeeming(true);
    setRedeemError(null);
    setRedeemSuccess(null);
    try {
      const res = await api<RedeemResponse>('/api/redeem', {
        method: 'POST',
        body: { code: value },
      });
      setCode('');
      onSyncCredits(res.credits);
      setRedeemSuccess(`兑换成功，+${res.redeem.credits} 积分已到账，当前余额 ${res.credits}`);
      await load();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setRedeemError('登录状态已失效，请重新登录后再兑换');
      } else {
        setRedeemError(err instanceof Error ? err.message : '兑换失败，请稍后再试');
      }
    } finally {
      setRedeeming(false);
    }
  };

  const entries: LedgerEntry[] = data?.ledger ?? [];
  const balance = data?.credits ?? credits;

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="md"
      eyebrow="CREDITS · 积分明细"
      title="每一笔积分，都记得清清楚楚"
      footer={
        <>
          <span className="invite-foot__note">积分可通过注册赠送、邀请好友获得；如需兑换积分，仅支持使用兑换码。</span>
          <button
            type="button"
            className="btn btn--ghost btn--sm ledger-refresh"
            onClick={() => void load()}
            disabled={loading}
            aria-label="刷新积分明细"
          >
            <span>{loading ? '刷新中…' : '刷新'}</span>
            <span className="btn__icon">
              {loading ? (
                <span className="mini-spinner mini-spinner--dark" aria-hidden="true" />
              ) : (
                <Refresh width={15} height={15} />
              )}
            </span>
          </button>
        </>
      }
    >
      <div className="ledger-panel">
        <div className="ledger-balance">
          <div>
            <span className="mono">CURRENT BALANCE</span>
            <strong className="serif">
              {balance}
              <small>积分</small>
            </strong>
          </div>
          <p>
            首帧默认 {defaultFrameCredits} 积分，动作视频默认 {defaultVideoCredits} 积分；不同动作的价格以创作台标价为准。每次生成会立即扣除积分并记入明细，积分不足时无法发起生成。
          </p>
        </div>

        <form className="redeem-box" onSubmit={handleRedeem} noValidate>
          <div className="redeem-box__head">
            <span className="mono">REDEEM CODE · 兑换码兑换</span>
            <span className="redeem-box__hint">输入兑换码，积分会即时到账并记入明细</span>
          </div>
          <div className="redeem-box__row">
            <input
              type="text"
              className="redeem-box__input mono"
              value={code}
              onChange={(event) => {
                setCode(event.target.value.replace(/\s+/g, '').toUpperCase());
                setRedeemError(null);
                setRedeemSuccess(null);
              }}
              placeholder="RC-XXXX-XXXX-XXXX"
              maxLength={32}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              aria-label="兑换码"
              disabled={redeeming}
            />
            <button
              type="submit"
              className="btn btn--peach btn--sm redeem-box__submit"
              disabled={redeeming || !code.trim()}
            >
              <span>{redeeming ? '正在兑换…' : '兑换积分'}</span>
              <span className="btn__icon">
                {redeeming ? (
                  <span className="mini-spinner" aria-hidden="true" />
                ) : (
                  <ArrowUpRight width={15} height={15} />
                )}
              </span>
            </button>
          </div>
          {redeemError && (
            <p className="redeem-box__msg is-error" role="alert">
              {redeemError}
            </p>
          )}
          {redeemSuccess && (
            <p className="redeem-box__msg is-ok" role="status">
              {redeemSuccess}
            </p>
          )}
        </form>

        {error && (
          <div className="studio-alert" role="alert">
            {error}
          </div>
        )}

        {loading && !data ? (
          <div className="invite-empty">
            <span className="mini-spinner mini-spinner--dark" aria-hidden="true" />
            <p>正在读取积分明细…</p>
          </div>
        ) : entries.length === 0 ? (
          <div className="invite-empty">
            <span className="mono">NO RECORDS</span>
            <p>暂时还没有积分记录。</p>
          </div>
        ) : (
          <ul className="ledger-list">
            {entries.map((entry) => (
              <li key={entry.id} className="ledger-row">
                <div className="ledger-row__main">
                  <span className={`ledger-row__delta mono ${entry.delta > 0 ? 'is-plus' : 'is-minus'}`}>
                    {entry.delta > 0 ? `+${entry.delta}` : entry.delta}
                  </span>
                  <div className="ledger-row__text">
                    <strong>{entry.reason}</strong>
                    <span className="mono">
                      {TYPE_LABEL[entry.type] ?? entry.type} · {formatDateTime(entry.createdAt)} · 余额 {entry.balanceAfter}
                    </span>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}

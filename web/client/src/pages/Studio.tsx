import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { PetModal } from '../components/studio/PetModal';
import { InviteModal } from '../components/studio/InviteModal';
import { LedgerModal } from '../components/studio/LedgerModal';
import { PreviewPlayer } from '../components/studio/PreviewPlayer';
import { Modal } from '../components/Modal';
import {
  ArrowUpRight,
  Check,
  Coins,
  Download,
  Edit,
  LogOut,
  Play,
  Plus,
  Refresh,
  Spark,
  Ticket,
} from '../components/Icons';
import {
  api,
  ApiError,
  speciesLabel,
  type Frame,
  type InvitesResponse,
  type Pet,
  type PetResults,
  type PublicAction,
  type Species,
  type SpeciesListResponse,
  type SpeciesOption,
  type Video,
} from '../lib/api';
import '../styles/studio.css';

type ToastTone = 'ok' | 'error';

interface ToastState {
  id: number;
  tone: ToastTone;
  message: string;
}

interface CreditShortage {
  kind: 'frame' | 'video';
  required: number;
  balance: number;
}

interface PetModalState {
  open: boolean;
  mode: 'add' | 'edit';
  pet: Pet | null;
}

const STORAGE_KEY = 'animapet.studio.pet';

/** C 端动作展示统一使用「宠物名-动作名」 */
function petActionName(petName: string, actionName: string): string {
  const pet = petName.trim();
  const action = actionName.trim();
  if (!pet) return action;
  if (!action) return pet;
  return `${pet}-${action}`;
}

export default function StudioPage() {
  const navigate = useNavigate();
  const { user, loading: authLoading, config, logout, setCredits, refresh } = useAuth();
  const userId = user?.id ?? null;

  const [pets, setPets] = useState<Pet[]>([]);
  const [petsLoading, setPetsLoading] = useState(true);
  const [selectedPetId, setSelectedPetId] = useState<number | null>(null);
  const [speciesOptions, setSpeciesOptions] = useState<SpeciesOption[]>([
    { key: 'cat', label: '猫' },
    { key: 'dog', label: '狗' },
  ]);

  const [actions, setActions] = useState<PublicAction[]>([]);
  const [actionsLoading, setActionsLoading] = useState(false);
  const [actionsError, setActionsError] = useState<string | null>(null);
  const [actionsReloadKey, setActionsReloadKey] = useState(0);
  const [selectedActionId, setSelectedActionId] = useState<number | null>(null);

  const [results, setResults] = useState<PetResults | null>(null);
  const [resultsLoading, setResultsLoading] = useState(false);
  const [resultsError, setResultsError] = useState<string | null>(null);

  const [busyFrame, setBusyFrame] = useState(false);
  const [busyVideo, setBusyVideo] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [shortage, setShortage] = useState<CreditShortage | null>(null);
  const [confirmRegen, setConfirmRegen] = useState(false);

  const [petModal, setPetModal] = useState<PetModalState>({ open: false, mode: 'add', pet: null });
  const [inviteOpen, setInviteOpen] = useState(false);
  const [ledgerOpen, setLedgerOpen] = useState(false);
  const [inviteRemaining, setInviteRemaining] = useState<number | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);

  const petsSeq = useRef(0);
  const actionsSeq = useRef(0);
  const resultsSeq = useRef(0);
  const lastActionRef = useRef<Record<string, number>>({});

  const notify = useCallback((message: string, tone: ToastTone = 'ok') => {
    setToast({ id: Date.now(), tone, message });
  }, []);

  useEffect(() => {
    document.title = '创作台 · 小宠 Animapet';
    return () => {
      document.title = '小宠 Animapet — 把毛孩子，带到工位上';
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    api<SpeciesListResponse>('/api/species')
      .then((res) => {
        if (!cancelled && res.species.length > 0) setSpeciesOptions(res.species);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = window.setTimeout(
      () => setToast((current) => (current && current.id === toast.id ? null : current)),
      toast.tone === 'error' ? 4200 : 2800,
    );
    return () => window.clearTimeout(timer);
  }, [toast]);

  /* ---------------------------------------------------------------------- */
  /* 数据加载                                                                */
  /* ---------------------------------------------------------------------- */

  const handleError = useCallback(
    (err: unknown, fallback = '操作失败，请稍后再试') => {
      if (err instanceof ApiError && err.status === 401) {
        void refresh();
        return;
      }
      notify(err instanceof Error ? err.message : fallback, 'error');
    },
    [notify, refresh],
  );

  const loadPets = useCallback(
    async (preferId?: number | null) => {
      const seq = ++petsSeq.current;
      setPetsLoading(true);
      try {
        const res = await api<{ pets: Pet[] }>('/api/pets');
        if (seq !== petsSeq.current) return;
        setPets(res.pets);
        setSelectedPetId((prev) => {
          for (const candidate of [preferId, prev]) {
            if (candidate && res.pets.some((p) => p.id === candidate)) return candidate;
          }
          return res.pets[0]?.id ?? null;
        });
      } catch (err) {
        if (seq !== petsSeq.current) return;
        if (err instanceof ApiError && err.status === 401) {
          void refresh();
          return;
        }
        notify(err instanceof Error ? err.message : '宠物列表加载失败', 'error');
      } finally {
        if (seq === petsSeq.current) setPetsLoading(false);
      }
    },
    [notify, refresh],
  );

  useEffect(() => {
    if (authLoading || !userId) return undefined;
    let stored: number | null = null;
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      const parsed = raw ? Number(raw) : NaN;
      if (Number.isFinite(parsed) && parsed > 0) stored = parsed;
    } catch {
      // 忽略本地存储不可用
    }
    void loadPets(stored);
    // 仅随登录用户切换重新加载
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, userId]);

  useEffect(() => {
    if (!selectedPetId) return;
    try {
      window.localStorage.setItem(STORAGE_KEY, String(selectedPetId));
    } catch {
      // 忽略本地存储不可用
    }
  }, [selectedPetId]);

  const selectedPet = useMemo(
    () => pets.find((pet) => pet.id === selectedPetId) ?? null,
    [pets, selectedPetId],
  );
  const species: Species | null = selectedPet?.species ?? null;

  useEffect(() => {
    if (!selectedPet || !species) {
      actionsSeq.current += 1;
      setActions([]);
      setSelectedActionId(null);
      setActionsError(null);
      setActionsLoading(false);
      return undefined;
    }
    const seq = ++actionsSeq.current;
    setActions([]);
    setSelectedActionId(null);
    setActionsError(null);
    setActionsLoading(true);
    setShortage(null);
    api<{ actions: PublicAction[] }>(`/api/actions?species=${encodeURIComponent(species)}`)
      .then((res) => {
        if (seq !== actionsSeq.current) return;
        setActions(res.actions);
        const preferred = lastActionRef.current[species];
        const next = res.actions.find((action) => action.id === preferred) ?? res.actions[0] ?? null;
        setSelectedActionId(next?.id ?? null);
      })
      .catch((err) => {
        if (seq !== actionsSeq.current) return;
        if (err instanceof ApiError && err.status === 401) {
          void refresh();
          return;
        }
        setActions([]);
        setActionsError(err instanceof Error ? err.message : '动作列表加载失败');
      })
      .finally(() => {
        if (seq === actionsSeq.current) setActionsLoading(false);
      });
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedPet?.id, species, actionsReloadKey]);

  const selectedAction = useMemo(
    () => actions.find((action) => action.id === selectedActionId) ?? null,
    [actions, selectedActionId],
  );
  const activeActionId = selectedAction?.id ?? null;

  const loadResults = useCallback(async () => {
    const seq = ++resultsSeq.current;
    if (!selectedPetId || !activeActionId) {
      setResults(null);
      setResultsError(null);
      setResultsLoading(false);
      return;
    }
    setResultsError(null);
    setResultsLoading(true);
    try {
      const res = await api<PetResults>(
        `/api/pets/${selectedPetId}/results?actionId=${activeActionId}`,
      );
      if (seq !== resultsSeq.current) return;
      setResults(res);
    } catch (err) {
      if (seq !== resultsSeq.current) return;
      if (err instanceof ApiError && err.status === 401) {
        void refresh();
        return;
      }
      setResults(null);
      setResultsError(err instanceof Error ? err.message : '作品加载失败');
    } finally {
      if (seq === resultsSeq.current) setResultsLoading(false);
    }
  }, [selectedPetId, activeActionId, refresh]);

  useEffect(() => {
    void loadResults();
  }, [loadResults]);

  // 顶栏邀请名额角标
  useEffect(() => {
    if (authLoading || !userId) return undefined;
    let cancelled = false;
    api<InvitesResponse>('/api/invites')
      .then((res) => {
        if (!cancelled) setInviteRemaining(res.remaining);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [authLoading, userId]);

  const frame = results?.frame ?? null;
  const video = results?.video ?? null;
  const selectedDisplayName =
    selectedPet && selectedAction ? petActionName(selectedPet.name, selectedAction.name) : '';
  const videoProcessing = video?.status === 'processing';
  const videoReady = video?.status === 'ready';
  const videoFailed = video?.status === 'failed';
  const processingId = videoProcessing && video ? video.id : null;
  const completedVideo = results?.completedVideo ?? (videoReady ? video : null);
  const completedIsCurrent = Boolean(completedVideo && videoReady && video && completedVideo.id === video.id);

  // 轮询后台视频生成任务，完成后自动切换为站内预览
  useEffect(() => {
    if (!processingId) return undefined;
    let cancelled = false;
    let inFlight = false;
    let finished = false;
    const tick = async () => {
      if (cancelled || inFlight || finished) return;
      inFlight = true;
      try {
        const res = await api<{ video: Video }>(`/api/videos/${processingId}`);
        if (cancelled) return;
        setResults((prev) => {
          if (!prev || !prev.video || prev.video.id !== processingId) return prev;
          return {
            ...prev,
            video: { ...prev.video, ...res.video },
            ...(res.video.status === 'ready' ? { completedVideo: res.video } : {}),
          };
        });
        if (res.video.status !== 'processing') {
          finished = true;
          if (res.video.status === 'ready') notify('动作视频已生成，可以预览并下载 .pet 动作包了');
          else if (res.video.status === 'failed') {
            notify('动作视频生成失败，积分已退回，请重新生成', 'error');
            void refresh();
          }
        }
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) {
          void refresh();
          finished = true;
        } else if (err instanceof ApiError && (err.status === 404 || err.status === 403)) {
          finished = true;
        }
      } finally {
        inFlight = false;
      }
    };
    const timer = window.setInterval(() => void tick(), 2000);
    void tick();
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [processingId, notify, refresh]);

  // 积分到账后自动收起「积分不足」提示
  useEffect(() => {
    if (shortage && user && user.credits >= shortage.required) setShortage(null);
  }, [shortage, user]);

  /* ---------------------------------------------------------------------- */
  /* 交互                                                                    */
  /* ---------------------------------------------------------------------- */

  const selectPet = (id: number) => {
    if (id === selectedPetId) return;
    setSelectedPetId(id);
    setShortage(null);
    setConfirmRegen(false);
  };

  const selectAction = (id: number) => {
    if (id === selectedActionId) return;
    setSelectedActionId(id);
    setShortage(null);
    setConfirmRegen(false);
    if (selectedPet) lastActionRef.current[selectedPet.species] = id;
  };

  const openAddModal = () => setPetModal({ open: true, mode: 'add', pet: null });
  const openEditModal = (pet: Pet) => setPetModal({ open: true, mode: 'edit', pet });
  const closePetModal = () => setPetModal((prev) => ({ ...prev, open: false }));

  const handlePetSaved = (saved: Pet, meta: { created: boolean; replacedImage: boolean }) => {
    setPets((prev) => {
      const exists = prev.some((pet) => pet.id === saved.id);
      return exists ? prev.map((pet) => (pet.id === saved.id ? saved : pet)) : [...prev, saved];
    });
    setPetModal((prev) => ({ ...prev, open: false }));
    if (meta.created) {
      setSelectedPetId(saved.id);
      notify(`「${saved.name}」已加入你的宠物架`);
    } else {
      notify(meta.replacedImage ? '资料与参考照片已更新' : '名字已更新');
    }
  };

  const handlePetPartialUpdate = (updated: Pet) => {
    setPets((prev) => prev.map((pet) => (pet.id === updated.id ? updated : pet)));
  };

  const handleDeletePet = async (pet: Pet) => {
    await api<{ ok: boolean }>(`/api/pets/${pet.id}`, { method: 'DELETE' });
    const remaining = pets.filter((item) => item.id !== pet.id);
    setPets(remaining);
    if (selectedPetId === pet.id) {
      setSelectedPetId(remaining[0]?.id ?? null);
      setResults(null);
      setShortage(null);
    }
    setPetModal((prev) => ({ ...prev, open: false }));
    notify(`已删除「${pet.name}」`);
  };

  const genLocked = busyFrame || busyVideo || downloading || resultsLoading || actionsLoading || !selectedAction;

  const doGenerateFrame = async () => {
    if (!selectedPet || !selectedAction || busyFrame || busyVideo) return;
    setBusyFrame(true);
    setShortage(null);
    setResultsError(null);
    try {
      const res = await api<{ frame: Frame; credits: number }>(
        `/api/pets/${selectedPet.id}/frame`,
        { method: 'POST', body: { actionId: selectedAction.id } },
      );
      setCredits(res.credits);
      setResults((prev) =>
        prev && prev.action.id === selectedAction.id ? { ...prev, frame: res.frame, video: null } : prev,
      );
      setConfirmRegen(false);
      notify('首帧已生成，可以继续生成动作视频');
    } catch (err) {
      setConfirmRegen(false);
      if (err instanceof ApiError && err.status === 401) {
        void refresh();
        return;
      }
      if (err instanceof ApiError && err.code === 'INSUFFICIENT_CREDITS') {
        const details = err.details as { balance?: number; required?: number } | undefined;
        setShortage({
          kind: 'frame',
          required: details?.required ?? selectedAction.frameCredits,
          balance: details?.balance ?? user?.credits ?? 0,
        });
        notify(err.message, 'error');
        return;
      }
      notify(err instanceof Error ? err.message : '首帧生成失败，请稍后再试', 'error');
    } finally {
      setBusyFrame(false);
    }
  };

  const doGenerateVideo = async () => {
    if (!selectedPet || !selectedAction || !frame || busyVideo || busyFrame || (video && video.status !== 'failed')) return;
    setBusyVideo(true);
    setShortage(null);
    setResultsError(null);
    try {
      const res = await api<{ video: Video; credits: number }>(
        `/api/pets/${selectedPet.id}/video`,
        { method: 'POST', body: { actionId: selectedAction.id, frameId: frame.id } },
      );
      setCredits(res.credits);
      setResults((prev) =>
        prev && prev.action.id === selectedAction.id ? { ...prev, video: res.video } : prev,
      );
      notify('已开始生成动作视频，请保持页面打开');
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        void refresh();
        return;
      }
      if (err instanceof ApiError && err.code === 'INSUFFICIENT_CREDITS') {
        const details = err.details as { balance?: number; required?: number } | undefined;
        setShortage({
          kind: 'video',
          required: details?.required ?? selectedAction.videoCredits,
          balance: details?.balance ?? user?.credits ?? 0,
        });
        notify(err.message, 'error');
        return;
      }
      if (err instanceof ApiError && err.code === 'VIDEO_EXISTS') {
        notify(err.message, 'error');
        void loadResults();
        return;
      }
      notify(err instanceof Error ? err.message : '动作视频生成失败，请稍后再试', 'error');
    } finally {
      setBusyVideo(false);
    }
  };

  const handleDownload = async (target: Video | null | undefined) => {
    if (!target?.petUrl || downloading) return;
    setDownloading(true);
    try {
      const link = await api<{ url: string; filename: string }>(`/api/videos/${target.id}/pet-link`);
      const anchor = document.createElement('a');
      anchor.href = link.url;
      anchor.download = link.filename;
      anchor.rel = 'noopener';
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      notify(`已开始下载 ${link.filename}`);
    } catch (err) {
      handleError(err, '.pet 动作包下载失败');
    } finally {
      setDownloading(false);
    }
  };

  const handleLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await logout();
      navigate('/');
    } finally {
      setLoggingOut(false);
    }
  };

  /* ---------------------------------------------------------------------- */
  /* 派生状态                                                                */
  /* ---------------------------------------------------------------------- */

  const balance = user?.credits ?? 0;
  const inviteReward = config?.inviteRewardCredits ?? 6;
  const inviteQuota = config?.inviteQuota ?? 3;
  const defaultFrameCredits = config?.defaultFrameCredits ?? 4;
  const defaultVideoCredits = config?.defaultVideoCredits ?? 16;

  let nextStep: { kind: 'frame' | 'video'; cost: number } | null = null;
  if (selectedAction) {
    if (!frame) nextStep = { kind: 'frame', cost: selectedAction.frameCredits };
    else if (!video || video.status === 'failed') nextStep = { kind: 'video', cost: selectedAction.videoCredits };
  }
  const activeShortage: CreditShortage | null =
    shortage ??
    (nextStep && balance < nextStep.cost
      ? { kind: nextStep.kind, required: nextStep.cost, balance }
      : null);

  const stageState: 'empty' | 'frame' | 'processing' | 'ready' = videoReady
    ? 'ready'
    : videoProcessing
      ? 'processing'
      : frame
        ? 'frame'
        : 'empty';

  /* ---------------------------------------------------------------------- */
  /* 守卫                                                                    */
  /* ---------------------------------------------------------------------- */

  if (authLoading) {
    return (
      <div className="studio-boot">
        <span className="studio-boot__spinner" aria-hidden="true" />
        <span>正在打开创作台…</span>
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" replace state={{ from: '/studio' }} />;
  }

  const pipeline = selectedAction
    ? [
        {
          n: '01',
          title: '生成首帧',
          hint: frame ? '已就绪' : `需 ${selectedAction.frameCredits} 积分`,
          done: Boolean(frame),
          active: !frame,
        },
        {
          n: '02',
          title: '动作视频',
          hint: videoReady
            ? '已完成'
            : videoProcessing
              ? `生成中 ${video?.progress ?? 0}%`
              : frame
                ? videoFailed
                  ? '生成失败 · 可重新生成'
                  : `需 ${selectedAction.videoCredits} 积分`
                : '等待首帧',
          done: videoReady,
          active: Boolean(frame) && (!video || videoFailed),
        },
        {
          n: '03',
          title: '.pet 动作包',
          hint: videoReady ? '可下载' : '视频完成后开放',
          done: videoReady,
          active: videoReady,
        },
      ]
    : [];

  return (
    <div className="studio">
      <header className="studio-top">
        <div className="container studio-top__inner">
          <div className="studio-top__left">
            <Link to="/" className="studio-brand" aria-label="小宠 Animapet 首页">
              <img src="/brand/logo.png" alt="" width={34} height={34} />
              <span className="serif">小宠</span>
              <em className="latin">Animapet</em>
            </Link>
            <span className="studio-top__divider" aria-hidden="true" />
            <span className="studio-top__where mono">STUDIO · 创作台</span>
          </div>

          <div className="studio-top__right">
            <button
              type="button"
              className="studio-pill-btn"
              onClick={() => setInviteOpen(true)}
              title="邀请好友，双方都有积分"
            >
              <Ticket width={16} height={16} />
              <span>邀请好友</span>
              {inviteRemaining !== null && (
                <b className={`studio-pill-btn__badge mono ${inviteRemaining <= 0 ? 'is-empty' : ''}`}>
                  {inviteRemaining > 0 ? inviteRemaining : '0'}
                </b>
              )}
            </button>

            <button
              type="button"
              className="studio-credits"
              onClick={() => setLedgerOpen(true)}
              title="查看积分明细"
            >
              <Coins width={17} height={17} />
              <strong className="mono">{balance}</strong>
              <span>积分</span>
            </button>

            <div className="studio-user">
              <span className="studio-user__avatar serif" aria-hidden="true">
                {user.username.slice(0, 1).toUpperCase()}
              </span>
              <span className="studio-user__name" title={user.username}>
                {user.username}
              </span>
              <button
                type="button"
                className="studio-user__logout"
                onClick={() => void handleLogout()}
                disabled={loggingOut}
                aria-label="退出登录"
                title="退出登录"
              >
                <LogOut width={17} height={17} />
              </button>
            </div>
          </div>
        </div>
      </header>

      <main className="studio-main container">
        <div className="studio-heading">
          <div className="studio-heading__copy">
            <span className="eyebrow">MAKE A MOVE · 给它的新动作</span>
            <h1 className="serif">今天，让它做个什么动作？</h1>
            <p>
              先挑一只毛孩子，再选一个动作：先生成首帧，再生成动作视频。视频只在这里预览，
              带走的是可以导入桌面端的 <span className="mono">.pet</span> 动作包。
            </p>
          </div>
          <p className="studio-heading__note mono">
            每次生成逐次计费并写入积分明细
            <br />
            视频仅站内预览 · 可下载 .pet 动作包
          </p>
        </div>

        <div className="studio-layout">
          {/* 宠物架 ------------------------------------------------------ */}
          <aside className="pet-shelf" aria-label="我的宠物">
            <div className="pet-shelf__head">
              <div>
                <span className="eyebrow eyebrow--plain">MY PETS · 宠物架</span>
                <h2 className="serif">
                  我的毛孩子
                  {pets.length > 0 && <small className="mono">{String(pets.length).padStart(2, '0')}</small>}
                </h2>
              </div>
              <button
                type="button"
                className="pet-shelf__add"
                onClick={openAddModal}
                aria-label="添加宠物"
                title="添加宠物"
              >
                <Plus width={18} height={18} />
              </button>
            </div>

            {petsLoading ? (
              <div className="pet-shelf__skeleton" aria-hidden="true">
                <span />
                <span />
              </div>
            ) : pets.length === 0 ? (
              <div className="pet-shelf__empty">
                <p>宠物架还是空的。上传一张照片，把第一只毛孩子抱进来吧。</p>
              </div>
            ) : (
              <ul className="pet-list">
                {pets.map((pet) => {
                  const active = pet.id === selectedPetId;
                  return (
                    <li key={pet.id}>
                      <div className={`pet-card ${active ? 'is-active' : ''}`}>
                        <button
                          type="button"
                          className="pet-card__pick"
                          onClick={() => selectPet(pet.id)}
                          aria-pressed={active}
                        >
                          <span className="pet-card__avatar">
                            <img src={pet.refImageUrl} alt="" />
                          </span>
                          <span className="pet-card__text">
                            <strong className="serif">{pet.name}</strong>
                            <span className="mono">
                              {pet.speciesLabel || speciesLabel(pet.species)} · 1 张参考照
                            </span>
                          </span>
                        </button>
                        <button
                          type="button"
                          className="pet-card__edit"
                          onClick={() => openEditModal(pet)}
                          aria-label={`编辑 ${pet.name} 或更换参考照片`}
                          title="编辑 / 更换照片"
                        >
                          <Edit width={15} height={15} />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}

            <button type="button" className="pet-shelf__new" onClick={openAddModal}>
              <span className="pet-shelf__new-icon">
                <Plus width={17} height={17} />
              </span>
              <span>
                <strong>添加宠物</strong>
                <em className="mono">UPLOAD · 1 PHOTO</em>
              </span>
            </button>

            <p className="pet-shelf__foot">
              每只宠物保留 1 张参考照片，可随时替换；最多添加 20 只。切换宠物或动作，会回看该动作最近一次的首帧与视频。
            </p>
          </aside>

          {/* 工作区 ------------------------------------------------------ */}
          <section className="studio-work" aria-label="创作区">
            {!selectedPet ? (
              <div className="studio-empty checker">
                <div className="studio-empty__stage" aria-hidden="true">
                  <video src="/demo/cat-roll.webm" poster="/demo/cat-roll.png" autoPlay loop muted playsInline />
                  <video src="/demo/dog-meal.webm" poster="/demo/dog-meal.png" autoPlay loop muted playsInline />
                </div>
                <div className="studio-empty__copy">
                  <span className="eyebrow eyebrow--plain">START HERE · 从一张照片开始</span>
                  <h2 className="serif">先把毛孩子抱进来。</h2>
                  <p>
                    上传一张毛孩子的照片，就能为它生成首帧、动作视频，再把
                    <span className="mono"> .pet </span>
                    动作包带回桌面端。
                  </p>
                  <button type="button" className="btn btn--peach" onClick={openAddModal}>
                    <span>添加第一只宠物</span>
                    <span className="btn__icon">
                      <Plus width={17} height={17} />
                    </span>
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="studio-strip">
                  <div className="studio-strip__pet">
                    <img src={selectedPet.refImageUrl} alt="" />
                    <div>
                      <span className="mono">NOW MAKING · 正在制作</span>
                      <strong className="serif">
                        {selectedPet.name}
                        <small>{selectedPet.speciesLabel || speciesLabel(selectedPet.species)}</small>
                      </strong>
                    </div>
                  </div>
                  <Link to="/#actions" className="text-link studio-strip__link">
                    看看还有哪些动作
                    <ArrowUpRight width={15} height={15} />
                  </Link>
                </div>

                <div className="studio-work__grid">
                  {/* 舞台 ------------------------------------------------- */}
                  <div className="studio-stage-card">
                    <div className={`stage checker stage--${stageState}`}>
                      <div className="stage__topbar">
                        <span className="stage__tag mono">
                          {selectedAction
                            ? `${selectedAction.actionId} · ${selectedAction.triggerKey}`
                            : 'STAGE · 预览舞台'}
                        </span>
                        {selectedAction && <span className="stage__chip">{selectedDisplayName}</span>}
                      </div>

                      {stageState === 'ready' && video?.previewUrl && (
                        <PreviewPlayer
                          key={`${video.id}-${frame?.id ?? 0}`}
                          src={video.previewUrl}
                          poster={frame?.imageUrl}
                          label={`${selectedDisplayName} 动作预览`}
                          durationMs={video.durationMs}
                        />
                      )}

                      {stageState === 'processing' && frame && (
                        <div className="stage__frame-wrap">
                          <img
                            className="stage__frame stage__frame--dim"
                            src={frame.imageUrl}
                            alt={`${selectedDisplayName}首帧`}
                          />
                          <div className="stage__processing" role="status" aria-live="polite">
                            <span className="stage__spinner" aria-hidden="true" />
                            <strong className="serif">正在生成动作视频</strong>
                            <span className="stage__pct mono">{video?.progress ?? 0}%</span>
                            <div className="stage__progress">
                              <i style={{ width: `${video?.progress ?? 0}%` }} />
                            </div>
                            <p>请保持页面打开，完成后会自动显示预览。</p>
                          </div>
                        </div>
                      )}

                      {stageState === 'frame' && frame && (
                        <div className="stage__frame-wrap">
                          <img
                            className="stage__frame"
                            src={frame.imageUrl}
                            alt={`${selectedDisplayName}首帧`}
                          />
                          <span className="stage__badge mono">FRAME READY · 首帧已就绪</span>
                        </div>
                      )}

                      {stageState === 'empty' && (
                        <div className="stage__empty">
                          {resultsLoading || busyFrame ? (
                            <div className="stage__loading">
                              <span className="mini-spinner mini-spinner--dark" aria-hidden="true" />
                              <span>{busyFrame ? '正在生成首帧，请保持页面打开。' : '正在读取作品…'}</span>
                            </div>
                          ) : (
                            <>
                              <figure className="stage__polaroid">
                                <img
                                  src={selectedPet.refImageUrl}
                                  alt={`${selectedPet.name} 的参考照片`}
                                />
                                <figcaption className="mono">
                                  REF · {selectedPet.name} ·{' '}
                                  {selectedPet.speciesLabel || speciesLabel(selectedPet.species)}
                                </figcaption>
                              </figure>
                              <p className="stage__empty-hint">
                                参考照片已就位。在右侧选一个动作，先为它生成首帧。
                              </p>
                            </>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="stage-foot">
                      <div className="pipeline" aria-label="制作步骤">
                        {pipeline.length === 0 ? (
                          <span className="pipeline__waiting mono">正在准备动作清单…</span>
                        ) : (
                          pipeline.map((step) => (
                            <div
                              key={step.n}
                              className={`pipeline__step ${step.done ? 'is-done' : ''} ${
                                step.active ? 'is-active' : ''
                              }`}
                            >
                              <span className="pipeline__num mono">
                                {step.done ? <Check width={13} height={13} /> : step.n}
                              </span>
                              <span className="pipeline__text">
                                <strong>{step.title}</strong>
                                <em className="mono">{step.hint}</em>
                              </span>
                            </div>
                          ))
                        )}
                      </div>
                      <p className="stage-foot__policy">
                        视频仅支持站内预览，不提供下载；可带走的是包含
                        <span className="mono"> action.json </span>与绿幕
                        <span className="mono"> video.mp4 </span>的
                        <span className="mono"> .pet </span>动作包。
                      </p>
                    </div>
                  </div>

                  {/* 动作面板 --------------------------------------------- */}
                  <div className="action-panel">
                    <div className="action-panel__head">
                      <span className="eyebrow eyebrow--plain">ACTIONS · 动作清单</span>
                      <span className="action-panel__count mono">
                        {actionsLoading
                          ? 'LOADING'
                          : `${actions.length} 个 · ${
                              selectedPet.speciesLabel || speciesLabel(selectedPet.species)
                            }`}
                      </span>
                    </div>

                    {actionsLoading ? (
                      <div className="action-list action-list--skeleton" aria-hidden="true">
                        <span />
                        <span />
                        <span />
                      </div>
                    ) : actionsError ? (
                      <div className="action-error">
                        <p>{actionsError}</p>
                        <button
                          type="button"
                          className="chip-btn"
                          onClick={() => setActionsReloadKey((key) => key + 1)}
                        >
                          <Refresh width={14} height={14} />
                          重新加载
                        </button>
                      </div>
                    ) : actions.length === 0 ? (
                      <div className="action-error">
                        <p>这个物种暂时没有可用的动作，换一只宠物试试，或稍后再来。</p>
                      </div>
                    ) : (
                      <div className="action-list" role="listbox" aria-label="选择动作">
                        {actions.map((action) => {
                          const active = action.id === selectedActionId;
                          return (
                            <button
                              key={action.id}
                              type="button"
                              role="option"
                              aria-selected={active}
                              className={`studio-action-card ${active ? 'is-active' : ''}`}
                              onClick={() => selectAction(action.id)}
                            >
                              <span className="studio-action-card__thumb checker">
                                <img src={action.posterUrl} alt="" />
                              </span>
                              <span className="studio-action-card__body">
                                <span className="studio-action-card__title">
                                  <strong className="serif">{petActionName(selectedPet.name, action.name)}</strong>
                                  <em className="mono">{action.triggerLabel}</em>
                                </span>
                                <span className="studio-action-card__desc">{action.description}</span>
                                <span className="studio-action-card__prices mono">
                                  <span>首帧 {action.frameCredits}</span>
                                  <i aria-hidden="true" />
                                  <span>视频 {action.videoCredits}</span>
                                </span>
                              </span>
                              <span className="studio-action-card__radio" aria-hidden="true">
                                {active && <Check width={13} height={13} />}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {selectedAction && (
                      <div className="gen-box">
                        <div className="gen-box__head">
                          <div>
                            <span className="mono gen-box__eyebrow">NOW MAKING · 当前动作</span>
                            <h3 className="serif">{selectedDisplayName}</h3>
                          </div>
                          <span className="tag-chip">{selectedAction.triggerLabel}</span>
                        </div>
                        <p className="gen-box__desc">{selectedAction.description}</p>

                        <div className="price-row">
                          <div className="price-cell">
                            <span className="mono">STEP 01 · 首帧</span>
                            <strong>
                              {selectedAction.frameCredits}
                              <small>积分</small>
                            </strong>
                          </div>
                          <div className="price-cell">
                            <span className="mono">STEP 02 · 视频</span>
                            <strong>
                              {selectedAction.videoCredits}
                              <small>积分</small>
                            </strong>
                          </div>
                        </div>

                        {resultsError && (
                          <div className="studio-alert studio-alert--row" role="alert">
                            <span>{resultsError}</span>
                            <button type="button" className="chip-btn" onClick={() => void loadResults()}>
                              <Refresh width={14} height={14} />
                              重试
                            </button>
                          </div>
                        )}

                        {activeShortage && (
                          <div className="credit-guide" role="status">
                            <span className="credit-guide__icon" aria-hidden="true">
                              <Ticket width={18} height={18} />
                            </span>
                            <div className="credit-guide__text">
                              <strong>
                                积分不足，还差{' '}
                                {Math.max(0, activeShortage.required - balance)} 积分
                              </strong>
                              <p>
                                {activeShortage.kind === 'video' ? '动作视频' : '首帧'}需要{' '}
                                {activeShortage.required} 积分，当前余额 {balance}。小宠不接入在线支付：可使用兑换码充值积分，或邀请好友注册得 +{inviteReward}{' '}
                                积分（好友也会获得注册赠送积分）。
                              </p>
                            </div>
                            <div className="credit-guide__actions">
                              <button
                                type="button"
                                className="chip-btn chip-btn--solid"
                                onClick={() => setLedgerOpen(true)}
                              >
                                <Coins width={14} height={14} />
                                兑换码充值
                              </button>
                              <button
                                type="button"
                                className="chip-btn"
                                onClick={() => setInviteOpen(true)}
                              >
                                <Ticket width={14} height={14} />
                                去邀请好友
                              </button>
                              <button
                                type="button"
                                className="chip-btn"
                                onClick={() => void refresh()}
                              >
                                <Refresh width={14} height={14} />
                                刷新积分
                              </button>
                            </div>
                          </div>
                        )}

                        <div className="gen-actions">
                          {!frame && (
                            <button
                              type="button"
                              className="gen-btn gen-btn--primary"
                              onClick={() => void doGenerateFrame()}
                              disabled={genLocked}
                            >
                              <span className="gen-btn__icon">
                                {busyFrame ? <span className="mini-spinner" aria-hidden="true" /> : <Spark width={18} height={18} />}
                              </span>
                              <span className="gen-btn__text">
                                <strong>{busyFrame ? '正在生成首帧…' : '生成首帧'}</strong>
                                <em className="mono">STEP 01 · 先看看它的样子</em>
                              </span>
                              <span className="gen-btn__cost mono">-{selectedAction.frameCredits}</span>
                            </button>
                          )}

                          {frame && (!video || videoFailed) && (
                            <button
                              type="button"
                              className="gen-btn gen-btn--primary"
                              onClick={() => void doGenerateVideo()}
                              disabled={genLocked}
                            >
                              <span className="gen-btn__icon">
                                {busyVideo ? <span className="mini-spinner" aria-hidden="true" /> : <Play width={18} height={18} />}
                              </span>
                              <span className="gen-btn__text">
                                <strong>{busyVideo ? '正在开始生成…' : '生成动作视频'}</strong>
                                <em className="mono">STEP 02 · 根据首帧生成循环视频</em>
                              </span>
                              <span className="gen-btn__cost mono">-{selectedAction.videoCredits}</span>
                            </button>
                          )}

                          {videoFailed && (
                            <div className="studio-alert studio-alert--row" role="alert">
                              <span>本次动作视频生成未成功，积分已退回。可以重新生成动作视频。</span>
                            </div>
                          )}

                          {videoProcessing && (
                            <div className="gen-progress" role="status" aria-live="polite">
                              <div className="gen-progress__head">
                                <span>
                                  <Refresh width={15} height={15} className="spin" />
                                  动作视频生成中
                                </span>
                                <b className="mono">{video?.progress ?? 0}%</b>
                              </div>
                              <div className="gen-progress__bar">
                                <i style={{ width: `${video?.progress ?? 0}%` }} />
                              </div>
                              <p>请保持页面打开；完成后会自动显示预览，可下载 .pet 动作包。</p>
                            </div>
                          )}

                          {completedVideo && (
                            <div className="gen-done">
                              <div className="gen-done__head">
                                <span className="gen-done__tick" aria-hidden="true">
                                  <Check width={15} height={15} />
                                </span>
                                <div>
                                  <strong>
                                    {completedIsCurrent ? '动作视频已生成' : '已生成的动作包可继续下载'}
                                  </strong>
                                  <span className="mono">
                                    READY · 循环约{' '}
                                    {completedVideo.durationMs ? Math.round(completedVideo.durationMs / 100) / 10 : '—'}s
                                    {completedIsCurrent ? '' : ' · 无需重新生成'}
                                  </span>
                                </div>
                              </div>
                              <button
                                type="button"
                                className="gen-btn gen-btn--primary"
                                onClick={() => void handleDownload(completedVideo)}
                                disabled={downloading || busyFrame}
                              >
                                <span className="gen-btn__icon">
                                  {downloading ? <span className="mini-spinner" aria-hidden="true" /> : <Download width={18} height={18} />}
                                </span>
                                <span className="gen-btn__text">
                                  <strong>{downloading ? '正在获取临时下载链接…' : '下载 .pet 动作包'}</strong>
                                  <em className="mono">ZIP · action.json + video.mp4</em>
                                </span>
                                <span className="gen-btn__cost mono">.pet</span>
                              </button>
                              <p className="gen-done__note">
                                视频仅供预览，可下载 .pet 动作包；每次下载都会生成临时链接，过期后重新点击即可，无需再次生成；重新生成会再次扣除积分。
                              </p>
                            </div>
                          )}

                          {frame && (
                            <button
                              type="button"
                              className="gen-btn gen-btn--ghost"
                              onClick={() => setConfirmRegen(true)}
                              disabled={genLocked || Boolean(videoProcessing)}
                            >
                              <span className="gen-btn__icon">
                                {busyFrame ? <span className="mini-spinner mini-spinner--dark" aria-hidden="true" /> : <Refresh width={17} height={17} />}
                              </span>
                              <span className="gen-btn__text">
                                <strong>{busyFrame ? '正在重新生成首帧…' : '重新生成首帧'}</strong>
                                <em className="mono">换一张新首帧后再做视频</em>
                              </span>
                              <span className="gen-btn__cost mono">-{selectedAction.frameCredits}</span>
                            </button>
                          )}
                        </div>

                        <p className="gen-box__note">
                          生成过程中请保持页面打开；每次生成都会扣除积分并写入明细；视频基于首帧生成，如需重做视频请先重新生成首帧。
                        </p>
                      </div>
                    )}
                  </div>
                </div>
              </>
            )}
          </section>
        </div>
      </main>

      {/* 弹窗 -------------------------------------------------------------- */}
      <PetModal
        open={petModal.open}
        mode={petModal.mode}
        pet={petModal.pet}
        speciesOptions={speciesOptions}
        onClose={closePetModal}
        onSaved={handlePetSaved}
        onPartialUpdate={handlePetPartialUpdate}
        onDelete={handleDeletePet}
      />

      <InviteModal
        open={inviteOpen}
        onClose={() => setInviteOpen(false)}
        rewardPerInvite={inviteReward}
        quota={inviteQuota}
        onNotify={notify}
        onQuotaChange={setInviteRemaining}
      />

      <LedgerModal
        open={ledgerOpen}
        onClose={() => setLedgerOpen(false)}
        credits={balance}
        defaultFrameCredits={defaultFrameCredits}
        defaultVideoCredits={defaultVideoCredits}
        onSyncCredits={setCredits}
      />

      <Modal
        open={confirmRegen}
        onClose={() => {
          if (!busyFrame) setConfirmRegen(false);
        }}
        locked={busyFrame}
        size="sm"
        eyebrow="REGENERATE · 重新生成首帧"
        title={`再为「${selectedDisplayName}」生成一张新首帧？`}
        footer={
          <>
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={() => setConfirmRegen(false)}
              disabled={busyFrame}
            >
              再想想
            </button>
            <button
              type="button"
              className="btn btn--peach btn--sm modal-submit"
              onClick={() => void doGenerateFrame()}
              disabled={busyFrame}
            >
              <span>{busyFrame ? '正在生成首帧…' : `确认生成 · -${selectedAction?.frameCredits ?? 0} 积分`}</span>
              <span className="btn__icon">
                {busyFrame ? <span className="mini-spinner" aria-hidden="true" /> : <Spark width={16} height={16} />}
              </span>
            </button>
          </>
        }
      >
        <div className="confirm-copy">
          <p>
            将扣除 <b>{selectedAction?.frameCredits ?? 0} 积分</b>，生成新的
            <b>「{selectedDisplayName}」</b>首帧。
          </p>
          <p>
            {video
              ? '当前首帧会被新首帧替换；之前已生成的动作包仍可继续下载，如需新的动作视频需基于新首帧再次生成并扣费。'
              : '当前首帧会被新首帧替换。'}
          </p>
        </div>
      </Modal>

      {toast && (
        <div
          key={toast.id}
          className={`studio-toast ${toast.tone === 'error' ? 'is-error' : ''}`}
          role={toast.tone === 'error' ? 'alert' : 'status'}
        >
          <i aria-hidden="true" />
          <span>{toast.message}</span>
        </div>
      )}
    </div>
  );
}

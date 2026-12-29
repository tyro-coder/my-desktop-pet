import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import '../styles/landing.css';
import '../styles/landing-sections.css';
import { Reveal } from '../components/Reveal';
import { TransparentVideo } from '../components/TransparentVideo';
import {
  ArrowDown,
  ArrowRight,
  ArrowUpRight,
  Close,
  Download,
  Menu,
} from '../components/Icons';
import { api, type DownloadsResponse, type PublicConfig } from '../lib/api';
import {
  heroClips,
  showcaseActions,
  speciesMeta,
  tickerItems,
  type Species,
} from '../data/landing';

const navItems = [
  { label: '动作陈列', href: '#actions' },
  { label: '制作流程', href: '#how' },
  { label: '桌面日常', href: '#desktop' },
  { label: '下载', href: '#download' },
  { label: '邀请有礼', href: '#invite' },
];

const downloadMeta: Record<
  'mac' | 'win',
  {
    tag: string;
    glyph: string;
    title: string;
    meta: string;
    buttonLabel: string;
    fallbackNotes: string;
    unavailableNotes: string;
  }
> = {
  mac: {
    tag: 'PLATFORM / MACOS',
    glyph: 'Mac',
    title: 'macOS 桌面端',
    meta: 'Universal · Apple Silicon / Intel',
    buttonLabel: 'Mac 版',
    fallbackNotes: '适用于 macOS 的桌面端安装包，下载后打开 .dmg 安装。',
    unavailableNotes: 'Mac 版安装包正在准备中，发布后会出现在这里。',
  },
  win: {
    tag: 'PLATFORM / WINDOWS',
    glyph: 'Win',
    title: 'Windows 桌面端',
    meta: 'Windows 10+ · x64',
    buttonLabel: 'Windows 版',
    fallbackNotes: '适用于 Windows 的桌面端安装包，下载后运行 .msi 安装。',
    unavailableNotes: 'Windows 版安装包正在准备中，发布后会出现在这里。',
  },
};

function formatVersionLabel(version: string): string {
  return /^v/i.test(version) ? version : `v${version}`;
}

function formatReleaseDate(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}.${month}.${day}`;
}

export default function Landing() {
  const [species, setSpecies] = useState<Species>('cat');
  const [menuOpen, setMenuOpen] = useState(false);
  const [downloads, setDownloads] = useState<DownloadsResponse['downloads'] | null>(null);
  const [downloadsFailed, setDownloadsFailed] = useState(false);
  const [downloadsReloadKey, setDownloadsReloadKey] = useState(0);
  const [siteConfig, setSiteConfig] = useState<PublicConfig | null>(null);

  useEffect(() => {
    document.body.classList.toggle('menu-open', menuOpen);
    return () => document.body.classList.remove('menu-open');
  }, [menuOpen]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // 首次加载带锚点（如 /#download）时，等页面渲染完成后滚动到目标区块
  useEffect(() => {
    if (!window.location.hash) return undefined;
    const id = window.location.hash.slice(1);
    const timer = window.setTimeout(() => {
      document.getElementById(id)?.scrollIntoView({ block: 'start' });
    }, 80);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setDownloadsFailed(false);
    api<DownloadsResponse>('/api/downloads')
      .then((res) => {
        if (!cancelled) setDownloads(res.downloads);
      })
      .catch(() => {
        if (!cancelled) setDownloadsFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [downloadsReloadKey]);

  useEffect(() => {
    let cancelled = false;
    api<{ config: PublicConfig }>('/api/config')
      .then((res) => {
        if (!cancelled) setSiteConfig(res.config);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const actions = showcaseActions[species];
  const signupCredits = siteConfig?.signupCredits ?? 4;
  const inviteReward = siteConfig?.inviteRewardCredits ?? 6;
  const inviteQuota = siteConfig?.inviteQuota ?? 3;
  const frameCredits = siteConfig?.defaultFrameCredits ?? 4;
  const videoCredits = siteConfig?.defaultVideoCredits ?? 16;
  const inviteTotal = inviteReward * inviteQuota;

  return (
    <div className="landing">
      <header className={`site-header ${menuOpen ? 'is-open' : ''}`}>
        <div className="container site-header__inner">
          <Link
            to="/"
            className="brand"
            aria-label="小宠 Animapet 首页"
            onClick={() => setMenuOpen(false)}
          >
            <img src="/brand/logo.png" alt="" width={40} height={40} />
            <span className="brand__text">
              <strong className="serif">小宠</strong>
              <span className="latin">Animapet</span>
            </span>
          </Link>

          <nav className="site-nav" aria-label="页面导航">
            {navItems.map((item) => (
              <a key={item.href} href={item.href}>
                {item.label}
              </a>
            ))}
          </nav>

          <div className="site-header__actions">
            <Link to="/login" className="site-header__login">
              登录
            </Link>
            <Link to="/studio" className="btn btn--sm site-header__cta">
              <span>进入创作台</span>
              <span className="btn__icon">
                <ArrowUpRight width={16} height={16} />
              </span>
            </Link>
          </div>

          <button
            type="button"
            className="menu-toggle"
            aria-label={menuOpen ? '关闭菜单' : '打开菜单'}
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((value) => !value)}
          >
            {menuOpen ? <Close /> : <Menu />}
          </button>
        </div>

        {menuOpen && (
          <div className="mobile-menu">
            <nav aria-label="移动端导航">
              {navItems.map((item) => (
                <a
                  key={item.href}
                  href={item.href}
                  onClick={() => setMenuOpen(false)}
                >
                  <span className="serif">{item.label}</span>
                  <ArrowDown width={16} height={16} />
                </a>
              ))}
            </nav>
            <div className="mobile-menu__actions">
              <Link
                to="/login"
                className="btn btn--ghost"
                onClick={() => setMenuOpen(false)}
              >
                登录
              </Link>
              <Link
                to="/studio"
                className="btn btn--peach"
                onClick={() => setMenuOpen(false)}
              >
                <span>进入创作台</span>
                <span className="btn__icon">
                  <ArrowUpRight width={16} height={16} />
                </span>
              </Link>
            </div>
          </div>
        )}
      </header>

      <main>
        {/* ================================================================
            Hero
           ================================================================ */}
        <section className="hero" aria-labelledby="hero-title">
          <div className="hero__glow hero__glow--a" aria-hidden="true" />
          <div className="hero__glow hero__glow--b" aria-hidden="true" />
          <div className="container hero__inner">
            <div className="hero__copy">
              <p className="eyebrow hero__eyebrow">Animapet · 桌面宠物动作工坊</p>
              <h1 id="hero-title" className="hero__title serif">
                把毛孩子，
                <br />
                <span className="hero__mark">带到工位上。</span>
              </h1>
              <p className="hero__lede">选一张毛孩子照片，即可生成你的专属毛孩子桌宠</p>
              <div className="hero__cta">
                <Link to="/studio" className="btn btn--peach">
                  <span>用一张照片开始</span>
                  <span className="btn__icon">
                    <ArrowUpRight width={18} height={18} />
                  </span>
                </Link>
                <a href="#actions" className="btn btn--ghost">
                  先看看动作陈列
                  <ArrowDown width={16} height={16} />
                </a>
              </div>
              <p className="hero__micro">
                <span className="mono">NOTE</span>
                注册需要邀请码，新朋友赠 {signupCredits} 积分，可先做一张首帧。
              </p>
            </div>

            <div className="hero__art" aria-label="小宠动作预览">
              <div className="hero__art-glow" aria-hidden="true" />

              <div className="film-sheet" aria-hidden="true">
                <div className="film-sheet__head mono">
                  <span>ANIMAPET / CONTACT SHEET</span>
                  <span>NO. 026</span>
                </div>
                <div className="film-sheet__perf">
                  {Array.from({ length: 9 }).map((_, index) => (
                    <i key={index} />
                  ))}
                </div>
                <div className="film-sheet__lines" />
                <div className="film-sheet__foot mono">
                  <span>PET · MOTION · LOOP</span>
                  <span>2026</span>
                </div>
              </div>

              <div className="stage-card">
                <div className="stage-card__screen checker">
                  <div className="stage-card__light" aria-hidden="true" />
                  <div className="stage-card__top">
                    <span className="live-tag">
                      <i aria-hidden="true" />
                      Live preview
                    </span>
                    <span className="mono stage-card__spec">VP9 alpha · 720²</span>
                  </div>
                  <TransparentVideo
                    className="stage-card__video"
                    src={heroClips.stage.video}
                    poster={heroClips.stage.poster}
                    label="露肚皮：透明背景的猫咪动作循环预览"
                  />
                  <div className="stage-card__caption">
                    <span className="mono">ACTION 02 · singleClick</span>
                    <strong className="serif">露肚皮</strong>
                  </div>
                  <span className="crop-mark crop-mark--tl" aria-hidden="true" />
                  <span className="crop-mark crop-mark--br" aria-hidden="true" />
                </div>
                <div className="stage-card__bar">
                  <span>
                    小宠动作预览 <i className="mono">/ 透明通道</i>
                  </span>
                  <img src="/brand/logo.png" alt="" width={34} height={34} />
                </div>
              </div>

              <figure className="hero-photo">
                <span className="hero-photo__tape" aria-hidden="true" />
                <img
                  src="/demo/cat-source.jpg"
                  alt="一张猫咪参考照片"
                  width={900}
                  height={900}
                />
                <figcaption>
                  <span className="serif">参考照片</span>
                  <span className="mono">1 张 / 就够</span>
                </figcaption>
                <span className="hero-photo__arrow" aria-hidden="true">
                  <svg viewBox="0 0 64 40" fill="none">
                    <path
                      d="M4 32C16 8 38 4 58 14"
                      stroke="currentColor"
                      strokeWidth="1.4"
                      strokeDasharray="4 5"
                      strokeLinecap="round"
                    />
                    <path
                      d="m50 6 9 8-11 4"
                      stroke="currentColor"
                      strokeWidth="1.4"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </span>
              </figure>

              <div className="hero-dog">
                <div className="hero-dog__frame checker">
                  <TransparentVideo
                    src={heroClips.side.video}
                    poster={heroClips.side.poster}
                    label="狗狗玩球动作预览"
                  />
                </div>
                <div className="hero-dog__label">
                  <span className="mono">DOG · 也可以</span>
                  <span>猫狗都行</span>
                </div>
              </div>

              <div className="hero-seal" aria-hidden="true">
                <svg viewBox="0 0 120 120">
                  <defs>
                    <path
                      id="seal-circle"
                      d="M60,60 m-44,0 a44,44 0 1,1 88,0 a44,44 0 1,1 -88,0"
                    />
                  </defs>
                  <text>
                    <textPath href="#seal-circle">
                      ANIMAPET STUDIO · FROM ONE PHOTO ·
                    </textPath>
                  </text>
                </svg>
                <img src="/brand/logo.png" alt="" width={40} height={40} />
              </div>
            </div>
          </div>
        </section>

        {/* ================================================================
            Ticker
           ================================================================ */}
        <div className="ticker" aria-label="可绑定的桌面提醒与互动示例">
          <div className="ticker__track">
            {[0, 1].map((copy) => (
              <div
                className="ticker__group"
                key={copy}
                aria-hidden={copy === 1}
              >
                {tickerItems.map((item) => (
                  <span className="ticker__item" key={item.label}>
                    <span>{item.label}</span>
                    <i className="mono">{item.trigger}</i>
                    <b aria-hidden="true" />
                  </span>
                ))}
              </div>
            ))}
          </div>
        </div>

        {/* ================================================================
            Actions
           ================================================================ */}
        <section className="section actions" id="actions">
          <div className="container">
            <Reveal className="section-head">
              <span className="eyebrow">01 / 动作陈列</span>
              <div className="section-head__row">
                <h2 className="section-title serif">不止这些动作</h2>
                <p className="section-head__note">
                  猫和狗各三个动作，都是小宠桌面端里真实在用的片段：透明背景、无缝循环。在创作台里，它们会被换成你自己的毛孩子。
                </p>
              </div>
            </Reveal>

            <Reveal className="showcase__bar" delay={80}>
              <div className="species-switch" role="tablist" aria-label="选择物种">
                {(['cat', 'dog'] as Species[]).map((key) => {
                  const meta = speciesMeta[key];
                  const active = species === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      className={`species-switch__btn ${active ? 'is-active' : ''}`}
                      onClick={() => setSpecies(key)}
                    >
                      <img src={meta.photo} alt="" width={36} height={36} />
                      <span className="serif">{meta.label}</span>
                      <span className="mono">{meta.latin}</span>
                    </button>
                  );
                })}
              </div>
              <span className="showcase__hint mono">
                透明背景循环 · 共 3 个动作
              </span>
            </Reveal>

            <div className="showcase__grid" key={species}>
              {actions.map((action, index) => (
                <Reveal
                  key={action.actionId}
                  className={`action-card action-card--${action.tint}`}
                  delay={index * 90}
                >
                  <div className="action-card__top">
                    <span className="mono">NO. {action.code}</span>
                    <span className="trigger-chip">
                      <i aria-hidden="true" />
                      {action.triggerLabel}
                      <b className="mono">{action.trigger}</b>
                    </span>
                  </div>

                  <div className="action-card__media">
                    <span className="action-card__halo" aria-hidden="true" />
                    <TransparentVideo
                      src={action.video}
                      poster={action.poster}
                      label={`${speciesMeta[species].label}：${action.name} 动作预览`}
                    />
                  </div>

                  <div className="action-card__body">
                    <div>
                      <h3 className="serif">{action.name}</h3>
                      <p>{action.desc}</p>
                    </div>
                    <Link
                      to="/studio"
                      className="round-link"
                      aria-label={`用我的${speciesMeta[species].label}生成${action.name}`}
                    >
                      <ArrowUpRight width={18} height={18} />
                    </Link>
                  </div>

                  <div className="action-card__foot mono">
                    <span>action.json</span>
                    <i />
                    <span>video.mp4</span>
                    <i />
                    <span>.pet</span>
                  </div>
                </Reveal>
              ))}
            </div>

            <Reveal className="showcase__foot" delay={120}>
              <p>
                想要上面这些动作长成你家毛孩子的样子？
                <Link to="/studio" className="text-link">
                  去创作台做我的版本
                  <ArrowRight width={16} height={16} />
                </Link>
              </p>
              <span className="mono">FROM ONE PHOTO · TO YOUR DESKTOP</span>
            </Reveal>
          </div>
        </section>

        {/* ================================================================
            How it works (dark spread)
           ================================================================ */}
        <section className="steps" id="how">
          <div className="container">
            <Reveal className="steps__head">
              <div>
                <span className="eyebrow eyebrow--light">02 / 制作流程</span>
                <h2 className="section-title section-title--light serif">
                  从相册里的一张照片，
                  <br />
                  <span className="steps__accent">到桌面上的它。</span>
                </h2>
              </div>
              <p className="steps__note">
                不用写提示词，也不用会剪辑。选好动作、确认首帧、生成视频，然后把
                <span className="mono steps__inline-code">.pet</span>
                动作包带走。每一步花多少积分，界面都会提前写清楚。
              </p>
            </Reveal>

            <div className="steps__grid">
              <Reveal className="step" delay={0}>
                <div className="step__visual step__visual--photo">
                  <span className="step__tag mono">01 / REFERENCE</span>
                  <figure className="step-photo">
                    <span className="step-photo__tape" aria-hidden="true" />
                    <img
                      src="/demo/cat-source.jpg"
                      alt="上传的宠物参考照片"
                      width={900}
                      height={900}
                    />
                    <figcaption className="mono">
                      <span>cat-source.jpg</span>
                      <span>1 / 1</span>
                    </figcaption>
                  </figure>
                  <span className="step__stamp serif">只留一张</span>
                </div>
                <div className="step__body">
                  <span className="step__num mono">STEP 01</span>
                  <h3 className="serif">上传一张照片</h3>
                  <p>
                    选好物种，给宠物起个名字，再上传一张看得清脸和毛色的照片。每只宠物只保留一张参考图，之后随时可以替换。
                  </p>
                  <span className="step__meta mono">1 张照片 · 多物种可选 · 可添加多只宠物</span>
                </div>
              </Reveal>

              <Reveal className="step" delay={110}>
                <div className="step__visual step__visual--frame">
                  <span className="step__tag mono">02 / FIRST FRAME</span>
                  <div className="step-frame checker">
                    <div className="step-frame__light" aria-hidden="true" />
                    <img
                      src="/demo/cat-roll.png"
                      alt="生成的猫咪露肚皮首帧，透明背景"
                      width={720}
                      height={720}
                    />
                  </div>
                  <div className="step__prices">
                    <span className="price-chip">
                      <i className="dot dot--brand" aria-hidden="true" />
                      首帧 <b className="mono">{frameCredits}</b> 积分
                    </span>
                    <span className="price-chip">
                      <i className="dot dot--ink" aria-hidden="true" />
                      视频 <b className="mono">{videoCredits}</b> 积分起
                    </span>
                  </div>
                </div>
                <div className="step__body">
                  <span className="step__num mono">STEP 02</span>
                  <h3 className="serif">生成首帧，再做动作</h3>
                  <p>
                    选一个动作，先花积分生成首帧图；姿态满意后，再生成无缝循环的动作视频。每次生成都会单独计费，价格按动作标好。
                  </p>
                  <span className="step__meta mono">首帧默认 {frameCredits} 积分 · 视频默认 {videoCredits} 积分 · 可按动作调整</span>
                </div>
              </Reveal>

              <Reveal className="step" delay={220}>
                <div className="step__visual step__visual--pack">
                  <span className="step__tag mono">03 / ACTION PACK</span>
                  <div className="pet-pack">
                    <div className="pet-pack__head">
                      <span className="pet-pack__ext mono">.pet</span>
                      <span className="serif">动作包</span>
                    </div>
                    <ul>
                      <li>
                        <span className="mono">action.json</span>
                        <span>动作元数据 · schema 3</span>
                      </li>
                      <li>
                        <span className="mono">video.mp4</span>
                        <span>绿幕动作视频</span>
                      </li>
                    </ul>
                    <div className="pet-pack__foot mono">
                      <span>author · animapet</span>
                      <span>v1.0.0</span>
                    </div>
                  </div>
                  <span className="pet-pack__note">
                    在线预览，不提供视频下载
                  </span>
                </div>
                <div className="step__body">
                  <span className="step__num mono">STEP 03</span>
                  <h3 className="serif">带走 .pet 动作包</h3>
                  <p>
                    动作视频只在站内预览，不提供下载；可带走的是打包好的
                    <span className="mono steps__inline-code">.pet</span>
                    动作包。导入小宠桌面端，绑定提醒或点击事件就能用。
                  </p>
                  <span className="step__meta mono">在线预览 · 仅 .pet 可下载 · 桌面端导入</span>
                </div>
              </Reveal>
            </div>
          </div>
        </section>

        {/* ================================================================
            Desktop daily
           ================================================================ */}
        <section className="section daily" id="desktop">
          <div className="container daily__inner">
            <Reveal className="daily__copy">
              <span className="eyebrow">03 / 桌面日常</span>
              <h2 className="section-title serif">
                它不只是一段
                <br />
                会动的画面。
              </h2>
              <p className="daily__lede">
                导入小宠桌面端后，每个 .pet 动作都能绑定到桌面上的真实时刻。工作的时候，它就在屏幕边上，不吵，但一直在。
              </p>

              <ul className="daily__list">
                <li>
                  <span className="daily__list-k mono">REMIND</span>
                  <div>
                    <strong className="serif">到点提醒</strong>
                    <span>久坐、喝水、午餐、下班，都可以换成它的专属动作。</span>
                  </div>
                </li>
                <li>
                  <span className="daily__list-k mono">INTERACT</span>
                  <div>
                    <strong className="serif">点击互动</strong>
                    <span>单击或双击，让它露个肚皮、回应你一下。</span>
                  </div>
                </li>
                <li>
                  <span className="daily__list-k mono">ROUTINE</span>
                  <div>
                    <strong className="serif">常驻与唤醒</strong>
                    <span>未绑定的动作轮流常驻；开机唤醒、锁屏解锁也能接住。</span>
                  </div>
                </li>
              </ul>

              <div className="daily__tags mono">
                <span>macOS / Windows</span>
                <span>单动作 .pet</span>
                <span>schema 3</span>
                <span>本机 ffmpeg 转码</span>
              </div>
            </Reveal>

            <Reveal className="daily__art" delay={120}>
              <div className="desk">
                <div className="desk__bar">
                  <span className="desk__dots" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </span>
                  <span className="mono desk__clock">15:00 · 午餐时间</span>
                  <span className="mono desk__brandline">小宠 · 桌面</span>
                </div>
                <div className="desk__scene">
                  <div className="desk__sun" aria-hidden="true" />
                  <div className="desk__grid" aria-hidden="true" />
                  <div className="desk__reminder">
                    <img src="/brand/logo.png" alt="" width={36} height={36} />
                    <div>
                      <strong className="serif">午餐时间到</strong>
                      <span>该带毛孩子去干饭啦</span>
                    </div>
                    <span className="desk__reminder-tag mono">lunch</span>
                  </div>
                  <TransparentVideo
                    className="desk__pet"
                    src="/demo/cat-meal.webm"
                    poster="/demo/cat-meal.png"
                    label="桌面上的猫咪吃东西动作"
                  />
                  <div className="desk__caption mono">
                    <span>pet window · transparent</span>
                    <span>always on top</span>
                  </div>
                </div>
              </div>

              <div className="desk-bind">
                <div className="desk-bind__head">
                  <span className="mono">TRIGGER BINDINGS</span>
                  <span className="mono">3 ACTIONS</span>
                </div>
                <div className="desk-bind__row">
                  <span>默认常驻</span>
                  <i className="mono">idle</i>
                  <b>玩球</b>
                </div>
                <div className="desk-bind__row">
                  <span>单击互动</span>
                  <i className="mono">singleClick</i>
                  <b>露肚皮</b>
                </div>
                <div className="desk-bind__row">
                  <span>午餐提醒</span>
                  <i className="mono">lunch</i>
                  <b>吃东西</b>
                </div>
              </div>
              <p className="daily__art-note mono">
                桌面端效果示意
              </p>
            </Reveal>
          </div>
        </section>

        {/* ================================================================
            Download
           ================================================================ */}
        <section className="section download" id="download" aria-labelledby="download-title">
          <div className="container">
            <Reveal className="section-head">
              <span className="eyebrow">04 / 下载桌面端</span>
              <div className="section-head__row">
                <h2 id="download-title" className="section-title serif">
                  把桌面端带回去，
                  <br />
                  让它在屏幕上住下来。
                </h2>
                <p className="section-head__note">
                  小宠桌面端支持 Mac 与 Windows。安装后导入创作台生成的
                  <span className="mono"> .pet </span>
                  动作包，绑定提醒或点击事件，就能让它常驻桌面。
                </p>
              </div>
            </Reveal>

            <div className="download__grid">
              {(['mac', 'win'] as const).map((platform, index) => {
                const meta = downloadMeta[platform];
                const release = downloads?.[platform] ?? null;
                const loading = downloads === null && !downloadsFailed;
                const releaseDate = release ? formatReleaseDate(release.publishedAt) : null;
                return (
                  <Reveal
                    key={platform}
                    className={`download-card download-card--${platform}`}
                    delay={index * 110}
                  >
                    <div className="download-card__top">
                      <span className="mono download-card__platform">{meta.tag}</span>
                      {release ? (
                        <span className="mono download-card__version">
                          {formatVersionLabel(release.version)}
                        </span>
                      ) : (
                        <span className="mono download-card__version is-empty">
                          {loading ? 'LOADING' : 'COMING SOON'}
                        </span>
                      )}
                    </div>

                    <div className="download-card__body">
                      <div className="download-card__identity">
                        <span className="download-card__glyph serif" aria-hidden="true">
                          {meta.glyph}
                        </span>
                        <div>
                          <h3 className="serif">{meta.title}</h3>
                          <p className="download-card__meta mono">{meta.meta}</p>
                        </div>
                      </div>
                      <p className="download-card__notes">
                        {release
                          ? release.notes || meta.fallbackNotes
                          : loading
                            ? '正在获取最新版本信息…'
                            : meta.unavailableNotes}
                      </p>
                    </div>

                    <div className="download-card__foot">
                      {release ? (
                        <>
                          <span className="mono download-card__date">
                            {releaseDate ? `发布于 ${releaseDate}` : '当前版本'}
                          </span>
                          <a
                            href={release.downloadUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="btn btn--peach btn--sm download-card__btn"
                            aria-label={`下载小宠桌面端 ${meta.title} ${formatVersionLabel(release.version)}`}
                          >
                            <span>下载 {meta.buttonLabel}</span>
                            <span className="btn__icon">
                              <Download width={16} height={16} />
                            </span>
                          </a>
                        </>
                      ) : downloadsFailed ? (
                        <>
                          <span className="mono download-card__date">版本信息暂不可用</span>
                          <button
                            type="button"
                            className="btn btn--ghost btn--sm download-card__btn"
                            onClick={() => {
                              setDownloads(null);
                              setDownloadsReloadKey((key) => key + 1);
                            }}
                          >
                            <span>重新获取</span>
                            <span className="btn__icon">
                              <ArrowUpRight width={16} height={16} />
                            </span>
                          </button>
                        </>
                      ) : (
                        <>
                          <span className="mono download-card__date">
                            {loading ? '正在读取版本…' : '暂未发布'}
                          </span>
                          <span className="download-card__pending mono">等待管理员发布</span>
                        </>
                      )}
                    </div>
                  </Reveal>
                );
              })}
            </div>

            <Reveal className="download__foot" delay={160}>
              <span className="mono">.pet READY · 安装后即可导入创作台生成的 .pet 动作包</span>
            </Reveal>
          </div>
        </section>

        {/* ================================================================
            Invite
           ================================================================ */}
        <section className="section invite" id="invite">
          <div className="container invite__inner">
            <Reveal className="invite__copy">
              <span className="eyebrow">05 / 邀请有礼</span>
              <h2 className="section-title serif">
                带朋友来，
                <br />
                一起养在桌面里。
              </h2>
              <p className="invite__lede">
                积分来自注册赠送、邀请好友与兑换码，积分兑换仅支持使用兑换码。注册需要一枚邀请码，新朋友会收到 {signupCredits} 积分作为见面礼；你每邀请成功一位好友，也会收到 {inviteReward} 积分的谢礼。
              </p>
              <ul className="invite__rules">
                <li>
                  <span className="mono">01</span>
                  <p>注册必须填写邀请码；新用户注册成功后获得 {signupCredits} 积分。</p>
                </li>
                <li>
                  <span className="mono">02</span>
                  <p>每位用户最多生成 {inviteQuota} 个一次性邀请码。</p>
                </li>
                <li>
                  <span className="mono">03</span>
                  <p>每成功邀请 1 位好友完成注册，邀请人获得 {inviteReward} 积分。</p>
                </li>
                <li>
                  <span className="mono">04</span>
                  <p>积分可通过注册、邀请或管理员发布的兑换码获得；首帧默认 {frameCredits} 积分，视频默认 {videoCredits} 积分，以创作台标价为准。</p>
                </li>
              </ul>
              <Link to="/studio" className="btn invite__cta">
                <span>进入创作台，生成我的邀请码</span>
                <span className="btn__icon">
                  <ArrowUpRight width={18} height={18} />
                </span>
              </Link>
            </Reveal>

            <Reveal className="invite__ticket-wrap" delay={140}>
              <div className="ticket">
                <div className="ticket__top mono">
                  <span>INVITATION TICKET</span>
                  <span>NO. 01 — 03</span>
                </div>
                <div className="ticket__main">
                  <span className="ticket__plus latin">+6</span>
                  <div>
                    <strong className="serif">每成功邀请一位朋友</strong>
                    <p>
                      好友使用你的邀请码完成注册后，{inviteReward} 积分自动记入你的账户。邀请码一次性使用，每个最多 {inviteQuota} 枚。
                    </p>
                  </div>
                </div>
                <div className="ticket__perf" aria-hidden="true">
                  <i />
                  <span />
                  <i />
                </div>
                <div className="ticket__grid">
                  <div>
                    <span>注册赠送</span>
                    <b className="mono">
                      {signupCredits}<small>积分</small>
                    </b>
                  </div>
                  <div>
                    <span>每人可生成</span>
                    <b className="mono">
                      {inviteQuota}<small>个邀请码</small>
                    </b>
                  </div>
                  <div>
                    <span>每个邀请码</span>
                    <b className="mono">
                      1<small>次使用</small>
                    </b>
                  </div>
                </div>
                <div className="ticket__stub">
                  <img src="/brand/logo.png" alt="" width={44} height={44} />
                  <div>
                    <span className="mono">ANIMAPET STUDIO</span>
                    <span>
                      算一笔账：新用户 {signupCredits} 积分先做 1 张首帧；邀请 {inviteQuota} 位好友共得 {inviteTotal}
                      积分，按默认定价可继续生成动作视频。
                    </span>
                  </div>
                </div>
              </div>
              <span className="invite__ticket-shadow mono">
                ONE CODE · ONE FRIEND · +6 CREDITS
              </span>
            </Reveal>
          </div>
        </section>
      </main>

      <footer className="footer">
        <div className="container footer__main">
          <div className="footer__brand">
            <img src="/brand/logo.png" alt="" width={56} height={56} />
            <div>
              <strong className="serif">小宠 Animapet</strong>
              <span>把毛孩子，带到工位上。</span>
            </div>
          </div>
          <nav className="footer__nav" aria-label="页脚导航">
            {navItems.map((item) => (
              <a key={item.href} href={item.href}>
                {item.label}
              </a>
            ))}
            <Link to="/studio">创作台</Link>
          </nav>
        </div>
        <div className="container footer__bottom">
          <span>© 2026 Animapet · 桌面宠物动作工坊</span>
          <span className="mono">站内预览 · .pet 动作包可下载</span>
        </div>
      </footer>
    </div>
  );
}

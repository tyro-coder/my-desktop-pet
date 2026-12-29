# 小宠 Animapet · 品牌与设计规格（web 平台）

> 设计方向：**暖阳摄影棚 · 编辑感**（Warm Studio Editorial）
> 本文件记录官网 / 创作台 / 隐藏后台共用的真实品牌资产与设计令牌。

## 1. 真实品牌资产

| 资产 | 来源 | 站内路径 | 用途 |
|---|---|---|---|
| 品牌 Logo（1024 透明 PNG，蜜桃→珊瑚渐变圆 + 黑色猫咪剪影） | `assets/logo/mypet-logo.png` | `web/client/public/brand/logo.png` | 顶栏、页脚、舞台印章、管理员登录页 |
| 小尺寸 Logo | `desktop/public/about-logo.png` | `web/client/public/brand/logo-256.png` | favicon |
| 猫咪参考照片（真实用户源照片，裁切 900²） | `tools/web/.sessions/9e82b1c3e0ae4e7c/source.jpg` | `web/client/public/demo/cat-source.jpg` | 官网首屏拍立得、制作流程、示例宠物 |
| 狗狗参考照片（真实用户源照片，EXIF 转正并裁切 900²） | `sources/dog.jpg` | `web/client/public/demo/dog-source.jpg` | 示例宠物、创作台「使用示例照片」 |
| 透明动作片段（VP9 alpha WebM，720²，循环） | `assets/{species}_{action}.mov`（HEVC alpha）转换 | `web/client/public/demo/{cat,dog}-{nest,roll,meal}.webm` | 首屏、动作陈列、流程、示例生成结果 |
| 透明首帧 PNG（720²，RGBA） | 上述透明片段抽帧 | `web/client/public/demo/{cat,dog}-{nest,roll,meal}.png` | 视频 poster、首帧示例、加载占位 |

真实动作与默认绑定（与仓库 `prompts/animations.json`、`packs/dist/*.pet` 对齐）：

| 动作 | 动作 ID | 默认 trigger | 猫素材 | 狗素材 |
|---|---|---|---|---|
| 玩球 | `idle_day_nest` | `idle` | `cat-nest.*` | `dog-nest.*` |
| 露肚皮 | `click_roll_belly` | `singleClick` | `cat-roll.*` | `dog-roll.*` |
| 吃东西 | `meal_time` | `lunch` | `cat-meal.*` | `dog-meal.*` |

`.pet` 示例包（真实 schema 3，视频为绿幕 H.264）：`packs/dist/cat_*.pet`、`assets/raw/{cat,dog}_*.cut.mp4`。
真实桌面端能力事实来源：`CHANGELOG.md` 0.1.1 / 0.1.2（触发绑定、常驻动作池、`.pet` schema 3、macOS / Windows、本机 ffmpeg sidecar）。

## 2. 设计令牌（`web/client/src/styles/tokens.css`）

```yaml
paper:      "#F5EFE4"   # 奶油纸底
paper-deep: "#ECE3D4"
surface:    "#FCF9F3"
ink:        "#171410"   # 墨黑（主文字 / 深色展台）
ink-soft:   "#62584B"
brand-hi:   "#FAC996"   # 取自 Logo 左上暖杏
brand:      "#F5A18F"   # Logo 中部蜜桃
brand-lo:   "#F498A8"   # Logo 右下珊瑚粉
brand-deep: "#D8715E"
pine:       "#2F6B55"   # 成功 / 透明通道
danger:     "#B5472F"
```

字体（Google Fonts + 本机回退）：

- 中文展示：`Noto Serif SC` → `Songti SC` / `STSong` / `SimSun`，大标题 600–700
- 拉丁展示：`Instrument Serif`（字标、英文点缀、数字）
- 正文与界面：`Noto Sans SC` → `PingFang SC` / `Hiragino Sans GB` / `Microsoft YaHei`
- 等宽标注：`DM Mono`（步骤编号、trigger、积分、文件参数）

版式与形状：

- H1 `clamp(56px, 7.4vw, 112px)` / 1.06；区块标题 `clamp(36px, 4.6vw, 64px)`；正文 16–18px / 1.75
- 间距 8px 基准；区块纵向间距 `clamp(88px, 11vw, 156px)`；内容最大宽 1240px
- 圆角：标签 4px · 输入 12px · 媒体 20–24px · 卡片 28px · 按钮全圆角
- 阴影：暖色低对比扩散阴影（`--shadow-paper` / `--shadow-float` / `--shadow-lift`），不使用冷色厚重投影
- 肌理：3–6% 纸纹噪点、棋盘格透明底（`.checker`）、Logo 同款蜜桃/珊瑚径向光晕、胶片编号与裁切角标
- 动效：`cubic-bezier(0.22, 1, 0.36, 1)`；入场 820ms 交错上浮；按钮与卡片 hover 上浮；完整支持 `prefers-reduced-motion`

## 3. 页面职责

- `/` 官网：品牌叙事 → 真实动作陈列 → 制作流程 → 桌面端绑定 → 邀请与积分 → 页脚。**不出现任何后台入口或暗示。**
- `/login` `/register`：编辑感分栏 + 自研滑块拼图验证。
- `/studio`：用户创作台（宠物架 / 棋盘格主舞台 / 动作与积分面板），仅站内预览视频，只下载 `.pet`。
- `/ops-7k3m`：隐藏管理后台（Ant Design 5 + 暖色主题），不出现在任何公开导航或文案里。

实现约定：生成流程为**仅演示模式**——使用上述真实样例素材模拟异步生成、扣费流水与 `.pet` 打包；界面明确标注「演示模式」，不调用外部付费模型。

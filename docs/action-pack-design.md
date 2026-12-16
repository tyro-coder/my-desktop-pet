# Animapet 动作包（Action Pack）详细设计

> 状态：**已实现（schema 1 逐帧载体 + schema 2 视频载体）**
>
> **实现更新**：桌面端现已支持 schema 2 视频动作包，设计见 [client-side-transcode-design.md](./client-side-transcode-design.md)：`pack.json` 用 `files.video` 指向绿幕 mp4，并附 `video.color` 抠像参数与 `render` 转码配置；桌面端导入时用内置 ffmpeg 转码为逐帧 WebP 后再播放。下文 §3–§9 为早期 schema 1 设计/生成脚本说明。
> 目标：让「动作的增删」不再依赖改代码 / 重新编译，改为从菜单栏**导入动作包文件**即可。

---

## 1. 目标与范围

**要做的**

1. 定义「动作包」文件格式（zip：视频 + 配置）。
2. 菜单栏新增「导入动作包…」→ 系统文件选择器 → 选中包 → 校验 → 安装 → 立刻出现在「切换动作」里。
3. 菜单栏新增「移除动作包」→ 卸载后菜单与播放列表即时更新。
4. 提供生成端脚本：从 `prompts/animations.json` 一键跑 AI 生成 → 抠像 → 编码 → 打包 zip。

**不做（明确排除）**

- 不做在线动作市场 / 云端下载。
- 不做动作的热更新（运行中改包内容需重新导入）。
- 播放链路统一为 `player.ts` 的 `<img>` + Blob URL（动画 WebP 由 `<img>` 原生播放并自动循环）。

---

## 2. 现状：被硬编码的地方

当前「有哪些动作」散落在 3 处，必须同时改才生效：

| 位置 | 内容 |
|---|---|
| [lib.rs](../../desktop/src-tauri/src/lib.rs) `const ACTIONS` | 菜单项（label + key） |
| [main.ts](../../desktop/src/main.ts) `CLIPS` / `ACTION_CLIPS` / `LOOP_ACTIONS` | 资源路径 + 循环语义 + 点击候选 |
| `desktop/public/assets/*.webp` | 动画本体（编译期嵌入二进制） |

另外「动作语义」也是硬编码的：`greet`（启动播一次）、`roll/fetch`（点击随机二选一）、`idle_day_nest`（默认循环）、`meal`（12:00 / 18:00 定时），见 [main.ts](../../desktop/src/main.ts) 的 `runAction` / `boot` / `setInterval`。

> 结论：可配置化 = **把这三处 + 语义，统一收敛到一份 manifest**。

---

## 3. 动作包格式

### 3.1 目录结构

```text
cat_idle.pack.zip
├── pack.json                    # 必需，包的清单
├── preview.png                  # 可选，菜单里做缩略图（本次界面不强依赖）
└── assets/
    ├── cat_greet_walk_in.webp
    ├── cat_click_roll_belly.webp
    ├── cat_click_fetch_ball.webp
    ├── cat_idle_day_nest.webp
    └── cat_meal_time.webp
```

约束：

- 动画一律 **720×720、30fps**，载体统一为**动画 WebP（`img2webp -loop 0 -q 30`）**。
- 单文件、带 alpha、跨平台（WKWebView / WebView2 / WebKitGTK）均由 `<img>` 原生播放并自动无限循环。
- `mov`（hevc `hvc1` + alpha）只是抠像后的**中间产物**，经 [mkwebp.sh](../../scripts/mkwebp.sh) 转成 webp 后不再打进包里。
- `assets/` 下不得有子目录；单文件建议 < 16 MB。
- zip 内路径一律正斜杠，禁止绝对路径与 `..`（防 zip-slip）。

### 3.2 `pack.json` 结构

```json
{
  "schema": 1,
  "id": "cat_idle",
  "name": "奶油猫 · 日常",
  "species": "cat",
  "author": "you",
  "version": "1.0.0",
  "actions": [
    {
      "id": "greet_walk_in",
      "name": "打招呼",
      "files": { "webp": "assets/cat_greet_walk_in.webp" },
      "trigger": "boot",
      "loop": false
    },
    {
      "id": "click_roll_belly",
      "name": "翻滚露肚皮",
      "files": { "webp": "assets/cat_click_roll_belly.webp" },
      "trigger": "click",
      "weight": 1,
      "loop": false
    },
    {
      "id": "click_fetch_ball",
      "name": "追球",
      "files": { "webp": "assets/cat_click_fetch_ball.webp" },
      "trigger": "click",
      "weight": 1,
      "loop": false
    },
    {
      "id": "idle_day_nest",
      "name": "玩球",
      "files": { "webp": "assets/cat_idle_day_nest.webp" },
      "trigger": "idle",
      "loop": true
    },
    {
      "id": "meal_time",
      "name": "吃饭时间",
      "files": { "webp": "assets/cat_meal_time.webp" },
      "trigger": "timed",
      "at": ["12:00", "18:00"],
      "loop": false
    }
  ]
}
```

**字段说明**

| 字段 | 必需 | 说明 |
|---|---|---|
| `schema` | 是 | 格式版本，当前 `1`；不等于 1 直接拒绝 |
| `id` | 是 | 包唯一 id，`^[a-z0-9_]{1,32}$`，安装目录名即它 |
| `name` | 是 | 显示名 |
| `species` | 否 | `cat` / `dog`，用于分组显示 |
| `version` | 否 | 语义化版本，用于「同 id 再导入」时的覆盖判断 |
| `actions[].id` | 是 | 包内唯一 |
| `actions[].name` | 是 | 菜单显示名 |
| `actions[].files` | 是 | **载体表**：唯一键 `webp`，值为相对包根的路径，必须落在 `assets/` 下且以 `.webp` 结尾，该文件必须存在于包内 |
| `actions[].trigger` | 是 | `boot` / `click` / `idle` / `timed` / `manual` |
| `actions[].loop` | 是 | 循环播放与否 |
| `actions[].weight` | 否 | 仅 `click` 用，默认 1（按权重随机；全部为 0 则等概率） |
| `actions[].at` | 条件必需 | 仅 `timed` 用，`"HH:MM"` 数组 |

**`trigger` 语义映射（对齐现有行为）**

| trigger | 现有对应 | 说明 |
|---|---|---|
| `boot` | `greet` | 应用启动播一次，之后回 idle |
| `click` | `roll` / `fetch` | 左键单击，按 weight 随机挑一个 |
| `idle` | `idle_day_nest` | 默认常驻循环（同一包内多个则取第一个） |
| `timed` | `meal` | 到点播一次 |
| `manual` | — | 只在「切换动作」菜单里手动选，不自动触发 |

> 与现有 [animations.json](../../prompts/animations.json) 的关系：后者是「**生成配方**」（含 prompt / 参考图 / 负面词），体积大、面向 AI；`pack.json` 是「**运行清单**」，只含程序需要的字段。生成脚本负责把前者的 `species.<x>.animations[]` 映射成后者。

---

## 4. 安装与加载流程

### 4.1 存储位置

沿用 Tauri 的 app data 目录（macOS：`~/Library/Application Support/com.animapet.desktop/`）：

```text
com.animapet.desktop/
├── packs/
│   ├── cat_idle/            # 解压后的包内容
│   │   ├── pack.json
│   │   └── assets/*.webp
│   └── dog_daily/
└── packs.json               # 已安装包索引（id, version, installedAt, enabled）
```

### 4.2 「导入动作包」时序

```text
用户点菜单「导入动作包…」
        │
        ▼
Rust: 打开系统选择器（tauri-plugin-dialog：支持选 .zip 文件 或 未压缩的包文件夹）
        │ 用户选中 cat_idle.pack.zip（或包目录）
        ▼
Rust: 校验
  ├─ 读 pack.json、schema==1
  ├─ 字段合法（id 正则、actions 非空、files.webp 在 assets/ 且以 .webp 结尾、无 zip-slip）
  └─ 解压/枚举到临时目录后确认 files.webp 指向的文件存在
        │ 失败 → 弹错误提示，终止
        ▼
Rust: 同 id 已存在？→ 弹窗确认（显示新旧 version），用户取消则终止
        │
        ▼
Rust: 落盘到 packs/<id>/（覆盖）
        │
        ▼
Rust: 更新 packs.json；用「内置默认包 + 所有已装包」重建托盘菜单
        │
        ▼
Rust: app.emit("animapet://registry-changed")
        │
        ▼
前端: 重新拉取 registry，刷新 CLIPS / 点击候选 / 定时器
```

### 4.3 菜单结构（改造后）

```text
Animapet
├── 大小 ▸ 小 / 中 / 大
├── 切换动作 ▸ (动态生成)
│     ├── 默认
│     ├── [猫·日常] 打招呼
│     ├── [猫·日常] 翻滚露肚皮
│     ├── ...
│     └── [狗·日常] 追球
├── 动作包 ▸
│     ├── 导入动作包…            → pack:import
│     ├── ──────────
│     ├── 移除「奶油猫 · 日常」   → pack:remove:cat_idle
│     └── 移除「柯基 · 日常」     → pack:remove:dog_daily
├── ──────────
├── 鼠标穿透
├── ──────────
└── 退出 Animapet
```

- 菜单 id 规则：`action:<packId>.<actionId>`、`pack:import`、`pack:remove:<packId>`。
- 内置默认包 `packId = "builtin"`，**不可移除**（保证程序永远至少有 idle 动作）。
- 菜单元数据保存在 `PetMenu` 结构里；`import` / `remove` 后重建 `Menu` 并 `tray.set_menu(&menu)` 替换（`TrayIcon::set_menu` 支持运行时替换）。

---

## 5. 前端改造

`CLIPS` 由常量改为运行时的 **registry**：

```ts
type ClipEntry = {
  key: string;           // "<packId>.<actionId>"
  name: string;
  trigger: "boot" | "click" | "idle" | "timed" | "manual";
  loop: boolean;
  weight: number;
  at?: string[];
  source: { kind: "builtin"; url: string }                 // 内置：静态路径
        | { kind: "pack"; packId: string; file: string };  // 外部：包内的单个 webp 文件
};
```

- 启动：`invoke("get_registry")` 拉取；同时 `listen("animapet://registry-changed")` 做增量刷新。
- `ACTION_CLIPS` / `LOOP_ACTIONS` / `triggerClickAction` / `boot` / `meal` 定时器全部改为从 registry 派生。
- `idleClip()` 返回 `trigger==="idle"` 的第一项。

---

## 6. 动画资源怎么喂给 `<img>`

播放方式不改动，只换 URL 来源。

现状态：`player.ts` 用 `fetch(url)` → `Blob` → `URL.createObjectURL` → `<img>`。之所以走 Blob，是因为 `tauri://localhost` **不支持 HTTP Range**，直连不可靠；且动画 WebP 单文件即可承载整段动画，`<img>` 原生播放并按文件内声明的 `-loop 0` 无限循环。

改造：registry 里每项带 `source`，前端按 kind 解析 URL：

| source.kind | 取字节方式 |
|---|---|
| `builtin` | 继续 `fetch("/assets/xxx.webp")`（编译期嵌入，现状不变） |
| `pack` | `invoke("read_action_asset", { packId, file })` → 返回**原始字节**（`tauri::ipc::Response`，非 base64）→ `new Blob([buf], { type: "image/webp" })` → objectURL |

`file` 即 `files.webp` 指向的包内路径；前端不做格式判断（载体只有 webp）。

`clipSrc(url)` 抽象成 `clipSrc(entry)`，其余逻辑（缓存、prefetch、双图层淡入）完全不变。

> 备选方案（不采用）：注册自定义协议 `animapet://pack/...` 并实现 206 Range。更优雅，但要自己写 Range 解析与分片，收益在当前体量下不明显。

**为什么要新增这条命令**：外部包在 app data 目录，不在 `frontendDist` 内，webview 拿不到；走 IPC 读字节最简单、无权限面（不暴露通用 fs）。

---

## 7. 移除动作包

- 菜单「动作包 ▸ 移除「xxx」」→ 删除 `packs/<id>/`、从 `packs.json` 移除、重建菜单、发 `registry-changed`。
- 前端收到事件后：若当前正在播的动作属于被移除的包 → 立即 `goIdle()`。
- 内置包不可移除（菜单项不显示或置灰）。
- 只支持「整包移除」；单条动作的增删通过重新导入新版本包完成（避免包内清单与磁盘不一致）。

---

## 8. 校验与安全

导入时逐项校验，任一失败即整体拒绝、不留半成品：

1. zip 条目数上限（如 ≤ 200）、解压后总大小上限（如 ≤ 200 MB）、单文件上限（≤ 16 MB）。
2. 拒绝绝对路径 / `..` / 符号链接条目（zip-slip）。
3. `pack.json` 必须存在且 `schema == 1`。
4. `id` 正则；`actions` 非空且 `id` 包内唯一；`files.webp` 以 `assets/` 开头、以 `.webp` 结尾且对应文件存在于包内。
5. `trigger === "timed"` 必须有合法 `at`。
6. **可选**：安装时校验动画 WebP 头部（`RIFF/WEBP` 魔数）——默认**关闭**，由生成脚本在打包前保证（见 §9）。

> 说明：内置包与外部包在安全等级上不同——内置包编译期可信；外部包按不可信输入处理。

---

## 9. 生成端：`scripts/build_pack.sh`

把现在散落在 `/tmp/animapet_regen/{v3,v4,v5,v6}` 的脚本固化成一条流水线。

```text
用法：
  scripts/build_pack.sh --spec prompts/animations.json --species cat \
                        --id cat_idle --out dist_packs/cat_idle.pack.zip \
                        [--only greet_walk_in,meal_time] \
                        [--draft]          # 480P/4s 试拍，验证动作
                        [--skip-image]     # 复用已有参考图，不重新图生图
                        [--keyout-wm night_sleep]   # 指定哪些动作需要水印遮罩
```

**单条动作的步骤**

```text
1. 参考图     bl image edit --image <sourcePhoto> --prompt <referencePrompt>   （可 --skip-image 跳过）
2. 视频       python3 scripts/gen_video.py <action_id>      （省略则生成全部动作）
                # 不走 bl video generate：bl CLI 没有暴露 DashScope 的 parameters.audio 开关，
                # 而 wan2.6-i2v-flash 的 audio 默认为 true（有声档 0.15 元/秒 → 有声 0.3 元/秒）。
                # 本项目交付的是无声循环动画，故直连图生视频 REST 并显式传 audio=false：
                #   POST {base}/services/aigc/video-generation/video-synthesis   (X-DashScope-Async: enable)
                #   parameters: resolution=720P  duration=8  prompt_extend=true  audio=false  watermark=false
                #   → 轮询 {base}/tasks/{task_id} → 下载
                # 产物：assets/raw/<species>_<id>.mp4（960x960、无音轨、绿幕）
3. 无缝裁切   python3 scripts/loopcut.py assets/raw/<base>.mp4 --apply assets/raw/<base>.cut.mp4
                # 不用 kf2v/--last-frame 强制首尾同帧（会在末尾 1-2 帧「闪一下」），
                # 改为生成自然等速片段后挑一个接缝被自身运动掩盖的窗口
4. 抠像+编码  WM=<0|1> scripts/keyout.sh <base>.cut.mp4 <base>     # 绿幕抠像 + -tag:v hvc1（alpha HEVC）→ 中间产物 <base>.mov
5. 转 WebP   scripts/mkwebp.sh <base>.mov <base>.webp              # ffmpeg 抽帧 + img2webp -loop 0 -q 30，动作包唯一最终载体
6. 自检       diag.py（帧差）/ seam.py（接缝）/ 水印像素检测
7. 归位       assets/<id>.webp
```

> **成本**：无声档 0.15 元/秒，8s 单动作约 1.2 元；有声档翻倍（0.3 元/秒）。整包 3 个动作约 3.6 元。

**最后**：按 §3.2 生成 `pack.json`（从 animations.json 的 `name/trigger/loop` 映射）→ `zip -r` 打包。

**`--draft` 的价值**（对应用量优化）：先用 480P/4s 把动作和循环确认了，再出 720P/8s 终版，单次试错成本降 3–5 倍。脚本应打印本次调用了哪些 AI 接口，便于记账。

---

## 10. 平台风险（必须记录）

| 平台 | 动画 WebP（alpha） | 结论 |
|---|---|---|
| macOS（WKWebView） | 支持，`<img>` 原生播放并自动循环，已验证 | ✅ 现方案可用 |
| Windows（WebView2 / Chromium） | 支持，`<img>` 原生播放 | ✅ 与 macOS 共用同一份 webp 载体 |
| Linux（WebKitGTK） | 支持，`<img>` 原生播放 | ✅ 同上 |

> **已定（见 §13）：载体统一为动画 WebP q30**，`pack.json` 只认 `files.webp`。此前担心的「HEVC-alpha 只有 macOS 支持」问题由 WebP 一并解决，不再需要多载体结构。

---

## 11. 与现有代码的改动清单（实现时用）

| 文件 | 改动 |
|---|---|
| `desktop/src-tauri/Cargo.toml` | + `tauri-plugin-dialog`、`zip`、`serde`(derive) |
| `desktop/src-tauri/capabilities/default.json` | + `dialog:allow-open` |
| `desktop/src-tauri/src/lib.rs` | `ACTIONS` 常量 → 运行时 registry；新增 `pack:import` / `pack:remove:*` 处理；菜单重建；新增命令 `get_registry` / `read_action_asset`；新增 `packs.rs` 模块（解析/校验/安装/卸载/索引） |
| `desktop/src/main.ts` | `CLIPS` 等常量 → registry 驱动；`listen("animapet://registry-changed")` |
| `desktop/src/player.ts` | `clipSrc(url)` → `clipSrc(entry)`，支持 builtin/pack 两种来源 |
| `desktop/index.html` | 右键菜单可选加「导入动作包」入口 |
| `scripts/build_pack.sh` | 新增 |
| `animapet/packs/` | 新增（打包输出目录，示例包） |

---

## 12. 分阶段建议

| 阶段 | 内容 | 产出 |
|---|---|---|
| P0 | 打样：手工按 §3 造一个 `cat_idle.pack.zip`（复用现有 5 条素材） | 验证格式可行 |
| P1 | 生成端脚本 `build_pack.sh`（含 `--draft`） | 一键出包，且能省钱 |
| P2 | 程序端：registry + 动态菜单 + `pack:import` / `pack:remove` | 菜单栏可增删动作 |
| P3 | 跨平台：动画 WebP 单载体（三平台 `<img>` 播放） | 上 Windows 的前提 |

---

## 13. 已定决策（2026-11-26）

| # | 问题 | 决定 |
|---|---|---|
| 1 | 起步阶段 | **P0**：先手工打样一个 `cat_idle.pack.zip` 验证格式，再写生成脚本 |
| 2 | 载体与跨平台 | **载体统一为动画 WebP q30**（`files.webp` 单键），三平台 `<img>` 原生播放并自动循环；不再分发 mov/webm |
| 3 | 导入交互 | **zip 与文件夹都收**（文件夹便于调试、zip 便于分发；校验逻辑共用） |
| 4 | 同 id 重复导入 | **弹窗确认后覆盖**（弹窗显示新旧 version） |
| 5 | 内置默认包 | **继续编译期内嵌**；只有外部包走 app data 目录 |

### 仍待确认

- 打样包的 `packId` / `name` 取值（暂用 `cat_idle` / 「奶油猫 · 日常」）。

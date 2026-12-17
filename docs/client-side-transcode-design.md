# 客户端转码方案：服务端只交付视频，ffmpeg 集成进桌面端

> 状态：**已实现（第一版）**
> 关联文档：[web-platform-design.md](./web-platform-design.md)、[action-pack-design.md](./action-pack-design.md)
> 目标：Web 生成端不再做 WebP 逐帧转码，改为导出**视频动作包**；桌面端（macOS / Windows）内置 ffmpeg，在用户设备上完成抠像 / 抽帧 / 逐帧 WebP 编码并落入本地缓存，供现有 WebGL 渲染器直接播放。

---

> 实现说明（已升级到 schema 3 / `.pet`）：一个 `.pet` 只包含一个动作（`action.json` + `video.mp4`）；`action.json` 含动作元信息、默认 `trigger`、抠像参数与转码配置。导入时把转码结果写入动作包本地 `frames/` 并回写 `action.json`（原子 rename 安装）。仅允许导入 `.pet`；多个 `.pet` 进入串行导入队列，不提供取消；默认 trigger 仅在对应绑定槽位为空时自动绑定。元数据用 `mp4` crate 解析，逐帧 WebP 用 `libwebp-sys` 多线程并行编码，ffmpeg 只负责解码与滤镜；渲染端有 420 MiB 帧缓存 LRU 淘汰。

## 1. 背景与问题

当前链路（见 `tools/web/server.py`）：

```text
AI 参考图 → AI 视频(mp4) → loopcut.py(ffmpeg) → keyout.sh(ffmpeg)
          → mkwebp.sh(ffmpeg + img2webp) → repack_frames.py(Pillow) → 逐帧 WebP 动作包 zip
```

部署到网站后，每一步都在服务器上跑：

| 问题 | 说明 |
|---|---|
| CPU/耗时长 | 每个任务要做 720p 逐帧解码、PNG 落盘、WebP 编码、Pillow 二次解码再编码，是 Worker 里最重的纯计算步骤 |
| 存储/IO 放大 | `mkwebp.sh` 会把几百帧 PNG 写到临时目录；动画 WebP 只是中间产物，随后又被 `repack_frames.py` 拆成逐帧图 |
| 服务器依赖重 | 服务器要装 ffmpeg/ffprobe、webp-tools（img2webp/webpmux）+ Pillow，且不同发行版 ffmpeg 行为不一致（脚本里已有多处降级判断） |
| 产物针对渲染器的预处理 | `repack_frames.py` 的 320px / q80 只是桌面端 WebGL 渲染器的消费格式，不是用户内容本身，放在服务端属于「替客户端做适配」 |

而动作包最终要在桌面端播放，桌面端本来就需要处理导入、解压、校验、缓存。把「消费格式转换」下沉到桌面端，可以让服务端只负责 AI 生成与交付通用的视频格式。

---

## 2. 目标与非目标

**要做的**

1. Web 生成端导出**视频动作包**（仍是 zip，`pack.json` + 每条动作一个 mp4），不再依赖 `mkwebp.sh` / `repack_frames.py`。
2. 桌面端（Tauri 2，macOS universal + Windows x64）集成 ffmpeg 作为 **sidecar**，导入视频包时在本机完成抠像/抽帧/逐帧 WebP 编码。
3. 转码结果写入本地缓存，后续启动直接命中；导入过程有进度、可取消、失败不污染已安装包。
4. 保持桌面端现有 WebGL 逐帧渲染链路和旧版（逐帧/整段 WebP）动作包兼容。

**不做**

- 不用 ffmpeg.wasm / WebCodecs 在 WebView 里转码（体积、内存、性能与跨平台一致性都差，见 §4）。
- 不改变 AI 生成与参考图确认流程。
- 不要求桌面端联网；离线可用（ffmpeg 随包分发）。
- 第一阶段不改动 `loopcut.py`（循环裁切仍在服务端，见 §3.3）。

---

## 3. 总体方案

### 3.1 链路对比

```text
【现在 · 服务端】
AI 视频 → loopcut → keyout(ffmpeg) → mkwebp(ffmpeg+img2webp) → repack(Pillow) → 逐帧 WebP zip
                                                                                     │
                                                                              桌面端只导入

【方案 · 服务端只出视频】
服务端：AI 视频 → loopcut → 导出绿幕 mp4 + 元数据 → 视频动作包 zip（仅打包，无重计算）
                                                              │
桌面端：导入 zip → 校验 → ffmpeg sidecar 抠像/抽帧（rawvideo 管道）
        → Rust(libwebp) 编码逐帧 WebP → 写入本地帧缓存 → 更新 registry → WebGL 播放
```

### 3.2 方案对比与选型

| 方案 | 服务端产物 | 客户端工作 | 结论 |
|---|---|---|---|
| **A（推荐）绿幕 mp4 + 元数据** | loopcut 后的绿幕 H.264 mp4 + `pack.json`（含抠像参数） | ffmpeg 抠像/despill/缩放 → rawvideo → 编码逐帧 WebP | 下载最小、服务端几乎零转码、跨平台 ffmpeg 行为一致 |
| B 透明视频（VP9-alpha WebM） | keyout 后的透明 WebM | ffmpeg 解码 → 逐帧 WebP | 客户端更轻，但服务端仍要做 keyout+VP9 编码（慢）、文件更大、alpha 编码在不同 ffmpeg 构建上易踩坑 |
| C PNG RGBA MOV | 无损透明 MOV | 解码 → 逐帧 WebP | 文件过大（数百 MB），不适合下载 |
| D ffmpeg.wasm / WebCodecs | 任意 | WebView 内转码 | 否决：wasm 体积/单线程慢/内存上限；WebView 各异；alpha WebP 编码质量与版本不可控 |
| E 下载时现装 ffmpeg | — | 首次使用联网下载 | 作为后续可选项（控制安装包体积），MVP 先随包内置以保证离线与可靠性 |

**选 A**：绿幕 mp4 是 AI 模型的原生产物，服务端只需 loopcut + 重新封装（几乎不耗 CPU），下载体积小（单动作约 1–3 MB）；抠像参数在服务端根据素材试算后写进 `pack.json`，客户端用**固定版本、固定滤镜链**的 ffmpeg 执行，结果在 mac/win 上可复现。服务端不再需要 `img2webp`、`webpmux`、Pillow 和 `repack_frames.py`。

### 3.3 服务端职责边界

保留在服务端：

- `gen_refimg.py` / `gen_video.py`（AI 调用）
- `loopcut.py`（需要逐帧分析挑无缝窗口，仍用到 ffmpeg，但只做分析/裁切，不做透明与 WebP 编码）
- keyout 的**参数探测**：复用 `keyout.sh` 中的自动取色、均匀/渐变判定逻辑，只输出 `keyColor / similarity / blend / watermarkMask` 到元数据，不输出视频

下沉到桌面端：

- `chromakey + despill + scale + format=rgba` 滤镜链（即 `keyout.sh` 的 V 部分）
- 抽帧与逐帧 WebP 编码（替代 `mkwebp.sh` 的 PNG 落盘 + `repack_frames.py` 的二次编解码）
- 棋盘格预览视频（可选，桌面端如需要再生成；不再随包分发）

> 若后续要求服务端完全不装 ffmpeg：可把 `loopcut.py` 的帧差分析用 OpenCV/PyAV（自带解码库）重写，或让服务端只交付原始 8s 绿幕视频与裁切帧区间，由桌面端裁剪。第一阶段不建议，避免把已验证的循环质量算法搬来搬去。

---

## 4. 桌面端 ffmpeg 集成方式

### 4.1 形态：Tauri sidecar（推荐）

- 随安装包分发静态编译的 `ffmpeg` + `ffprobe` 可执行文件，放在 `desktop/src-tauri/binaries/`，在 `tauri.conf.json` 的 `bundle.externalBin` 中声明。
- 目标平台：
  - `ffmpeg-universal-apple-darwin`（`lipo` 合并 arm64 + x86_64；或分别打包后在构建时合并）
  - `ffmpeg-x86_64-pc-windows-msvc.exe`（Windows 需额外考虑 arm64，后续再加 `aarch64-pc-windows-msvc`）
  - `ffprobe` 同理。
- Rust 侧用 `tauri-plugin-shell` 的 sidecar API（或解析 resource 目录后 `std::process::Command`）启动；**始终参数数组直传，不拼 shell 字符串**。
- Windows 启动加 `CREATE_NO_WINDOW`，避免黑色控制台闪窗。
- 编码 WebP 不需要额外二进制：用 Rust `webp` crate（绑定 libwebp）在进程内编码，避免再分发 `cwebp/img2webp`。

**为什么不用 Rust ffmpeg-next 绑定**：需要动态库随包分发与各平台编译工具链；sidecar 进程隔离更好——崩溃/取消只影响子进程，不拖垮桌宠主进程。

### 4.2 版本与许可

- 固定 ffmpeg 版本与构建脚本（CI 中下载校验 sha256 或自建静态构建），并在仓库记录来源与许可证。
- 选择 **LGPL** 构建：不启用 `--enable-gpl`，不链接 x264/x265；解码只用内置 H.264 解码器，滤镜只用内置 `chromakey/despill/scale/format`。若未来需要「桌面端导出 mp4/webm 视频」，再评估编码器与 GPL 义务。
- 随应用附带 ffmpeg 的 LICENSE 与源码获取说明（`bundle.resources` 或 about 页）。
- 体积代价：静态 ffmpeg/ffprobe 未压缩约 80–120 MB，安装包（dmg/msi 压缩后）预计增加约 30–50 MB；mac universal 会更大。若后续认为安装包过大，可切换为「首次转码时按校验和下载 sidecar」的懒加载模式，接口保持不变。

### 4.3 签名与分发

- macOS：sidecar 属于可执行嵌套文件，需与主程序一起签名 + hardened runtime + 公证（CI 现有 universal dmg 流程补上即可）。
- Windows：MSI 打包会带入外部二进制；注意部分杀软对单独分发 ffmpeg 的误报，签名应用可降低风险。
- 升级应用时 ffmpeg 版本随应用一起变；缓存键包含「转码器版本」，版本变化自动重新转码（见 §7）。

---

## 5. 动作包格式（schema 2：视频载体）

在现有 `pack.json` 上扩展，旧版（`files.webp` / `files.frames`）继续可导入。

```json
{
  "schema": 2,
  "id": "cat_pet",
  "name": "我的猫 · 日常",
  "species": "cat",
  "version": "1.0.0",
  "render": { "frameSize": 320, "quality": 80 },
  "actions": [
    {
      "id": "idle_day_nest",
      "name": "玩球",
      "files": { "video": "assets/videos/idle_day_nest.mp4" },
      "trigger": "idle",
      "loop": true,
      "video": {
        "width": 720,
        "height": 720,
        "fps": 30,
        "durationMs": 7700,
        "color": {
          "keyColor": "0x3CB44B",
          "similarity": 0.08,
          "blend": 0.20,
          "despill": "green",
          "watermarkMask": false
        }
      }
    }
  ]
}
```

- `files.video`：相对包根路径，必须位于 `assets/` 下、`.mp4` 结尾、存在；服务端保证是 H.264、无音轨、方形。
- `video.color`：抠像参数，来自服务端对素材的自动探测，客户端原样传给 ffmpeg 滤镜；若缺失则客户端按默认自动取色逻辑兜底。
- `render`：客户端转码目标（默认 480 / q80，覆盖 Retina / 200% 缩放下最大 240 显示档）；桌面端可按缓存键记录实际使用的参数。
- 旧逻辑兼容：`schema == 1` 走现有安装路径；`schema == 2` 走「导入 → 转码 → 安装」路径。校验时对 mp4 做大小/时长/帧数上限检查（例如 ≤ 200 MB、≤ 2000 帧、尺寸必须 720×720 或平方），拒绝绝对路径/`..`/符号链接。

> 另一条可选路径：导入后把视频包「就地展开」为现有 schema 1 逐帧包结构写入 `packs/<id>/`。更推荐**原包保留 + 独立帧缓存**，这样缓存可清理重建、不破坏签名校验过的原始包，且同一视频可被不同 `frameSize/quality` 复用。

---

## 6. 客户端转码流程

### 6.1 处理管道

对每个动作：

1. `ffprobe` 读取视频信息（帧率、总帧数、时长、像素格式、是否带音轨），与 `pack.json` 声明交叉校验，不一致以 ffprobe 为准并记录。
2. 启动 ffmpeg，一条滤镜链完成所有像素处理，**直接输出 rawvideo RGBA 到 stdout**，不落盘任何中间 PNG：

```text
ffmpeg -v error -i <video> -an \
  -vf "chromakey=<keyColor>:<similarity>:<blend>,despill=type=green,scale=<frameSize>:<frameSize>:flags=lanczos,format=rgba" \
  -f rawvideo -pix_fmt rgba pipe:1
```

（若 `watermarkMask=true`，在 `chromakey` 前按现有 720 坐标比例加 `drawbox` 遮罩；滤镜顺序与 `keyout.sh` 保持一致，先 keying/despill 再缩放。）

3. Rust 异步读取固定长度帧缓冲（`frameSize * frameSize * 4` 字节），按顺序用 libwebp（lossy, quality=render.quality, method=4, 保留 alpha）编码为静止 WebP，写入缓存目录 `0000.webp …`；用 Rayon 小并发池并行编码，限制线程数避免抢占桌宠渲染。
4. 每帧时长：按 `fps` 的有理数计算（与 `mkwebp.sh` 一致：`round(1000 * den / num)`），生成 `durationsMs`，写入缓存 manifest。
5. 编码完成校验：帧数 > 0、首帧主体不透明像素占比在合理范围（防止抠像失败全透明）、文件非空，再标记动作转码完成。

进度：解析 ffmpeg 已处理帧数 / ffprobe 总帧数，按动作和总进度通过 Tauri 事件 `animapet://transcode-progress` 推送（`{ packId, actionId, done, total }`），桌宠 UI 显示轻量进度与取消按钮；取消时 kill 子进程并清理临时目录。

### 6.2 缓存与安装

```text
com.mypet.desktop/
├── packs/
│   └── cat_pet/                 # 原始视频包（pack.json + assets/videos/*.mp4）
└── transcode-cache/
    └── <packId>/<sourceHash>/   # sourceHash = sha256(视频字节 + 转码配置 + 转码器版本)
        ├── manifest.json        # frameSize, quality, durationsMs, sourceHash, transcoderVersion
        └── frames/
            ├── idle_day_nest/0000.webp …
            └── meal_time/0000.webp …
```

- 导入时先解压/校验到临时目录，**原子 rename** 到 `packs/<id>/`；再在临时目录转码，完成后 rename 到缓存目录，最后更新 `packs.json` 与菜单/registry。
- 转码中途失败/取消：不注册该包（或保留旧版本），清理临时目录。
- 启动时若缓存缺失/不匹配（如应用升级导致 `transcoderVersion` 变化），可提示重新转码或自动在后台补齐。
- 缓存按目录整体可删除；清理策略简单 LRU 即可。
- 前端与现有播放逻辑不变：`registry` 的 `source.framesDir` 指向缓存目录内的相对路径，`read_action_asset` 从缓存目录读帧字节。

### 6.3 为什么不直接播放视频

桌面端当前是 WebGL 预解码逐帧纹理渲染（切换零卡顿、支持透明 WebP），直接播放视频需要处理透明视频解码、循环接缝、切换淡入淡出与多动作预加载，等于重写渲染层。客户端转码只替换「素材生产」环节，渲染层零改动，风险最小。

---

## 7. 改造清单（实现时用）

| 文件/模块 | 改动 |
|---|---|
| `desktop/src-tauri/binaries/` | 新增 ffmpeg/ffprobe sidecar（CI 获取/合并/校验） |
| `desktop/src-tauri/tauri.conf.json` | `bundle.externalBin`、资源许可证、macOS/Windows 打包配置 |
| `desktop/src-tauri/Cargo.toml` | `tauri-plugin-shell`、`webp`、`rayon`、`sha2` 等 |
| `desktop/src-tauri/src/transcode.rs`（新） | ffprobe 探测、滤镜参数拼装、ffmpeg 子进程管道、libwebp 编码、进度事件、取消、临时目录与原子落盘 |
| `desktop/src-tauri/src/packs.rs` | 支持 schema 2 校验与列表；指向转码缓存路径；导入流程接入转码 |
| `desktop/src-tauri/src/lib.rs` | 命令/事件注册（进度、取消）、失败提示 |
| `desktop/src/registry.ts` / `main.ts` | 解析新 source 路径；导入进度 UI 与取消；缓存失效提示 |
| `tools/web/server.py` | `job_pack` 改为视频包导出：复用抠像参数探测、移除 mkwebp/repack 调用、输出 mp4 + schema 2 manifest |
| `tools/web/Dockerfile`、`requirements.txt` | 移除 webp-tools / Pillow（保留 ffmpeg 供 loopcut/探测） |
| `docs/action-pack-design.md`、`docs/web-platform-design.md` | 同步载体与链路描述 |
| `.github/workflows/build.yml` | 下载/缓存并校验 ffmpeg sidecar；应用与 sidecar 签名、公证 |

---

## 8. 性能与兼容性预期

| 项 | 预估/说明 |
|---|---|
| 服务端 | 每任务省去 mkwebp + repack（数百帧 PNG 落盘 + 两次 WebP 编解码），Worker CPU 与临时磁盘显著下降；导出仅 loopcut + 拷贝/封装 |
| 下载体积 | 单视频包约 3 个动作 × 1–3 MB ≈ 5–10 MB（现逐帧包约 6 MB，量级相当或更小；清晰度不受 320px 缓存影响，未来可提高 `frameSize`） |
| 客户端转码 | 3 动作 × ~200 帧，并行 libwebp 编码（1–8 线程）+ LRU 帧缓存淘汰；480px 档预计仍可在十几秒到几十秒内完成 |
| 画质 | 滤镜链与顺序对齐 `keyout.sh`；逐帧编码参数对齐 `repack_frames.py`（q80/method4/320px）。libwebp 版本固定后跨平台输出一致；上线前需做一轮与现产物并排对比（轮廓、胡须半透明、颜色） |
| 内存 | 流式逐帧读取，有界队列（线程数×2 帧）缓冲；显存帧缓存上限 420 MiB（480px 约保留 2 个动作） |
| 旧包兼容 | schema 1 现有包照常导入播放；旧版桌面端无法识别 schema 2 → 网站需提供程序最低版本提示（或在 `pack.json` 加 `minAppVersion`） |

---

## 9. 风险与应对

| 风险 | 应对 |
|---|---|
| 安装包增大 30–50 MB | MVP 内置；若不可接受，改懒加载 sidecar（按 sha256 下载到 app data），接口不变 |
| 杀软误报 / 签名失败 | 应用与 sidecar 一并签名；CI 在干净 Windows/macOS 机器做安装与首次转码冒烟测试 |
| 客户端性能差异大 | 低优先级/限线程；显示进度可取消；按动作渐进转码（先转 `idle` 让桌宠先能用，其余后台继续） |
| 滤镜行为随 ffmpeg 升级变化 | 固定 ffmpeg 版本；缓存键纳入版本；升级前用固定样片做回归对比 |
| 恶意视频包 | 文件大小/时长/分辨率/帧数上限、仅接受受支持编码、ffmpeg 参数数组直传、禁用协议/网络输入（只读本地文件）、临时目录隔离 |
| loopcut 质量回退 | 仍由服务端执行，不改算法；后续若移客户端另立设计 |
| 许可合规 | 使用 LGPL 静态构建，随包附 LICENSE 与源码链接；禁用 GPL 组件 |

---

## 10. 分阶段实施建议

| 阶段 | 内容 | 验收 |
|---|---|---|
| **S0 技术验证** | 在桌面端接入 sidecar；用现有 `cat_idle` 绿幕 mp4 跑通「ffmpeg rawvideo → libwebp」生成逐帧并播放 | mac + Windows 均能导入、播放，肉眼与现包无明显差异，记录耗时 |
| **S1 服务端视频包** | 定义 schema 2；`server.py` 输出视频包与抠像元数据；保留旧包导出开关便于回滚 | 下载体积、服务端耗时对比 |
| **S2 桌面端导入转码** | 校验、转码进度/取消、缓存键、原子安装、菜单与 registry 接入 | 大包/异常断连/重复导入/取消/缓存清理场景通过 |
| **S3 发布工程** | CI 获取校验 sidecar、universal mac 与 win 签名公证、许可证页、版本兼容提示 | 干净机器安装即用 |
| **S4 可选优化** | 懒加载 sidecar；桌面端「导出动作视频」复用同一 ffmpeg 模块；缓存重建提示 | 按需 |

---

## 11. 待确认问题

1. 客户端转码触发时机：导入时一次性转完（推荐）还是先转 `idle` 其余后台/按需？
2. 安装包体积是否可接受 +30–50 MB；若不行，是否接受首次转码联网下载 ffmpeg？
3. 服务端是否必须完全移除 ffmpeg（连 `loopcut.py` 也下沉），还是保留 loopcut 分析？
4. 目标缓存规格现默认 480px / q80（可由 `pack.json.render` 覆盖）。

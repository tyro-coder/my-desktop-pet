# 小宠 开发与版本发布文档

本文档说明当前项目的开发方式、目录结构、版本号同步、本地构建调试以及通过 GitHub Actions 发布新版本的完整流程。

---

## 1. 项目结构

```text
.
├── desktop/                      # 桌面端（Tauri 2 + Rust + TypeScript）
│   ├── src/                      # 前端：宠窗口、设置窗口、播放器、状态
│   └── src-tauri/
│       ├── src/
│       │   ├── lib.rs            # 菜单、设置、导入队列、系统事件接入
│       │   ├── packs.rs          # .pet 校验、安装、移除、默认触发绑定
│       │   ├── transcode.rs      # mp4 解析、ffmpeg 滤镜、并行 libwebp 编码
│       │   └── system_events.rs  # 解锁、关机/重启/注销拦截
│       ├── icons/                # 应用图标与 DMG 背景图
│       ├── resources/            # ffmpeg 许可说明
│       └── tauri.conf.json       # Tauri 配置、文件关联、sidecar
│   └── scripts/
│       ├── fetch-ffmpeg.mjs      # 下载 ffmpeg sidecar
│       ├── make-dmg.sh           # 生成定制 macOS DMG
│       ├── release-notes.mjs     # 从 CHANGELOG 提取 Release 说明
│       └── dmg/                  # 内置 create-dmg 脚本与 AppleScript 模板
├── tools/web/                    # 自用动作生成 Web 服务
│   ├── server.py                 # 单动作生成接口与 .pet 导出
│   └── static/                   # 生成页面
├── prompts/animations.json       # 动作提示词配置
├── scripts/                      # 视频生成、循环裁切、参考图处理脚本
├── packs/                        # 本地生成的动作包目录
├── docs/                         # 设计文档
├── CHANGELOG.md                  # 版本更新日志（Release 页面内容来源）
└── .github/workflows/build.yml   # macOS / Windows 构建与发布流程
```

---

## 2. 本地开发

### 2.1 环境要求
- Node.js 22+
- Rust stable
- macOS / Windows 对应构建工具链
- Python 3.11（仅 Web 生成端需要）

安装前端依赖：

```bash
cd desktop
npm ci
```

### 2.2 准备 ffmpeg sidecar

桌面端依赖内置 ffmpeg 转码 `.pet` 动作，开发前先下载：

```bash
cd desktop

# macOS Apple Silicon 本机调试
node scripts/fetch-ffmpeg.mjs --target aarch64-apple-darwin

# macOS Intel 本机调试
node scripts/fetch-ffmpeg.mjs --target x86_64-apple-darwin

# macOS universal 发布（会生成 arm64 / x64 / universal 三份）
node scripts/fetch-ffmpeg.mjs --target universal-apple-darwin

# Windows x64
node scripts/fetch-ffmpeg.mjs --target x86_64-pc-windows-msvc
```

文件输出到 `desktop/src-tauri/binaries/`（已 gitignore）。本地开发也可通过环境变量 `ANIMAPET_FFMPEG` 或 PATH 中的 `ffmpeg` 兜底。

### 2.3 启动桌面端

```bash
cd desktop
npm run tauri dev
```

### 2.4 启动 Web 生成端

```bash
python3 tools/web/server.py --port 8770
# 浏览器打开 http://127.0.0.1:8770/
```

需要配置百炼/DashScope 凭证（环境变量 `BAILIAN_API_KEY` / `BAILIAN_BASE_URL`，或 `~/.bailian/config.json`）。

Web 端单动作流程：
1. 选择宠物类型与动作
2. 上传照片
3. 生成当前动作参考图
4. 生成当前动作视频（图生视频 → 循环裁切 → 绿幕视频 + 预览）
5. 导出 `.pet` 到 `packs/dist/<species>_<actionId>.pet`

---

## 3. 本地构建与调试

### 3.1 macOS 应用与定制 DMG

```bash
cd desktop

# 本机架构构建 .app
npm run tauri build -- --bundles app
./scripts/make-dmg.sh \
  "src-tauri/target/release/bundle/macos/小宠.app" \
  "/tmp/小宠-dev.dmg"

# Universal 发布构建
npm run tauri build -- --target universal-apple-darwin --bundles app
./scripts/make-dmg.sh \
  "src-tauri/target/universal-apple-darwin/release/bundle/macos/小宠.app" \
  "/tmp/小宠-universal.dmg"
```

DMG 定制参数位于 `desktop/scripts/make-dmg.sh`：
- 背景：`src-tauri/icons/dmg-background.tiff`（含 540×408 @72dpi + 1080×816 @144dpi 两帧，适配 Retina）
- 窗口尺寸：`540×408`
- 图标尺寸：`80`，文字尺寸：`12`
- 小宠.app 位置 `(140, 175)`，Applications 位置 `(400, 175)`

> 本地改完 DMG 背景或布局后务必先本地构建并挂载检查 `.background/*.tiff`、`.DS_Store` 图标坐标与窗口尺寸，再推送 CI 打包。

### 3.2 Windows MSI

```powershell
cd desktop
npm ci
node scripts/fetch-ffmpeg.mjs --target x86_64-pc-windows-msvc
npm run tauri build -- --bundles msi
```

产物位于 `desktop/src-tauri/target/release/bundle/msi/`。

### 3.3 常用检查

```bash
cd desktop
npm run build          # tsc + vite build

cd src-tauri
cargo check
cargo test -- --ignored synthetic_green_screen_transcodes
```

---

## 4. 版本发布流程

### 4.1 更新版本日志

在 `CHANGELOG.md` 顶部新增当前版本段落，格式必须包含版本号标题，例如：

```markdown
## 0.1.3 (2026-01-01)

### 新功能
- ...

### 优化
- ...

### 修复
- ...
```

GitHub Actions 发布时会调用 `desktop/scripts/release-notes.mjs <version> release-body.md` 自动截取对应段落，写入 Release 页面正文。如果找不到对应版本段落，发布步骤会失败。

### 4.2 同步版本号

以下文件中的版本号必须保持一致（当前示例为 `0.1.2`）：

- `desktop/package.json`
- `desktop/package-lock.json`（根 `version` 与 `packages[""].version`）
- `desktop/src-tauri/tauri.conf.json`
- `desktop/src-tauri/Cargo.toml`
- `desktop/src-tauri/Cargo.lock`（`name = "desktop"` 对应项）

### 4.3 合并并推送 release-app 分支

分支约定：

- **服务端 Web**：继续使用 `release` 分支部署，推送到 `release` 不会触发桌面 App 构建；
- **桌面 App 发布**：使用 `release-app` 分支（或 `release-app/**` 开发分支）触发构建与发布。

```bash
git checkout main
git pull --ff-only origin main
# 提交功能与 CHANGELOG 更新后推送 main

# 首次从现有 release 分支创建 release-app（远程已有则跳过）
git checkout -b release-app release
git push -u origin release-app

git checkout release-app
git pull --ff-only origin release-app
git merge --ff-only main
# 若 release-app 分支有独立的版本号提交，按需要更新版本号并提交
git push origin release-app
```

推送 `release-app` 分支会自动触发 `.github/workflows/build.yml`：

1. `build-macos`：
   - 使用 `macos-15-intel` Runner
   - 下载 universal ffmpeg sidecar（arm64 + x64 + universal）
   - 构建 universal `.app`
   - 调用 `desktop/scripts/make-dmg.sh` 生成定制 DMG
2. `build-windows`：
   - 下载 Windows ffmpeg sidecar
   - 构建并重命名 MSI
3. `publish`：
   - 读取 `tauri.conf.json` 版本号，tag 为 `build-<version>`
   - 从 `CHANGELOG.md` 提取该版本文档生成 Release 正文
   - 删除同 tag 旧资产后上传新的 `.dmg` 与 `.msi`，更新 Release

也可以通过推送 tag 触发：

```bash
git tag build-0.1.3
git push origin build-0.1.3
```

### 4.4 发布后检查

- GitHub Actions 三个 job 均通过
- Release 页面标题、正文更新日志正确
- 资产包含 `小宠_<version>.dmg` 与 `小宠_<version>.msi`
- macOS 本地下载挂载检查：自定义背景清晰、无文字重叠、图标位置正确、`.pet` 文件点击可关联打开

---

## 5. 开发约定

- 动作包格式变更时同步更新 `docs/action-pack-design.md` 与 `docs/client-side-transcode-design.md`
- 新增 `.pet` 字段后同时更新 Rust `packs.rs` 校验与 Web `server.py` 导出结构
- 系统事件（解锁/关机）修改后分别在 macOS 与 Windows 真机验证
- `CHANGELOG.md` 面向用户描述可见变化，不写内部实现细节

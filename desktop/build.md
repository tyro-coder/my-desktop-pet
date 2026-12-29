# 小宠桌面端构建与发布说明

本文说明如何在 **macOS / Windows / Linux** 上本地构建桌面端安装包，以及如何把产物上传到 GitHub Release 页面。

> 项目路径以仓库根目录为基准。当前桌面端版本见 `desktop/src-tauri/tauri.conf.json`，目前为 `0.1.1`。

---

## 1. 构建前准备

### 1.1 通用依赖

- Node.js **22+**
- Rust stable（通过 `rustup` 安装）
- 对应平台的系统构建工具链
- 能访问 npm registry 与 crates.io 的网络；国内环境可配置镜像源

安装前端依赖并准备 ffmpeg sidecar（客户端导入视频动作包时在本机转码，必需）：

```bash
cd desktop
npm ci
node scripts/fetch-ffmpeg.mjs --target universal-apple-darwin   # macOS
# node scripts/fetch-ffmpeg.mjs --target aarch64-apple-darwin  # 仅本机 arm64 调试
# node scripts/fetch-ffmpeg.mjs --target x86_64-pc-windows-msvc # Windows
```

脚本会下载静态 ffmpeg 并写入 `desktop/src-tauri/binaries/`（已 gitignore），与 `tauri.conf.json` 的 `bundle.externalBin` 对应。本地开发也可不下载，运行时按 `ANIMAPET_FFMPEG` 环境变量或 PATH 中的 `ffmpeg` 兜底。

### 1.2 发版前修改版本号（如需新版本）

以下文件里的版本号需要保持一致：

- `desktop/package.json`
- `desktop/package-lock.json`（根 `version` 与 `packages[""].version`）
- `desktop/src-tauri/tauri.conf.json`
- `desktop/src-tauri/Cargo.toml`
- `desktop/src-tauri/Cargo.lock`（`name = "desktop"` 对应的 `version`）

例如发布 `0.1.1` 时，全部改为 `0.1.1`。

建议发版前先做一次类型检查和前端构建：

```bash
cd desktop
npx tsc --noEmit
npm run build
```

---

## 2. macOS 构建

macOS 安装包只能在 macOS 上构建；Docker Desktop（Linux 容器）无法构建 `.dmg`。

### 2.1 Apple Silicon（arm64）

```bash
cd desktop
npm run tauri build -- --bundles dmg
```

产物：

```text
desktop/src-tauri/target/release/bundle/dmg/小宠_<version>_aarch64.dmg
```

### 2.2 Intel（x86_64）

Apple Silicon Mac 也可以交叉编译 Intel 版本。先安装 Rust 目标：

```bash
rustup target add x86_64-apple-darwin
```

构建：

```bash
cd desktop
npm run tauri build -- --target x86_64-apple-darwin --bundles dmg
```

产物：

```text
desktop/src-tauri/target/x86_64-apple-darwin/release/bundle/dmg/小宠_<version>_x64.dmg
```

### 2.3 Universal（arm64 + x86_64，推荐发布）

Universal 安装包同时包含 Apple Silicon 和 Intel 架构，单个 dmg 即可覆盖所有 Mac。

先确保两个 Rust 目标都已安装：

```bash
rustup target add aarch64-apple-darwin x86_64-apple-darwin
```

构建：

```bash
cd desktop
npm run tauri build -- --target universal-apple-darwin --bundles dmg
```

产物：

```text
desktop/src-tauri/target/universal-apple-darwin/release/bundle/dmg/小宠_<version>_universal.dmg
```

验证通用二进制：

```bash
lipo -archs desktop/src-tauri/target/universal-apple-darwin/release/desktop
# 输出应为：x86_64 arm64
```

### 2.4 关于签名与公证

当前项目未配置 Apple Developer 签名和 notarization，生成的是未签名 dmg。首次在其他 Mac 上打开可能被 Gatekeeper 提示“无法验证开发者”，可在“系统设置 → 隐私与安全性”中允许，或右键打开。

如果后续需要正式签名，可在 Tauri 构建时配置 `APPLE_CERTIFICATE`、`APPLE_SIGNING_IDENTITY`、`APPLE_ID`、`APPLE_PASSWORD` 等环境变量，或使用 `tauri-action` 在 CI 中签名。

---

## 3. Windows 构建

Windows `.exe` 建议在 Windows 10/11 真机、虚拟机或 Windows 云主机上构建。Docker Desktop for macOS/Linux 不能运行 Windows 容器，不能直接构建 NSIS 安装包。

### 3.1 环境要求

- Node.js 22+
- Rust stable，target 为 `x86_64-pc-windows-msvc`
- **Visual Studio Build Tools**，安装“使用 C++ 的桌面开发”工作负载
- **WebView2 Runtime**（Windows 10/11 通常已内置）
- Tauri 会自动准备 NSIS 打包工具（需要联网）

检查 Rust target：

```powershell
rustup show
```

### 3.2 构建命令（PowerShell）

```powershell
cd desktop
npm ci
npm run tauri build -- --bundles nsis
```

产物：

```text
desktop\src-tauri\target\release\bundle\nsis\小宠_<version>_x64-setup.exe
```

不同 Tauri/NSIS 版本文件名可能略有差异，以 `bundle\nsis\*.exe` 为准。

可选：重命名为统一发布名：

```powershell
$version = "0.1.1"
$exe = Get-ChildItem "src-tauri\target\release\bundle\nsis\*.exe" | Select-Object -First 1
Copy-Item $exe.FullName "..\Animapet-$version-windows-x64.exe"
```

---

## 4. Linux 构建（可选）

项目主要发布目标为 macOS 和 Windows；如需 Linux 桌面包，需要在 Linux 环境安装 Tauri 系统依赖后构建。

Ubuntu/Debian 依赖示例：

```bash
sudo apt-get update
sudo apt-get install -y \
  libwebkit2gtk-4.1-dev \
  build-essential \
  curl wget file \
  libxdo-dev \
  libssl-dev \
  libayatana-appindicator3-dev \
  librsvg2-dev
```

安装 Rust 后构建：

```bash
cd desktop
npm ci
npm run tauri build -- --bundles deb,appimage
```

产物一般位于：

```text
desktop/src-tauri/target/release/bundle/deb/
desktop/src-tauri/target/release/bundle/appimage/
```

> 注意：`tools/web` 的 Docker 服务只用于动作包生成，不是桌面端 Linux 打包环境。

---

## 5. 上传到 GitHub Release

推荐统一使用清晰的资产文件名：

```text
Animapet-<version>-universal.dmg        # macOS 通用版，推荐
Animapet-<version>-aarch64.dmg          # Apple Silicon（可选）
Animapet-<version>-x64.dmg              # Intel Mac（可选）
Animapet-<version>-windows-x64.exe      # Windows（可选）
```

计算校验值方便用户核对：

```bash
# macOS / Linux
shasum -a 256 小宠_0.1.1_universal.dmg

# Windows PowerShell
Get-FileHash .\Animapet-0.1.1-windows-x64.exe -Algorithm SHA256
```

### 5.1 方式一：GitHub Actions 自动构建并发布

仓库已有工作流 `.github/workflows/build.yml`：

- 推送到 `release-app` 或 `release-app/**` 分支：执行构建并上传 Actions Artifacts（桌面 App 发布专用；服务端 Web 使用 `release` 分支，不会触发此工作流）；
- 推送 `build-*` tag：构建 macOS dmg 和 Windows exe，并自动发布到 GitHub Release；
- 也可以在 GitHub Actions 页面手动触发 `workflow_dispatch`。

使用 tag 发布：

```bash
git tag build-v0.1.1
git push origin build-v0.1.1
```

workflow 会：

1. 在 `macos-latest` 上构建 `.dmg`，重命名为 `Animapet-${TAG}.dmg`；
2. 在 `windows-latest` 上构建 `.exe`，重命名为 `Animapet-${TAG}.exe`；
3. 创建/更新对应的 GitHub Release 并附加这两个文件。

> 注意：GitHub Actions 需要账号 Actions 账单状态正常。如果账号被 billing 锁定，hosted runner 会直接失败，此时请使用本地构建 + 手动上传。

### 5.2 方式二：GitHub 网页手动上传（最简单）

1. 打开仓库的 **Releases** 页面；
2. 点击 **Draft a new release**；
3. 选择或新建 tag（例如 `v0.1.1`）；
4. 填写标题和更新说明；
5. 将本机构建好的 `Animapet-*.dmg` / `Animapet-*.exe` 拖入附件区域；
6. 点击 **Publish release**。

如果要补充到已有 Release：进入对应 Release → **Edit release** → 拖入新文件 → 更新。

### 5.3 方式三：使用 `gh` CLI 上传

安装并登录 GitHub CLI：

```bash
brew install gh          # macOS
winget install GitHub.cli # Windows
gh auth login
```

创建新 Release 并上传：

```bash
gh release create v0.1.1 \
  Animapet-0.1.1-universal.dmg \
  --title "小宠 v0.1.1" \
  --notes "默认开启久坐提醒与喝水提醒"
```

向已有 Release 追加附件：

```bash
gh release upload v0.1.1 Animapet-0.1.1-universal.dmg
```

### 5.4 方式四：使用 GitHub REST API 上传

适合脚本化发布。需要具有 `repo`（或对应 `contents: write`）权限的 Personal Access Token。

创建 Release：

```bash
curl -X POST \
  -H "Authorization: Bearer $GITHUB_TOKEN" \
  -H "Accept: application/vnd.github+json" \
  https://api.github.com/repos/<owner>/<repo>/releases \
  -d '{
    "tag_name": "v0.1.1",
    "target_commitish": "main",
    "name": "小宠 v0.1.1",
    "body": "默认开启久坐提醒与喝水提醒",
    "draft": false,
    "prerelease": false
  }'
```

从返回 JSON 中拿到 `id`（release id），上传附件：

```bash
curl -X POST \
  -H "Authorization: Bearer $GITHUB_TOKEN" \
  -H "Content-Type: application/octet-stream" \
  --data-binary @Animapet-0.1.1-universal.dmg \
  "https://uploads.github.com/repos/<owner>/<repo>/releases/<release_id>/assets?name=Animapet-0.1.1-universal.dmg"
```

上传成功后可在：

```text
https://github.com/<owner>/<repo>/releases/tag/v0.1.1
```

查看并下载。

---

## 6. 常见问题

### 6.1 `npm run tauri build` 报缺少 target

```bash
rustup target list --installed
```

缺少时安装：

```bash
rustup target add aarch64-apple-darwin x86_64-apple-darwin
```

### 6.2 macOS 上构建 Intel 版本失败

确认 Rust target、Xcode Command Line Tools 都可用：

```bash
xcode-select -p
rustup target list --installed
```

### 6.3 Windows 构建提示找不到链接器

说明没有安装 Visual Studio Build Tools 的 C++ 桌面开发组件，或 Rust 不是 MSVC toolchain。安装后执行：

```powershell
rustup default stable-msvc
```

### 6.4 GitHub Actions 报 billing locked

错误信息类似：

```text
The job was not started because your account is locked due to a billing issue.
```

这是 GitHub 账号账单状态问题，不是项目代码问题。处理方式：

- 检查 GitHub `Settings → Billing and plans` 的付款方式和 spending limit；
- 或先使用本地构建并手动上传 Release；
- 或考虑其他 CI / 自建 runner。

### 6.5 如何确认 dmg 包含哪些架构

```bash
lipo -archs /Applications/小宠.app/Contents/MacOS/desktop
# 或在构建产物中：
lipo -archs desktop/src-tauri/target/universal-apple-darwin/release/desktop
```

输出 `x86_64 arm64` 即 universal 版本。

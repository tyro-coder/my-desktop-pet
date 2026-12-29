# 小宠 Animapet · Web 平台

小宠桌面宠物配套的 Web 平台，包含三部分：

- **官网首页**（`/`）：介绍桌面宠物产品与「一张照片，生成你家毛孩子的专属动作」玩法。
- **创作台**（`/studio`）：注册 / 登录后添加宠物（物种由后台动态维护，每只仅保留 1 张可替换参考照片），为每个动作先生成首帧、再生成循环动作视频，在线预览后下载可导入桌面端的 `.pet` 动作包。
- **隐藏运营台**（`/ops-7k3m`）：动作提示词（仅中文）与默认绑定事件管理、百炼模型与统一公共提示词配置、积分配置、宠物物种管理（含按物种维护的物种公共提示词）、上下架、积分定价、页内测试、用户与积分管理、邀请码管理、兑换码发布与兑换记录管理、Mac / Windows 桌面端下载链接与版本管理、系统更新（网页一键拉取代码并重建部署）。公开页面不出现任何后台链接或提示。

> **实际生成链路**：用户首帧、动作视频与后台动作测试均通过后台「百炼与公共提示词」页面保存的服务地址、API Key、模型与中文提示词实际调用阿里云百炼（首帧使用 `qwen-image-2.1-turbo` 图生图编辑并原生输出透明背景 PNG + 动作视频使用 `wan2.6-i2v-flash` 图生视频），生成结果经 `sharp` / `ffmpeg` 后处理为透明站内预览与 `.pet` 绿幕视频。C 端不展示服务商、模型、Key、演示模式或项目仓库地址。

视觉与品牌规范见 [`brand-spec.md`](./brand-spec.md)（暖阳摄影棚 · 编辑感）。

---

## 技术栈

- **数据库**：MySQL 8.4（Docker Compose，容器 `animapet-mysql`，宿主机端口 `3317`）
- **后端**：Node.js + Express + TypeScript + mysql2 + zod + multer + sharp + archiver + 腾讯云 COS SDK（`web/server`），媒体后处理调用本机 `ffmpeg` / `ffprobe`
- **前台**：React + Vite + TypeScript（`web/client`），自定义编辑感弹窗 / 表单 / 滑块验证控件
- **后台**：React + Ant Design 5，独立懒加载分包（`AdminApp-*.js` / `AdminApp-*.css`，仅访问 `/ops-7k3m` 时加载）

---

## 环境要求

- Node.js 20+（推荐 22）与 npm
- Docker Desktop / Docker Engine（含 `docker compose`）
- **本机 `ffmpeg` 与 `ffprobe`**：首帧由图像模型直接输出透明 PNG，`sharp` 只做留白居中与生成透明预览 / 纯绿背景视频输入源图，不依赖 ffmpeg；视频后处理（逐帧按与画面边缘连通的绿幕背景抠像去阴影、去音频、960×960 纯绿背景 H.264 转码与 720×720 透明 VP9/alpha WebM 预览）依赖它们（也可通过 `FFMPEG_PATH` / `FFPROBE_PATH` 指定路径）。
- **示例参考照片**：种子脚本会把 `web/client/public/demo/cat-source.jpg` / `dog-source.jpg` 复制到 `web/server/fixtures/source/`，用于滑块验证码与后台测试参考图；官网展示素材随前端构建直接打包进 `client/dist`。用户生成不再依赖仓库根目录的 `assets/raw` 裁切视频。
- 宿主机端口：`3317`（MySQL，避免与本机其他 MySQL 冲突，请勿改动 `3307` 上的其他容器）、`8787`（API）、`5173`（Vite 开发服务器）。

---

## 快速开始

在 `web/` 目录下执行：

```bash
cd web
cp .env.example .env   # 可选：不创建 .env 时全部使用默认值，开箱即用
npm run setup          # 安装依赖 + 启动 MySQL + 初始化表结构与种子数据
npm run dev            # 同时启动 API（8787）与前端（5173）
```

打开 <http://localhost:5173> 即可访问官网。开发模式下 Vite 会把 `/api`、`/media` 代理到 `http://127.0.0.1:8787`。

### 常用脚本（均在 `web/` 下执行）

| 命令 | 说明 |
| --- | --- |
| `npm run setup` | 安装 server / client / 根依赖，执行 `db:up` + `db:seed` |
| `npm run db:up` | 启动 MySQL 容器 `animapet-mysql`（端口 3317，带健康检查） |
| `npm run db:down` | 停止并移除容器（保留数据卷） |
| `npm run db:seed` | 建表（幂等）+ 写入设置、管理员、6 个默认上架动作、初始邀请码；输出 `server/seed-output.json` |
| `npm run dev` | 并行启动后端 `tsx watch` 与前端 Vite |
| `npm run build` | 构建后端（`server/dist`）与前端（`client/dist`） |
| `npm run start` | 以 `node server/dist/index.js` 运行生产构建；若存在 `client/dist` 会一并托管前端与 SPA 回退 |
| `npm run typecheck` | 前后端 TypeScript 类型检查（`tsc --noEmit`） |

若 `npm run setup` 与现有 MySQL 数据卷冲突，或想彻底重置为干净状态：

```bash
cd web
docker compose down -v && npm run db:up
# 等待容器健康（docker inspect -f '{{.State.Health.Status}}' animapet-mysql 显示 healthy）
npm run db:seed
```

> 重置数据库后，`server/uploads/` 下旧的参考图、首帧、生成视频与测试任务文件不会被自动删除（目录已被 Git 忽略）；需要完全干净可手动清空 `server/uploads/refs`、`server/uploads/frames`、`server/uploads/videos`、`server/uploads/test-jobs`（重启服务会自动重建目录）。

---

## 环境变量

复制 `web/.env.example` 为 `web/.env`（或 `web/server/.env`）即可覆盖默认值。**不创建任何 `.env` 也能直接运行**：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `MYSQL_HOST` | `127.0.0.1` | MySQL 主机 |
| `MYSQL_PORT` | `3317` | MySQL 宿主机端口（docker compose 同步使用该变量映射端口） |
| `MYSQL_DATABASE` | `animapet` | 数据库名 |
| `MYSQL_USER` | `animapet` | 数据库用户 |
| `MYSQL_PASSWORD` | `animapet_pass` | 数据库密码 |
| `PORT` | `8787` | API 服务端口 |
| `NODE_ENV` | `development` | 设为 `production` 后启用生产行为 |
| `COOKIE_SECURE` | `0` | 生产 HTTPS 环境设为 `1`，会话 Cookie 仅走 `Secure` |
| `TRUST_PROXY` | `0` | 部署在 Nginx 等反向代理之后设为 `1`，让限流 / 协议识别信任 `X-Forwarded-*` |
| `ADMIN_USERNAME` | `kevin` | 隐藏后台初始管理员账号（仅 `db:seed` 创建管理员时写入） |
| `ADMIN_PASSWORD` | `26.11&23Admin` | 初始管理员密码（至少 8 位；仅首次创建管理员时生效，之后改密码请在后台操作） |
| `BOOTSTRAP_INVITE_CODE` | 留空（随机生成） | 首次种子写入的系统邀请码，可自定义（4–32 位字母数字 `_` `-`）；若库中已有未使用的系统邀请码则直接复用 |
| `BAILIAN_POLL_INTERVAL_MS` | `2500` | 轮询百炼图生视频任务状态的间隔（毫秒，最小 300） |
| `BAILIAN_POLL_TIMEOUT_MS` | `900000` | 单个百炼视频任务最长等待时间（毫秒，默认 15 分钟） |
| `BAILIAN_REQUEST_TIMEOUT_MS` | `180000` | 百炼接口请求 / 结果下载超时（毫秒，默认 3 分钟） |
| `MEDIA_CONCURRENCY` | `1` | 首帧 / 视频后处理并发数（1–4）；默认 1，适合 2 核 1G 服务器避免多路 ffmpeg 抢占 CPU / 内存 |
| `COS_SECRET_ID` | 留空 | 腾讯云 COS SecretId（与 SecretKey 同时配置后启用 COS；留空回退本地 uploads） |
| `COS_SECRET_KEY` | 留空 | 腾讯云 COS SecretKey；只放在 `.env` / `.env.prod`，不要提交仓库 |
| `COS_REGION` | `ap-guangzhou` | COS 存储桶地域 |
| `COS_BUCKET` | 留空 | COS 存储桶名称（含 APPID，如 `animapet-1250000000`） |
| `COS_PREFIX` | `animapet/` | COS 对象路径前缀 |
| `COS_ENDPOINT` | 留空 | 自定义 COS Endpoint，仅私有化/本地测试用 |
| `COS_PROTOCOL` | `https` | COS 请求协议，腾讯云公有云保持 `https` |
| `FFMPEG_PATH` | `ffmpeg` | 本机 ffmpeg 可执行文件路径 |
| `FFPROBE_PATH` | `ffprobe` | 本机 ffprobe 可执行文件路径 |

---

## 种子数据与初始账号

执行 `npm run db:seed` 后：

- **管理员**：`kevin` / `26.11&23Admin`（来自 `ADMIN_USERNAME` / `ADMIN_PASSWORD`，仅首次写入；后台登录同样需要滑块验证）。
- **动作**：6 个已上架动作（猫 / 狗 × 玩球 `idle_day_nest` / 露肚皮 `click_roll_belly` / 吃东西 `meal_time`），每个动作只内置该动作专属的中文提示词（仅描述场景、姿态与动作循环），默认绑定事件分别为 `idle` / `singleClick` / `lunch`，默认定价为首帧 **4** 积分、视频 **16** 积分（一个完整动作 20 积分）。
- **设置**：注册赠送 4 积分、邀请奖励 6 积分、每人可生成 3 个邀请码；默认首帧 / 视频价格 4 / 16；同时写入统一视频公共约束、统一公共负面提示词与百炼配置默认值（无 API Key、视频时长 6 秒、720P、默认关闭音频 / 提示词扩写 / 水印）；默认猫 / 狗物种各自带一套物种公共提示词（保存在 `species` 表的 `prompt_subject / prompt_frame / prompt_video` 列，新增物种时按物种名称自动生成默认模板）。部署后请先在后台「百炼与公共提示词」页面填写可用的 API Key 并保存，C 端才能实际生成。
- **初始系统邀请码**：1 枚（未使用），用于注册第一个普通用户。
- **桌面端下载版本**：首次种子写入 Mac / Windows 各 1 条已发布的当前版本（`0.1.2`，默认下载地址为站内相对路径 `/downloads/animapet-0.1.2.dmg` / `.msi`，不指向任何远程代码仓库）；后台「下载」页面支持直接上传安装包文件到 COS，并生成永久稳定下载地址 `/api/downloads/releases/:id/file`（点击由 COS 签名直链或本地回退提供下载，链接本身不过期）；库中已有版本记录时跳过，不会覆盖后台修改。
- 种子脚本幂等：已存在的管理员、动作、设置不会被覆盖；重复运行会复用库中已有未使用的系统邀请码，否则新生成一枚。
- 执行结果写入 `web/server/seed-output.json`（已 Git 忽略），包含 `adminUsername`、`bootstrapInviteCode` 等，方便本地查看；**管理员密码不会写入该文件**。

隐藏后台入口：<http://localhost:5173/ops-7k3m>（生产部署下同域 `/ops-7k3m`），所有后台接口前缀为 `/api/ops-7k3m`。

---

## 业务规则速览

### 账号与积分

- 普通用户使用**用户名 + 密码**注册 / 登录，注册必须填写有效的**邀请码**；登录、注册、后台登录均需先完成**滑块拼图验证**：拖动松手后立即调用 `POST /api/captcha/verify` 校验位置（同一题最多 3 次机会、180 秒过期、±10px 容差），通过后凭已验证 token 提交，服务端在提交时一次性消费该 token。
- 密码使用 Node `crypto.scrypt` 加盐哈希；会话存储在数据库（用户 Cookie `animapet_sid`，后台 Cookie `animapet_ops_sid`，`httpOnly` + `SameSite=Lax`，生产可加 `Secure`）；关键写接口带基于数据库的限流。
- 新用户注册成功 → 注册赠送 **+4 积分**（默认刚好生成第一张首帧）；若使用的邀请码来自其他用户 → 邀请人获得 **+6 积分**（邀请奖励流水）。注册赠送、邀请奖励与邀请码额度可在后台「积分配置」页面统一修改并同步到公开页面。
- 每个用户最多生成 **3 个邀请码**，生成即占名额、每个只能使用一次、无有效期；系统邀请码由管理员在后台生成，不占用户名额、不触发邀请奖励。
- **站内不接入真实支付**。积分来源包括：注册赠送、邀请好友奖励、管理员后台调整（增加 / 扣减均写入积分流水，扣减不能使余额为负），以及管理员在后台生成并发布的**积分兑换码**。
- **兑换码充值**：管理员在后台按积分额度与批次生成兑换码（单次 1–50 个），可选择立即发布或保存为未发布草稿，随后逐条发布 / 下架或一键发布全部草稿；用户在创作台「积分明细」中输入兑换码即时到账并写入 `redeem` 类型流水。兑换码不记名、一次性使用，兑换后记录兑换用户与时间，已兑换的兑换码不可再修改发布状态；同一兑换码不能重复兑换。
- 封禁用户后，该用户现有会话立即失效且无法登录；解封后可重新登录。用户端不提供找回密码 / 修改密码入口。

### 宠物物种

- 默认内置「猫 `cat`」「狗 `dog`」两个物种；后台「物种」页面可新增任意物种（英文小写标识 2–24 位 + C 端展示名称 1–12 字），并可编辑名称、启用 / 停用。
- 新增并启用的物种会立即出现在创作台宠物表单的物种选择中，**C 端仅用文字展示物种名称，不再使用物种图片**；宠物卡片、舞台等位置统一展示物种名称。
- 停用物种后，C 端新宠物不可再选择该物种（已创建的宠物不受影响）；`GET /api/species` 仅返回启用中的物种。
- 动作管理的适用物种同步改为动态物种；为新增物种新建动作无需再选择演示素材，填写专属中文提示词后由百炼按该物种实际生成首帧与视频，`.pet` 的物种标识使用动作所属物种。

### 宠物与参考照片

- 每个用户可添加多只宠物，每只宠物包含：名字（≤16 字）、物种（**从后台启用物种中必选**）、**恰好 1 张**参考照片（可随时替换为新图）。
- 参考照片支持 JPG / PNG / WebP，≤ 8MB；服务端使用 `sharp` 自动转正并裁成 900×900 方形后保存到 `server/uploads/refs/`。
- 原始上传与裁剪结果仅登录用户或管理员可访问（`/media/*` 需会话）。

### 资源存储与下载（腾讯云 COS）

- 腾讯云 COS 配置通过环境变量（`web/.env` 或 `.env.prod`）设置：`COS_SECRET_ID`、`COS_SECRET_KEY`、`COS_REGION`、`COS_BUCKET`、`COS_PREFIX`（默认 `animapet/`），可选 `COS_ENDPOINT` / `COS_PROTOCOL`。不在后台维护，也不通过接口返回。
- 配置 COS 后，以下全部资源写入对象存储：
  - 用户上传的参考照片：`refs/`
  - 首帧视频输入源图（纯绿背景）与透明首帧 PNG：`frames/`
  - 动作预览 WebM 与绿幕 H.264 视频：`videos/`
  - 最终生成的 `.pet` 动作包：`packs/`
  - 后台动作测试产物：`test-jobs/`
- 验证码、后台测试参考图仍从打包的示例照片读取；用户生成不再依赖服务器本地持久化磁盘。
- `/media/object?key=...`、`/api/videos/:id/preview`、后台测试帧 / 预览接口会校验登录 / 管理员会话后返回 **302 跳转到 COS 签名地址**（有效期 10–60 分钟），由 COS 直接向浏览器提供图片 / 视频流量；`.pet` 下载通过 `/api/videos/:id/pet-link` 返回带 `Content-Disposition: attachment` 的 COS 签名直链，`/api/videos/:id/pet` 也保留兼容下载。
- 未配置 COS 环境变量时自动回退到本地 `server/uploads` 目录，便于本地开发与未启用对象存储的环境；历史本地对象仍可读取。
- 上传参考图、首帧、视频与 `.pet` 时均使用服务端 COS SDK（`cos-nodejs-sdk-v5`），失败不会静默写入本地。

### 动作生成与扣费（百炼实际调用）

- 每个动作属于一个物种，价格由后台按动作单独配置：**首帧积分** 与 **视频积分**（默认 4 / 16，改价即时生效；后台表格内可直接改价，也可在「积分配置」中统一设置并同步全部动作，并可一键上下架）。
- **生成首帧**：先校验宠物、动作与积分，在事务内扣费并创建处理中记录，然后以该宠物参考照片为输入图，按「透明背景输出要求 + 该物种的主体约束 + 该物种的首帧规范 + 动作专属中文提示词」调用后台配置的百炼图像编辑模型（默认 `qwen-image-2.1-turbo`，`size=1024*1024`，编辑模式根据提示词直接输出带真实 alpha 通道的透明 PNG）。模型返回透明首帧后，`sharp` 保留原始 alpha 裁出主体、居中并补充四周至少 20% 透明留白，生成 720×720 透明 PNG 预览；同时把透明主体合成到纯绿 `#00FF00` 背景，保存为 1024×1024 无透明通道 PNG 作为视频模型输入源图（视频模型与桌面端 `.pet` 仍使用纯绿背景格式，但输入源图由原生透明首帧合成，不再有绿幕抠像带来的绿色光晕 / 溢色问题）。如果后台图片模型配置为不支持原生透明背景的模型（例如旧 `wan2.6-image`），则自动回退到绿幕抠像流程兜底。首帧阶段不调用 ffmpeg；首帧与视频后处理共用 `MEDIA_CONCURRENCY` 并发闸门，默认 1。生成失败会标记失败并自动退回已扣积分，C 端只收到通用失败提示。
- **生成动作视频**：扣除该动作「视频积分」，需已有首帧且动作处于上架状态。后端以该首帧的绿幕源图与「该物种的视频约束 + 统一视频公共约束（固定机位、首尾帧一致、无缝循环、无音频） + 动作专属中文提示词」、统一公共负面提示词调用后台配置的百炼视频模型（`wan2.6-i2v-flash`，异步任务，显式传入后台保存的分辨率 / 时长 / 音频 / 扩写 / 水印参数），后台轮询任务状态；成功后下载原始视频，逐帧按与画面边缘连通的绿幕背景计算 alpha 蒙版：纯绿背景与绿幕阴影会被去掉，包括被宠物尾巴 / 四肢包围、不与画面边缘连通的封闭绿幕区域（用严格键色种子补全）；前景内部的绿眼睛、彩色球等颜色保持原样；前景最外一圈一定带宽用主体内部参考色做绿幕混色反解（避免误伤实心绿色色块），并对全前景的浅绿色光影做选择性压绿；输出 720×720 透明 VP9/alpha WebM 供站内预览，并把抠像后的前景重新合成到纯绿 `#00FF00` 背景生成 960×960 30fps 绿幕 H.264 供 `.pet` 打包。失败或超时会标记失败并自动退回视频积分，用户可在原首帧上重新发起视频生成；服务重启后会恢复轮询未完成的百炼任务。
- 扣费使用数据库事务 + 行锁，余额不足返回 `402 INSUFFICIENT_CREDITS` 并引导通过邀请获取积分，不发起生成。未配置百炼 API Key 时，C 端生成返回通用 `503 GENERATION_UNAVAILABLE`，不扣积分、不暴露服务商或密钥状态。
- **视频仅支持站内预览**：`/api/videos/:id/preview` 以 `Content-Disposition: inline`、`Cache-Control: private, no-store` 返回生成后的透明 WebM，不支持 Range，不作为静态文件暴露；前台 `PreviewPlayer` 关闭画中画与下载菜单（`controlsList="nodownload noplaybackrate noremoteplayback"`），页面不提供任何视频文件下载入口。
- **C 端动作命名与生成提示**：动作列表、舞台标题、当前动作与预览标签统一显示为 `宠物名-动作名`（`.pet` 内 `action.json` 的 `name` 同样使用该格式，下载文件名也保持 `宠物名-动作名.pet`）；生成过程中只展示流程与注意事项（如保持页面打开、完成后自动显示预览、视频仅供预览可下载 `.pet`、重新生成会再次扣费），不展示模型名称或动作细节描述。
- **已生成动作可反复下载**：`/api/pets/:id/results` 除当前首帧 / 视频外还会返回该宠物 + 动作最近一次已完成作品 `completedVideo`；刷新 / 下次登录后仍可直接下载之前生成好的 `.pet` 动作包，无需重新扣费生成。每次点击下载会通过 `/api/videos/:id/pet-link` 生成新的临时签名下载链接（约 10 分钟有效），过期后重新点击即可。`重新生成首帧` 按钮用于二次生成，首帧与后续视频生成均按动作积分分别扣费；即使重新生成新首帧尚未生成视频，旧动作包仍可继续下载。
- **唯一可下载产物为 `.pet` 动作包**：`/api/videos/:id/pet` 返回 `attachment` 的 ZIP，结构符合 `.pet` schema 3：

  ```
  <pet>-<action>.pet  (ZIP)
  ├── action.json   # 动作标识、名称（宠物名-动作名）、触发事件、实际视频时长与绿幕色键等元数据
  └── video.mp4     # 960×960 无音频纯绿背景 H.264 视频（已清理背景阴影与边缘溢色）
  ```

- 合法触发事件：`idle`、`singleClick`、`doubleClick`、`wake`、`shutdown`、`sedentary`、`water`、`lunch`、`offWork`、`manual`。
- 官网首页与后台动作列表缩略图继续使用 6 段示例素材（猫 / 狗 × 玩球 / 露肚皮 / 吃东西），仅作展示，不参与用户生成结果。

### 桌面端下载与版本

- 品牌介绍页（`/`）的「下载桌面端」区域展示 **Mac 平台** 与 **Windows 平台** 的当前发布版本与下载按钮，数据来自公开接口 `GET /api/downloads`（仅返回每个平台处于当前发布状态的版本，草稿不会暴露）。
- 后台「下载与版本」页面管理全部版本记录：新建版本（平台、版本号、下载链接、更新说明，可选择立即发布或保存为草稿）、编辑版本号 / 链接 / 说明、设为当前版本 / 下架、删除版本。
- **同一平台同一时间只保留一个当前发布版本**：发布新版本会在事务内自动将旧版本改为未发布草稿并保留在列表里；重新发布旧版本即可回滚。链接支持 `https://` / `http://` 完整地址或以 `/` 开头的站内路径，前后端都会校验。
- 每个版本记录创建管理员、创建时间、发布时间与更新时间；已发布的当前版本修改后会立即同步到品牌介绍页。

### 百炼配置与提示词（仅中文）

- **提示词存放位置**：
  - **每个物种一套物种公共提示词**：保存在 MySQL `species` 表的 `prompt_subject`（物种主体约束）、`prompt_frame`（物种首帧规范）、`prompt_video`（物种视频约束）三列；后台「物种」页面可分别编辑，新增物种时按物种名称自动生成默认模板，后续可随时修改。
  - **与物种无关的统一公共提示词**：保存在 MySQL `settings` 表的 `common_prompt_video`（统一视频公共约束）与 `common_prompt_negative`（统一公共负面提示词）；后台「百炼与公共提示词」页面维护，全物种共用。
  - **动作专属提示词**：保存在 `actions.prompt_zh`，后台「动作管理」维护，只描述该动作独有的场景、姿态与动作循环。
- **提示词只支持中文**：所有物种公共提示词、统一公共提示词与动作提示词必须包含汉字且**不允许出现英文字母**；前端表单与后端接口双重校验，动作管理不再提供英文提示词或逐动作重复的全局提示词字段。
- **自动拼接顺序**：
  1. **首帧（图片模型）**：物种主体约束 → 物种首帧规范 → 动作专属中文提示词。
     - 物种主体约束：以用户上传的参考照片作为唯一形象依据进行**图生图**，保留该物种主角的关键特征（品种或类型、面部、眼睛、耳朵/头部、毛色羽色或花纹、体型、尾巴或身体形态），不写死某一个固定品种；去除牵引绳、项圈、胸背带等非本体外部物件，保留宠物衣物。
     - 物种首帧规范：超写实棚拍质感、完全透明背景（透明通道）、贴纸式完整抠图、居中留白、正方形一比一构图、无阴影 / 文字 / 水印等。
  2. **视频（视频模型）**：物种视频约束 → 统一视频公共约束 → 动作专属中文提示词；统一公共负面提示词作为独立的负面约束提交。
     - 物种视频约束：锁定该物种主角身份特征与外貌一致，不改变品种或外貌，始终完整位于画面内。
     - 统一视频公共约束（与物种无关、全物种共用）：固定机位不移动 / 不缩放 / 不摇镜 / 不切镜，动作流畅且均匀，结尾回到与首帧一致的姿态与位置，**保证首尾帧一致并形成无缝循环**；**视频不需要音频**（不生成音轨、旁白、音乐或音效）。
     - 统一公共负面提示词：镜头运动、多只宠物、人物、文字水印、身份漂移、多余肢体、牵引绳等外部物件、音频相关元素等。
- **百炼配置存后台**：后台「百炼与公共提示词」页面可配置并保存 `settings`：服务地址（Base URL）、API Key、图片模型（默认 `qwen-image-2.1-turbo`，原生透明背景；旧库默认 `wan2.6-image` 升级时会自动一次性迁移到该默认值，管理员仍可手动改回或配置其他模型）、视频模型（默认 `wan2.6-i2v-flash`）、视频分辨率（`480P / 720P / 1080P`，默认 `720P`）、视频时长（2–15 秒，默认 6 秒），以及「视频音频」「提示词扩写」「画面水印」开关（默认全部关闭，即无音频、不扩写、无水印），并维护统一视频公共约束与统一公共负面提示词。
- **API Key 安全与使用**：仅管理员接口可读写，响应只返回是否已配置与脱敏尾号（如 `sk-****1234`），不返回明文、不写入测试快照或任何 C 端接口；后端实际生成时从 `settings` 读取该 Key，以 `Authorization: Bearer <key>` 调用百炼接口，不在日志或错误消息中回显 Key。后台修改配置后立即生效。
- 后台「动作管理」的页内测试与 C 端流程一致：上传宠物参考照片 → 生成并确认首帧 → 再基于该首帧生成动作视频（不扣用户积分）；页内测试快照会记录动作中文提示词、自动拼接后的最终中文提示词、物种公共提示词、统一公共提示词以及百炼模型参数（不含 API Key），便于核对配置是否生效。

### 后台功能（/ops-7k3m）

- **数据概览**：用户、积分、动作、生成任务等聚合数据。
- **动作管理**：新建 / 编辑动作（物种、动作 ID、名称、简介、默认绑定事件、首帧 / 视频积分、上架状态、动作专属中文提示词；仅支持中文，不能包含英文字母）；行内改价、上下架开关；页内「测试」动作与 C 端流程一致：先上传参考照片生成并查看首帧，确认后再生成动作视频（自动带入对应物种的物种公共提示词、统一公共提示词与百炼参数快照，实际调用百炼，不扣真实用户积分，测试产物仅后台鉴权可访问）。
- **百炼与公共提示词**：配置百炼服务地址、API Key（脱敏展示 / 可替换 / 可清除）、图片模型、视频模型、分辨率、视频时长（2–15 秒）与音频 / 提示词扩写 / 水印开关；维护与物种无关的统一视频公共约束与统一公共负面提示词（仅中文），并展示当前配置状态标签。
- **积分配置**：统一配置图片 / 首帧默认积分（默认 4）、视频默认积分（默认 16）、新用户注册赠送积分（默认 4）、邀请奖励积分（默认 6）与每人可生成邀请码数（默认 3）；保存时可勾选同步覆盖全部现有动作的首帧 / 视频积分，C 端创作台、官网与登录注册页立即同步展示；动作管理仍可按动作单独改价。
- **宠物物种**：查看物种标识、名称、宠物数、动作数与状态；新增物种、编辑名称与该物种的公共提示词（主体约束 / 首帧规范 / 视频约束，仅中文，可在列表中悬停查看）、启用 / 停用；新增物种时会自动生成默认物种公共提示词模板，C 端宠物表单纯文字展示，动作管理可按新物种创建动作并由百炼实际生成对应内容。
- **用户管理**：按用户名 / ID 搜索与状态筛选、抽屉查看用户详情（积分流水、宠物、邀请码）、增加 / 扣减积分并记录原因、封禁 / 解封。
- **邀请码管理**：统计与规则说明、按状态 / 来源筛选与搜索、生成 1–20 个系统邀请码、复制邀请码。
- **兑换码管理**：统计可兑换 / 未发布 / 已兑换数量；生成兑换码（设置每枚积分额度、数量、批次备注、是否立即发布）；逐条发布 / 下架、一键发布全部草稿、按状态筛选与搜索、复制兑换码；每枚兑换码记录兑换用户、兑换时间与发布状态。
- **系统更新**：展示服务器当前分支 / commit / 更新模式，支持「检查更新」（`git fetch --prune` 并显示落后提交）与「立即更新」（调用宿主机 `animapet-updater` systemd 服务执行 `deploy/update.sh`：`git pull --ff-only` → 可选备份 → 重新构建并重启容器 → 健康检查），展示最近一次更新状态与日志；更新期间 app 容器短暂重启，页面会自动重连。需在服务器执行 `./deploy/install-updater.sh` 启用（见 `DEPLOYMENT.md` 第 8.5 节），未安装时页面会显示安装引导。
- **下载与版本**：管理 Mac / Windows 桌面端的安装包与版本历史：支持上传安装包文件（存 COS，生成永久稳定下载链接 `/api/downloads/releases/:id/file`）或填写外链、新建草稿 / 立即发布、编辑、替换 / 移除安装包、设为当前版本 / 下架、删除、筛选搜索与复制链接；发布新版本自动下架同平台旧版本并支持回滚。
- 管理员可修改自己的密码；后台「打开前台」在新标签页打开首页。

---

## 目录结构

```
web/
├── brand-spec.md            # 品牌与视觉规范
├── docker-compose.yml       # MySQL 8.4（animapet-mysql，端口 3317）
├── .env.example             # 环境变量示例（默认值即可运行）
├── package.json             # 根脚本：setup / db:* / dev / build / start / typecheck
├── server/
│   ├── src/
│   │   ├── index.ts         # Express 入口、/api 路由、/media 会话保护、生产静态托管
│   │   ├── env.ts           # 环境变量与路径
│   │   ├── db.ts            # mysql2 连接池与事务工具
│   │   ├── schema.sql       # 数据表（用户、管理员、会话、物种、宠物、动作、首帧、视频、流水、邀请码、兑换码、桌面端版本、验证码、测试任务、设置）
│   │   ├── seed.ts          # 幂等种子脚本
│   │   ├── fixtures.ts      # 示例素材定义与验证码 / 测试参考照片复制
│   │   ├── lib/             # auth、credits、captcha、prompt-config、species、bailian、media、generation、generation-schema、cos、storage、petpack、video、redeem、releases、security、serialize、http 等
│   │   └── routes/          # public / auth / studio / admin
│   ├── scripts/smoke.mjs    # 端到端接口冒烟测试
│   ├── fixtures/            # 运行时复制生成（已忽略）：source（验证码 / 测试参考照片）
│   └── uploads/             # 本地回退与临时文件（已忽略）：tmp + 未配置 COS 时的 refs / frames / videos / packs / test-jobs
└── client/
    ├── public/demo/         # 首页与演示素材（真实透明片段、首帧、示例照片）
    └── src/
        ├── App.tsx          # 路由：/ /login /register /studio /ops-7k3m/* 与 404
        ├── pages/           # Landing / AuthPage / Studio / NotFound
        ├── components/      # Modal、CaptchaSlider、Icons、studio/*（PreviewPlayer、PetModal、InviteModal、LedgerModal）
        ├── admin/           # 懒加载 AntD 5 后台（AdminApp、AdminLogin、OverviewPage、ActionsPage、AiConfigPage、CreditsConfigPage、SpeciesPage、UsersPage、InvitesPage、RedeemCodesPage、ReleasesPage、adminApi）
        ├── lib/             # API 封装、复制、日期格式化等
        └── styles/          # tokens/base/forms/landing/landing-sections/auth/studio/admin/not-found
```

---

## Docker 生产部署（Ubuntu）

仓库已提供完整的 Docker 生产部署文件：

- `Dockerfile`：多阶段构建前端、后端与运行镜像（内置 `ffmpeg / ffprobe`）
- `docker-compose.prod.yml`：`mysql` + `app` + 可选内置 `caddy`（自动 HTTPS）
- `.env.prod.example`：生产环境变量模板
- `deploy/deploy.sh` / `deploy/update.sh` / `deploy/backup.sh`：首次部署、更新、备份脚本
- `deploy/github-actions-web.yml`：GitHub Actions 构建推送多架构镜像模板
- `deploy/nginx.conf.example`、`deploy/Caddyfile`：反向代理配置示例

详见专用部署文档：[`DEPLOYMENT.md`](./DEPLOYMENT.md)。

快速开始（Ubuntu 已安装 Docker Engine + Compose 插件）：

```bash
cd web
cp .env.prod.example .env.prod
chmod 600 .env.prod
vim .env.prod                # 修改域名、MySQL 密码、管理员密码、COOKIE_SECURE 等

# 使用内置 Caddy 自动 HTTPS（需要域名解析到服务器并放行 80/443）
WITH_TLS=1 ./deploy/deploy.sh

# 或仅启动 app + mysql，由宿主机 Nginx 反代 127.0.0.1:8787
./deploy/deploy.sh
```

---

## 生产构建与部署

```bash
cd web
npm run build
NODE_ENV=production npm run start
```

- 后端启动时若检测到 `client/dist/index.html`，会托管前端静态资源并对非 `/api`、`/media` 路径执行 SPA 回退，单进程即可同时提供页面与接口（默认 `http://127.0.0.1:8787`）。
- 部署在 HTTPS 反向代理之后时，请设置 `NODE_ENV=production`、`COOKIE_SECURE=1`、`TRUST_PROXY=1`，并在代理层转发到 `8787`。
- 生产服务器需安装 `ffmpeg` / `ffprobe`（带 `libx264`、`libvpx-vp9` 编码器及内置 `geq` / `overlay` 滤镜）；并在后台「百炼与公共提示词」页面保存 API Key 后方可实际生成。
- 管理后台分包仅在访问 `/ops-7k3m` 时加载；前台页面不包含任何后台入口链接或文案。

---

## 冒烟测试

`server/scripts/smoke.mjs` 覆盖注册 / 邀请奖励 / 滑块校验 / 宠物上传与替换 / 首帧与视频扣费 / C 端「宠物名-动作名」展示与 `.pet` 元数据 / 百炼真实调用协议（脚本内置本机模拟百炼服务，验证后台保存的 Base URL 与 API Key 被实际使用、图片与视频请求参数、任务轮询、原生透明首帧 PNG（四角透明、主体不透明）、VP9/alpha WebM 预览、960×960 无音轨 `.pet` 打包）/ 失败退款与无 Key 保护 / 后台动作与定价 / 积分配置读取、同步动作与公开参数联动 / COS 资源上传与签名下载（配置 COS 环境变量时走模拟 COS 验证，未配置时验证本地回退）/ 后台安装包上传与永久下载链接 / 重新生成后已生成 .pet 仍可继续下载 / 百炼配置脱敏与中文提示词校验 / 物种公共提示词 / 统一公共提示词与动作提示词自动拼接快照、后台上传照片后先首帧再视频的两段测试流程 / 后台新增物种（自定义物种公共提示词）与 C 端宠物创建 / 用户积分调整与封禁 / 系统邀请码 / 兑换码生成发布、兑换到账与记录 / 系统更新接口鉴权与未安装引导 / 桌面端版本发布、切换与回滚等接口级端到端流程（配置 COS 环境变量时 150 项断言，本地回退模式 147 项）。

```bash
# 前置：MySQL 已启动并完成 npm run db:seed，且 npm run dev（或生产服务）正在运行
cd web
node server/scripts/smoke.mjs
```

- 脚本会创建测试账号并消耗 `server/seed-output.json` 中的初始邀请码，同时启动本机模拟百炼服务并临时把后台配置指向它，不会请求真实百炼；测试期间会覆盖后台百炼配置，**请勿对生产库执行**。
- 运行后若希望仓库回到干净初始状态，可重新执行 `docker compose down -v && npm run db:up`，等待健康后 `npm run db:seed`（并可选清空 `server/uploads/refs`、`server/uploads/frames`、`server/uploads/videos`、`server/uploads/test-jobs`）。

---

## 安全与隐私要点

- 所有 `/media/object` 参考图与首帧要求用户或管理员会话；配置 COS 后文件保存在对象存储私有桶中，通过短期签名 URL 访问，`.pet` 下载需校验归属（仅本人视频），后台测试产物仅对应管理员会话可通过测试接口读取；未配置 COS 时回退本地私有 `server/uploads`，仅由鉴权接口读取，不暴露静态路径。
- 用户输入（用户名、宠物名、调整原因、提示词等）前后端双重校验（zod + 表单校验），SQL 全部参数化；上传图片校验 MIME 与大小并用 `sharp` 重编码；提示词强制仅中文并同步移除旧库中废弃的英文提示词列。
- 百炼 API Key 仅管理员可配置，保存于数据库 `settings` 表，后台接口只返回脱敏尾号，不记录到测试快照或前端日志；模型参数、物种公共提示词与统一公共提示词修改均需管理员会话；C 端错误信息统一为通用文案，不暴露服务商、模型名或 Key 配置状态。
- 滑块验证码目标坐标只存在服务端；前端松手后调用单个校验接口 `POST /api/captcha/verify`，服务端判定位置并记录通过状态（同题最多 3 次尝试，180 秒有效，通过后仍保持一题一次），登录 / 注册 / 后台登录提交时只接收已验证 token 并立即消费，未验证或过期的 token 会被拒绝；验证码生成、校验与登录 / 注册均有频率限制。
- 积分兑换码使用 12 位随机码（约 60 bit 熵），兑换接口带频率限制；兑换在事务内锁定兑换码与用户积分行，一次性核销并写入不可篡改的积分流水；已兑换记录保留用户、时间与操作管理员。
- 桌面端下载链接仅管理员可管理；服务端限制版本号字符集与链接协议（仅 `http(s)://` 或站内 `/` 路径），公开接口只返回当前发布版本，草稿与历史版本不会暴露。
- 页面响应设置 `X-Content-Type-Options: nosniff`、`X-Frame-Options: SAMEORIGIN`、`Referrer-Policy: same-origin`。

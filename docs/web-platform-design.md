# Animapet 在线生成平台（Web Platform）详细设计

> 状态：**设计稿，未实现**
> 目标：让用户用**自己的宠物照片**在线生成动画动作，下载后在桌面程序里使用；网站同时提供 Mac / Windows 程序下载。
> 定位：本站是 [action-pack-design.md](./action-pack-design.md) 的**云端生成端**，产物即该文档定义的**动作包 zip**。
>
> **实现更新**：已按 [client-side-transcode-design.md](./client-side-transcode-design.md) 落地——服务端只做视频生成、循环裁切、抠像参数探测与打包（schema 2 视频动作包），不再执行 `keyout.sh` / `mkwebp.sh` / `repack_frames.py`；抠像、抽帧与逐帧 WebP 编码在桌面端导入时用内置 ffmpeg 完成。下文 §4 的 S3/S5 为历史设计描述。

---

## 1. 目标与范围

### 1.1 要做的

1. **账号**：邮箱注册 / 登录（邮箱验证）。
2. **积分**：只能通过**兑换码**获得；**10 积分 = 生成 1 次动作**。
3. **生成**：上传宠物**坐姿正面照** → 选动作 → AI 先出**绿幕参考图** → 用户确认 → 生成**动作视频** → 打包下载。
4. **下载**：网站提供桌面程序下载（macOS / Windows），程序**自带默认宠物形象 + 默认动作**。
5. **接入**：用户把生成的动作**导入桌面程序**，并可**设为默认动作**。
6. **部署**：Linux 服务器；高并发时**限流排队**，排队中用户可**取消且不扣积分**。

### 1.2 明确不做（本设计范围外）

- 不做在线支付直购积分（积分只走兑换码；后续可让兑换码对接支付）。
- 不做动作市场 / 用户间分享 / 社交。
- 不做用户自定义提示词（**动作来自固定目录**，见 §4.2，兼顾成本、质量与合规）。
- 不做生成产物的长期存储（有清理策略，见 §10.4）。

---

## 2. 总体架构

```text
                         ┌──────────────────────────────┐
   浏览器 / 桌面端  ─────▶ │  Nginx / Caddy（TLS、静态站、反代） │
                         └──────────────┬───────────────┘
                                        │
                     ┌──────────────────┴───────────────────┐
                     │        API 服务（FastAPI，无状态，可多副本）    │
                     │  auth / credits / pets / jobs / downloads │
                     └───┬───────────┬───────────┬───────────┬───┘
                         │           │           │           │
              ┌──────────▼──┐  ┌─────▼─────┐ ┌───▼────┐ ┌────▼─────────┐
              │ PostgreSQL  │  │  Redis    │ │ 对象存储 │ │ 邮件服务      │
              │ 账号/积分/任务 │  │ 队列/锁/限流│ │上传+产物 │ │ 验证码/通知   │
              └─────────────┘  └─────┬─────┘ └───┬────┘ └──────────────┘
                                     │ 出队       │ 读写
                            ┌────────▼────────────────────────┐
                            │   Worker 池（生成流水线，N 并发）    │
                            │  ① 参考图 ② 视频 ③ 抠像 ④ 循环裁切 ⑤ 转 WebP ⑥ 打包│
                            │  依赖：ffmpeg、bl/百炼 API 凭证      │
                            └────────────┬────────────────────┘
                                         │ 调用
                                  ┌──────▼───────┐
                                  │ 百炼 wan2.x   │
                                  │ image + video │
                                  └──────────────┘
```

**要点**

- API 层**无状态**，可水平扩容；真正的**稀缺资源是 Worker 的生成并发**（受百炼配额约束），因此限流排队发生在 Worker 侧（§6）。
- Worker 复刻现有本地流水线（`scripts/keyout.sh`、`scripts/loopcut.py`、`prompts/animations.json` 的提示词），只是把「素材」换成用户宠物。
- 生成产物 = **动作包 zip**，与桌面程序既有格式完全一致。

---

## 3. 用户主流程

```text
① 注册/登录（邮箱验证）
        │
② 兑换积分码  ──▶ 余额 ≥ 10
        │
③ 上传宠物照（坐姿正面照，页内给出示例与要求）
        │  校验：类型/尺寸/清晰度/内容安全
④ 选择动作（固定目录，如 露肚皮 / 吃东西 / 玩球 …）
        │  创建任务 → 冻结 10 积分 → 入队
⑤ 等待（显示队列位置/预估时间，可「取消排队」→ 释放积分）
        │
⑥ 参考图生成完成（绿幕→去背后按棋盘格预览）── 用户确认
        │  ├─ 不满意 → 有限次免费重生成参考图（见 §5.3）
        │  └─ 确认 → 点「继续生成动作」
⑦ 动作视频生成 + 抠像 + 循环裁切 + 打包
        │  成功 → 提交扣费（10 积分）
⑧ 下载动作包 zip
        │
⑨ 桌面程序「导入动作包」→ 出现在「切换动作」→ 可「设为默认」
```

**页面清单**

| 页面 | 作用 |
|---|---|
| 登录/注册 | 邮箱 + 密码，邮箱验证码 |
| 我的宠物 | 上传/管理宠物照（每只宠物一个档案） |
| 生成 | 选动作 → 提交 → 进度/队列 → 参考图确认 → 下载 |
| 任务记录 | 历史任务、状态、重新下载、失败重试 |
| 积分 | 余额、兑换码入口、流水 |
| 下载程序 | Mac / Windows 安装包 |
| 管理后台（可选） | 兑换码批次、用户、任务、失败排查 |

---

## 4. 生成流水线

### 4.1 单次任务的步骤（Worker 内）

```text
输入：user_photo, action_id

S1 参考图   bl image edit --image <user_photo> --prompt <action.referencePrompt>
            → 绿幕宠物姿态图（坐姿/具体动作起始姿态）
            → 去背预览（棋盘格）给用户确认
S2 动作视频  python3 scripts/gen_video.py <action_id>       # 直连图生视频 REST，显式 audio=false（无声档）
              model=wan2.6-i2v-flash  resolution=720P  duration=8  prompt_extend=true  watermark=false
              ※ 不用 bl video generate：其无 --audio 开关，wan2.6-i2v-flash 默认出有声（费用翻倍）
              ※ 不使用 --last-frame（见 §4.3）；首尾接缝改由 scripts/loopcut.py 挑选无缝窗口
S3 抠像     scripts/keyout.sh <raw.mp4> <base>          → hvc1 + alpha .mov（中间产物）
S4 循环裁切  scripts/loopcut.py <cut_src> --apply <cut>   → 无缝循环窗口
S5 转 WebP   scripts/mkwebp.sh <base>.mov <base>.webp     → 动画 WebP q30（动作包唯一最终载体）
S6 自检     帧差 / 接缝 / 主体不透明像素 校验，失败则重试一次
S7 打包     生成 pack.json（files.webp）→ zip → <pet_id>.pack.zip
```

**与现有资产的关系**

- 提示词、负面词、`globalStyle`、fps、分辨率**全部复用** `prompts/animations.json` 的既有定义，不另起一套。
- S3/S4 直接调用仓库里已验证的 `keyout.sh` / `loopcut.py`，保持本地与云端一致的画质与循环质量。

### 4.2 动作目录（`actions_catalog`）

- 来源：`prompts/animations.json` 的 `species.<x>.animations[]`，**上线时导入 DB 做种子数据**。
- 每条动作含：`id`、`species`、中文名、`referencePrompt`（出参考图）、`prompt`（出视频）、`duration`、`enabled`。
- **只暴露目录内的动作**，用户不能输入自由文本 → 成本可控、质量稳定、规避滥用。
- 动作与物种绑定（先做猫；狗后续按同结构扩展）。

### 4.3 质量红线（写进实现约束）

- **禁止 `--last-frame`**：会让末尾 1~2 帧硬闪跳（本平台已踩坑，见 `animations.json.loopTechnique`）。
- 循环无缝性以 `loopcut.py` 的数值指标为准（`seam ≤ 片段内最大相邻帧差`，且无 forced snap）。
- 输出统一 **720×720、30fps**，与桌面程序兼容。

---

## 5. 积分与兑换码

### 5.1 计费规则

- **10 积分 = 1 次动作生成**（含参考图 + 动作视频全流程）。
- 采用**冻结 / 提交 / 释放**模型，而非「先扣后退」，天然满足「取消不扣积分」：

```text
创建任务     → credit_hold(amount=10, status=held)        余额可用 = 余额 - 冻结
成功交付     → hold.status = committed（真正扣减）
失败(系统)   → hold.status = released（全额退回）
用户取消     → hold.status = released
```

- 余额 = `Σ credit_ledger.delta`；可用余额 = 余额 − 未决 hold 之和。所有变动**只追加**流水表，可审计。

### 5.2 兑换码

- 后台按**批次**生成（如一批 500 张、每张 10 积分、有效期 12 个月）。
- 每码可设 `max_uses`（默认 1 次）、`expires_at`；记录兑换人，防重复兑换。

### 5.3 参考图重试策略（**待确认，见 §14-Q1**）

- 推荐：**同一任务内参考图可免费重生成 N 次（如 3 次）**，因为出图成本远低于出视频；
- 超过 N 次仍不满意，用户可直接取消（释放积分）；**「10 积分 = 1 条交付的动作」** 保持不变。

---

## 6. 排队 / 限流 / 取消

### 6.1 容量瓶颈在哪

真正的瓶颈是**百炼的生成配额/QPS**与 **Worker 并发**，不是 Web 每秒请求数。因此：

- Worker 池固定并发 `C`（按百炼配额设，例如 C=4~8）。
- 超出 `C` 的任务进入 **Redis 队列**，按 FIFO 出队。
- 任务状态机：

```text
queued ──▶ running(ref) ──▶ awaiting_confirm ──▶ running(video) ──▶ packaging ──▶ done
   │            │                  │                   │
   └────────────┴──────────────────┴───────────────────┴──▶ canceled / failed
```

### 6.2 「大量用户访问」的判定与限流

| 层 | 手段 |
|---|---|
| 网关 | 静态资源 CDN；API 按 IP/账号 令牌桶（如 60 req/min） |
| 业务 | **每账号同时最多 1 个进行中任务**；创建任务前校验可用积分 |
| 队列 | 队列深度 / 预估等待时间超过阈值 → 页面切「排队模式」 |
| 入口 | 注册与验证码发送按 IP/邮箱频控，防刷号 |

- 页面通过 **SSE（推荐）/ 轮询** 实时显示：队列位置、预估等待、当前阶段。

### 6.3 取消规则

- **排队中取消**：立即出队、释放冻结积分 → **不消耗积分**（对齐需求）。
- **参考图阶段取消**：同上（尚未发生大额出视频调用）。
- **视频阶段开始后取消**（**待确认，见 §14-Q2**）：AI 调用已产生真实成本，建议**不退款**；是否允许「停止但仍扣费」按需决定。

---

## 7. 数据模型（PostgreSQL 主要表）

| 表 | 关键字段 | 说明 |
|---|---|---|
| `users` | id, email, email_verified, password_hash, status, created_at | 账号 |
| `credit_ledger` | id, user_id, delta, reason, ref_type, ref_id, created_at | 积分流水（只追加） |
| `credit_holds` | id, user_id, job_id, amount, status(held/committed/released) | 冻结单 |
| `redeem_codes` | code(PK), batch_id, credits, max_uses, used_count, expires_at, status | 兑换码 |
| `redeem_records` | id, code, user_id, redeemed_at | 兑换记录（防重） |
| `pets` | id, user_id, name, species, photo_path, photo_status, created_at | 宠物档案 |
| `actions_catalog` | id, species, name_zh, reference_prompt, prompt, duration, enabled | 动作目录（种子） |
| `jobs` | id, user_id, pet_id, action_id, status, stage, queue_seq, ref_path, out_pack_path, error, credits_held, created_at, started_at, finished_at | 生成任务 |
| `job_events` | id, job_id, type, payload(jsonb), created_at | 时间线/审计 |
| `admin_users` | id, username, password_hash, role | 后台账号（可选） |

索引建议：`jobs(user_id, status)`、`jobs(status, queue_seq)`、`redeem_codes(batch_id)`、`credit_ledger(user_id)`。

---

## 8. API 设计（REST，示意）

```text
# 认证
POST   /api/auth/register            {email, password}
POST   /api/auth/verify-email        {email, code}
POST   /api/auth/login               {email, password}
POST   /api/auth/logout
GET    /api/auth/me

# 积分
GET    /api/credits/balance          → {balance, held, available}
POST   /api/credits/redeem           {code}
GET    /api/credits/ledger

# 宠物
POST   /api/pets                     multipart(photo) → 校验+入库
GET    /api/pets
DELETE /api/pets/:id

# 动作目录
GET    /api/actions?species=cat

# 生成任务
POST   /api/jobs                     {pet_id, action_id} → 冻结积分+入队 → {job_id}
GET    /api/jobs                     ?status=
GET    /api/jobs/:id                 → {status, stage, queue_position, eta, ref_url, output_url}
POST   /api/jobs/:id/regenerate-ref  → 参考图重试（限次）
POST   /api/jobs/:id/confirm         → 进入视频阶段
POST   /api/jobs/:id/cancel          → 释放积分
GET    /api/jobs/:id/download        → 302 到签名下载 URL（动作包 zip）
GET    /api/jobs/:id/events          SSE：状态/队列位置实时推送

# 程序下载
GET    /api/downloads                → {mac_url, win_url, versions, checksums}
```

- 鉴权：登录态用 **HttpOnly Cookie（Session）** 或 JWT；下载用**短时效签名 URL**。
- 幂等：`POST /api/jobs` 带客户端幂等键，防重复建任务重复冻结。

---

## 9. 桌面程序集成

### 9.1 产物格式

- 网站产出的就是 [action-pack-design.md §3](./action-pack-design.md) 的**动作包 zip**。
- **打包粒度 = 每只宠物一个包**（`packId = pet_<id>`）：包内包含该宠物**已生成的全部动作**，并标记其中一条为默认。

```text
pet_1234.pack.zip
├── pack.json          # id=pet_1234, name="我的猫", species=cat
├── preview.png        # 可选
└── assets/
    ├── roll.webp
    ├── meal.webp
    └── ...
```

- `pack.json.actions[].trigger`：默认动作置 `idle`，其余置 `manual`。
- 载体统一为**动画 WebP q30**（`files.webp` 单键，见 action-pack-design §3）；mov 只是生成链的中间产物。

### 9.2 「导入」与「设为默认」的实现依赖

| 能力 | 依赖 | 现状 |
|---|---|---|
| 程序内「导入动作包…」 | action-pack-design **P2**（registry + 动态菜单 + `pack:import`） | **未实现**，是本平台落地的硬前置 |
| 「设为默认动作」 | P2 的 registry + 一条「设为默认」菜单项 | 未实现 |
| 跨平台播放 `.webp` | **P3**（动画 WebP 单载体，三平台 `<img>` 播放） | 未实现 |

> 因此本平台的**端到端闭环以上述 P2/P3 完成为前提**。在 P2 完成前，网站可以先只做「生成 + 下载 zip」，程序侧暂用「手动放入目录」的方式过渡（不推荐对外）。

### 9.3 「设为默认」放哪

- **推荐：放网站**——在「我的宠物」里选某条动作为默认，重新生成 `pack.json` 后让用户重下包。
- **可选：放程序内**——菜单「设为默认」写本地偏好，`trigger==="idle"` 的项可被本地覆盖，重启保持。
- 两者可共存；程序内改默认只影响本机，不改包内容。

---

## 10. 部署（Linux）

### 10.1 MVP 单机拓扑（Docker Compose）

```text
一台 Linux（建议 4C8G+，带独立数据盘）
├── caddy / nginx        :443   TLS + 静态站 + 反代
├── api                  (FastAPI, 1~2 副本, uvicorn/gunicorn)
├── worker               (N 并发生成，挂载 ffmpeg + bl/凭证)
├── postgres             :5432
├── redis                :6379
├── minio 或本地卷        产物/上传文件
└── 定时任务              清理过期文件、对账
```

### 10.2 技术选型建议

| 组件 | 选型 | 理由 |
|---|---|---|
| API / Worker | **Python + FastAPI** | 生成脚本（`loopcut.py`）、ffmpeg、bl 都是 Python/CLI，同一语言链路最省事 |
| 队列 | **Redis + RQ / Celery** | 长任务、可取消、可查状态；RQ 更轻 |
| DB | **PostgreSQL** | 事务（积分/冻结必须强一致） |
| 存储 | 本地卷起步，**MinIO/S3** 便于扩容 | 上传原图 + 产物 zip |
| 反代/证书 | **Caddy**（自动 HTTPS） | 省心 |
| 邮件 | 阿里云 DirectMail / SMTP | 验证码、完成通知 |

### 10.3 扩容路径

- API 无状态 → 直接加副本 → 反代后面挂多个。
- Worker 受**百炼配额**限制，加并发前先确认配额；`C` 可配置。
- 队列/DB/存储拆独立实例 → 再上 K8s。

### 10.4 存储与清理

- 上传原图：保留至宠物删除；产物 zip：默认保留 **30 天**（可重下），到期清理。
- 任务事件与积分流水：长期保留（审计）。

---

## 11. 安全与成本控制

| 风险 | 措施 |
|---|---|
| 刷号白嫖 | 邮箱验证；兑换码一次一用；注册/验证码按 IP 频控 |
| 单用户刷任务 | 每账号同时仅 1 个进行中任务；创建前校验可用积分 |
| 上传恶意文件 | MIME 嗅探 + 扩展名白名单 + 尺寸/像素上限 + 图片重编码 |
| 内容违规 | 上传与产物接入**内容安全审核**（阿里云内容安全 / 百炼审核）；不合规不生成 |
| 成本失控 | 动作目录固定、无自由提示词；每任务冻结积分；Worker 并发上限；失败自动重试 ≤1 次 |
| 下载盗链 | 短时效签名 URL |
| zip-slip | 打包与导入两侧都拒绝绝对路径/`..`（对齐 action-pack-design §8） |
| 版权 | 注册与上传页明确「须为本人拥有/有权使用的宠物照片」 |

---

## 12. 依赖与风险

| # | 项 | 影响 | 处置 |
|---|---|---|---|
| 1 | 程序端动作包导入（P2）未实现 | 闭环断在最后一步 | 优先排 P2；或先做过渡方案 |
| 2 | Windows/Linux 载体 | 无法上双平台 | 载体统一为动画 WebP q30（三平台 `<img>` 原生播放），生成链在 Linux 侧补 `mkwebp.sh` 一步即可 |
| 3 | 百炼配额 / 单价 | 决定并发上限与毛利 | 上线前压测配额；10 积分定价需覆盖单次成本 |
| 4 | 生成质量参差 | 用户不满/退款纠纷 | 引入参考图确认关卡 + 失败自动重试 + 有限次重生成 |
| 5 | 单机故障 | 全站不可用 | 数据盘/DB 备份；MVP 可接受，后续多机 |

---

## 13. 分阶段实施建议

| 阶段 | 内容 | 产出 |
|---|---|---|
| **W0** | 基建：账号 + 积分 + 兑换码 + DB，无生成 | 可注册、可兑换、可看余额 |
| **W1** | 上传 + 动作目录 + 参考图阶段 + 确认关卡 | 能出绿幕参考图并确认 |
| **W2** | 视频阶段 + 抠像 + 循环裁切 + 打包 + 下载 | 能下载动作包 zip |
| **W3** | 队列 / 限流 / 取消 / SSE 进度 / 管理后台 | 可承接并发、可运维 |
| **W4** | 程序端 P2（导入 + 设为默认）对接 | 端到端闭环 |
| **W5** | 跨平台载体（P3）+ Windows 安装包 | 双平台上线 |

> W0~W3 是网站侧；W4/W5 落在桌面程序侧，与 action-pack-design 的 P2/P3 是同一件事。

---

## 14. 待确认决策

| # | 问题 | 备选 | 建议 |
|---|---|---|---|
| Q1 | 参考图重试是否免费、几次 | 免费 N 次 / 每次都扣 | **免费 3 次** |
| Q2 | 视频阶段开始后取消是否退积分 | 退 / 不退 | **不退**（已产生成本） |
| Q3 | 一个账号几只宠物 | 单只 / 多只 | **多只**（档案列表） |
| Q4 | 兑换码怎么发 | 后台手工批次 / 对接支付 | 先**后台手工批次** |
| Q5 | 物种范围 | 仅猫 / 猫+狗 | 先**仅猫** |
| Q6 | 「设为默认」放哪 | 网站 / 程序内 / 都要 | **网站为主 + 程序内可选** |
| Q7 | 是否给新用户赠积分 | 赠 / 不赠 | 需求说「只能兑换」→ **不赠** |
| Q8 | 管理后台是否要 | 要 / 先不做 | **W3 做简化版** |
| Q9 | 产物保留期 | 7 / 30 / 永久 | **30 天** |
| Q10 | 单次动作成本预算 | — | 上线前据百炼实际单价校准 10 积分定价 |

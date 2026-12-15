# Animapet 动作工坊（uni-app 小程序）

用宠物照片生成桌面宠物动作的微信小程序。技术栈：**uni-app（Vue 3 + TS + Vite）** + **微信云开发（云函数 + 云数据库 + 云存储）**。

## 一、功能与流程

1. 首页展示动作示例（数据来自云数据库 `actions`，后台加提示词即可上新动作）
2. 选择动作 → 上传宠物照片
3. 生成参考图（绿幕图，按次消耗积分），不满意可重新生成
4. 确认后生成动作视频（消耗积分），后台完成任务后返回下载链接
5. 下载链接可复制，便于在 PC 端下载 `.pack.zip`
6. 积分来源：充值（1 元 = 10 积分）、每日签到（+1）、看激励视频广告（+2，每日上限 5 次）

**用户侧不展示绿幕图**：参考图在后台以绿幕生成并作为视频输入，抠像在后台完成。

## 二、积分定价（按现有 AI 接口成本测算）

| 项目 | 模型 | 单价 | 用量 | 成本 |
| --- | --- | --- | --- | --- |
| 参考图 | `wan2.6-image` | 0.20 元/张 | 1 张 | 0.20 元 |
| 动作视频 | `wan2.6-i2v-flash`（720P 无声） | 0.15 元/秒 | 8 秒 | 1.20 元 |
| **合计** | | | | **1.40 元** |

按 **30% 收益率**：售价 = 1.40 ÷ 0.70 = **2.00 元 = 20 积分**。

- 生成参考图：**1 积分**
- 生成完整动作：**20 积分**

> 说明：1 积分 = 0.1 元，低于参考图的实际成本 0.2 元/张，属于「引导体验」性质；主要利润来自动作生成。若需计入微信虚拟支付抽成，可将动作单价上浮至 25~30 积分。

## 三、目录结构

```
miniapp/
├─ src/
│  ├─ components/          # 通用组件（easycom：<nav-bar /> 等）
│  ├─ pages/               # 10 个页面
│  ├─ services/            # cloud.ts（云调用封装）/ api.ts（业务 API）/ ad.ts（激励视频）
│  ├─ store/               # user.ts（用户态）/ draft.ts（跨 tab 草稿）
│  ├─ mocks/               # 本地 mock（H5/预览用，与云函数同名同结构）
│  ├─ types/               # 全局类型
│  ├─ cloudfunctions/      # 云函数（部署目标）
│  ├─ static/tabbar/       # tabBar 图标
│  ├─ App.vue / pages.json / manifest.json / uni.scss
└─ vite.config.ts / tsconfig.json / package.json
```

## 四、本地运行

```bash
cd miniapp
npm install
npm run dev:h5          # 浏览器预览（自动走本地 mock，无需云环境）
npm run build:mp-weixin # 构建小程序产物到 dist/build/mp-weixin
npm run type-check
```

- 浏览器 / 其它平台：`services/cloud.ts` 自动降级为 `mocks/`，全流程可自测。
- 微信小程序：走真实云函数，需完成下面的云环境配置。

## 五、云开发配置

### 1. 基础配置

1. 在 `src/manifest.json` 的 `mp-weixin.appid` 填入小程序 AppID
2. 在 `src/services/cloud.ts` 的 `CLOUD_ENV` 填入云环境 ID
3. 在微信开发者工具中开通云开发，并把 `src/cloudfunctions` 下每个函数部署（右键「上传并部署：云端安装依赖」）

### 2. 云函数环境变量

| 变量 | 说明 |
| --- | --- |
| `DASHSCOPE_API_KEY` | 阿里云百炼（DashScope）API Key |
| `PACK_SERVICE_URL` | 抠像 / 循环裁切 / 打包服务地址（可选，见「已知限制」） |
| `ALLOW_MOCK_PAY` | 设为 `true` 时下单即到账，用于联调（**生产必须删除**） |

### 3. 云函数清单

| 函数 | 作用 |
| --- | --- |
| `login` | 静默登录，首次写入用户并赠送 3 积分 |
| `getUserInfo` | 用户信息（含签到 / 广告当日状态） |
| `getActions` | 动作目录（从 `actions` 读取，自动隐藏提示词） |
| `getCreditPlans` | 充值套餐 |
| `getCreditLedger` | 积分流水 |
| `signIn` | 每日签到（连续 7 天额外 +2） |
| `rewardAd` | 广告奖励（每日上限 5 次，每次 +2） |
| `createPayOrder` | 创建虚拟支付订单 |
| `confirmPayOrder` | 支付成功确认（幂等到账） |
| `createJob` | 创建生成任务 |
| `generateRef` | 生成参考图（扣费 → 调 `wan2.6-image` → 转存云存储） |
| `generateAction` | 生成动作（扣费 → 提交 `wan2.6-i2v-flash` 异步任务） |
| `getJobs` | 任务列表 / 单任务 |
| `jobWorker` | **定时触发（每分钟）**：轮询视频任务、打包、写回下载链接 |

### 4. 云数据库集合

| 集合 | 关键字段 |
| --- | --- |
| `users` | `_openid, nickname, avatar, credits, heldCredits, lastSignDate, signStreak, adRewardDate, adRewardCount, createdAt` |
| `ledger` | `_openid, type, delta, balance, title, createdAt` |
| `actions` | `species, name, desc, cover, preview, refCostCredits, costCredits, duration, tags, enabled, sort, prompt, referencePrompt` |
| `plans` | `priceYuan, credits, bonus, tag, hot, enabled, sort` |
| `jobs` | `_openid, actionId, actionName, species, status, progress, sourceImage, refImage, refPrompt, videoPrompt, duration, outputVideo, downloadUrl, downloadName, costCredits, taskId, error, createdAt, updatedAt` |
| `orders` | `_openid, planId, priceYuan, credits, status, outTradeNo, createdAt, paidAt` |

权限建议：`actions` / `plans` 设为「所有用户可读」；其余集合设为「仅管理端可读写」（只由云函数访问）。

### 5. 导入动作与套餐种子数据

`actions` 集合写入（`prompt` / `referencePrompt` 即后台提示词，前端不下发）：

```json
{
  "species": "cat",
  "name": "露肚皮",
  "desc": "翻身露出肚皮，慢慢打滚",
  "cover": "https://example.com/cover.png",
  "preview": "https://example.com/preview.png",
  "refCostCredits": 1,
  "costCredits": 20,
  "duration": 8,
  "tags": ["循环", "逗趣"],
  "enabled": true,
  "sort": 2,
  "referencePrompt": "宠物仰躺露肚皮，四肢蜷缩，纯绿色背景，四周至少 15% 绿边",
  "prompt": "四肢蜷缩着慢慢翻身露肚皮，中等幅度、匀速、缓慢持续的动作，首尾帧匹配，主体完整不出画"
}
```

`plans` 集合写入（示例）：

```json
{ "priceYuan": 10, "credits": 100, "bonus": 0, "enabled": true, "sort": 1 }
{ "priceYuan": 30, "credits": 300, "bonus": 30, "tag": "人气", "hot": true, "enabled": true, "sort": 2 }
{ "priceYuan": 68, "credits": 680, "bonus": 100, "tag": "超值", "enabled": true, "sort": 3 }
{ "priceYuan": 128, "credits": 1280, "bonus": 260, "tag": "最划算", "enabled": true, "sort": 4 }
```

> 提示词规范（沿用桌面宠物项目约定）：必须包含 `IDENTITY LOCK` / `ANATOMY LOCK`；循环动作需注明「首尾帧匹配、节奏平稳」；主体四周留 ≥15% 边距，避免肢体出画。

### 6. 微信虚拟支付接入

`createPayOrder` 已返回 `orderId` 与订单记录，`confirmPayOrder` 负责幂等到账。生产环境还需：

1. 在商户平台开通小程序虚拟支付，取得 `AppKey` 等凭证
2. 在 `createPayOrder` 中按官方文档生成 `signData` / `paySig`
3. 前端在 `pages/recharge/index.vue` 的 `doPay` 中调用 `wx.requestVirtualPayment`，成功后调用 `api.confirmPayOrder(orderId)`
4. 建议同时接入服务端回调做二次校验（不依赖客户端上报）

参考：<https://developers.weixin.qq.com/miniprogram/dev/platform-capabilities/business-capabilities/virtual-payment/person>

- 激励视频广告位：在 `src/services/ad.ts` 填入 `AD_UNIT_ID`
- 广告奖励逻辑在云函数 `rewardAd` 中带每日上限校验

## 六、已知限制

- **抠像 / 循环裁切 / 打包**：云函数无法执行 ffmpeg。`jobWorker` 通过 `PACK_SERVICE_URL` 调用外部服务完成「绿幕抠像 + 循环裁切 + 转动画 WebP + 生成 `.pack.zip`」，该服务可复用桌面宠物项目的 `scripts/keyout.sh`、`scripts/loopcut.py` 与 `scripts/mkwebp.sh`。未配置时，`jobWorker` 会先把原始视频转存到云存储并返回临时下载链接，保证流程闭环。
- **动作包格式**：`.pack.zip`（`pack.json` schema:1 + `assets/`），720×720、30fps，载体为**动画 WebP q30**（`files.webp` 单键），与桌面端 `pack:import` 兼容。
- **积分并发**：扣费用「条件更新 + 余额校验」保证原子性；如需强一致可改为云数据库事务。
- **下载链接有效期**：云存储临时链接默认有效期较短（`jobWorker` 中按 7 天申请），建议由打包服务返回长期可下载地址。

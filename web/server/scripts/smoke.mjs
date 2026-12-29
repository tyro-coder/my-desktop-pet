#!/usr/bin/env node
/**
 * 端到端冒烟测试（仅用于本地验证；会创建测试账号、消耗测试数据，请勿对生产库执行）。
 * 运行：node scripts/smoke.mjs   （需先启动 npm run dev 并完成 npm run db:seed）
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import sharp from 'sharp';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ROOT = path.resolve(__dirname, '..');
const WEB_ROOT = path.resolve(SERVER_ROOT, '..');
const BASE = process.env.SMOKE_BASE_URL || 'http://127.0.0.1:8787';
const ADMIN_USERNAME = process.env.ADMIN_USERNAME || 'kevin';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '26.11&23Admin';
const stamp = Date.now().toString(36);
const SMOKE_BAILIAN_KEY = 'sk-smoke-test-1234';
const SMOKE_TMP_DIR = '/private/var/folders/6s/0r72mtcj0_n2lzkxg4890t2w0000gn/T/opencode';

const seedOutput = JSON.parse(fs.readFileSync(path.join(SERVER_ROOT, 'seed-output.json'), 'utf8'));
let bootstrapInvite = seedOutput.bootstrapInviteCode;

const db = await mysql.createConnection({
  host: process.env.MYSQL_HOST || '127.0.0.1',
  port: Number(process.env.MYSQL_PORT || 3317),
  user: process.env.MYSQL_USER || 'animapet',
  password: process.env.MYSQL_PASSWORD || 'animapet_pass',
  database: process.env.MYSQL_DATABASE || 'animapet',
  timezone: 'Z',
});

/* ------------------------------ 模拟百炼服务 ------------------------------ */
/* 测试通过后台配置的 Base URL 指向本机模拟服务，验证后端确实按接口协议发起实际调用。 */
const mockDir = fs.mkdtempSync(path.join(SMOKE_TMP_DIR, 'animapet-smoke-'));
const mockImageBuffer = await sharp({
  create: { width: 512, height: 512, channels: 3, background: { r: 0, g: 255, b: 0 } },
})
  .composite([
    {
      input: Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><ellipse cx="256" cy="305" rx="118" ry="86" fill="#d98c4a"/><circle cx="256" cy="198" r="66" fill="#d98c4a"/><circle cx="231" cy="187" r="8" fill="#201a14"/><circle cx="281" cy="187" r="8" fill="#201a14"/><path d="M236 224 Q256 240 276 224" stroke="#201a14" stroke-width="5" fill="none" stroke-linecap="round"/></svg>',
      ),
      top: 0,
      left: 0,
    },
  ])
  .png()
  .toBuffer();
const mockTransparentImageBuffer = await sharp({
  create: { width: 1024, height: 1024, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
})
  .composite([
    {
      input: Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024"><ellipse cx="512" cy="620" rx="230" ry="170" fill="#d98c4a"/><circle cx="512" cy="390" r="128" fill="#d98c4a"/><circle cx="470" cy="372" r="16" fill="#2f6b55"/><circle cx="554" cy="372" r="16" fill="#2f6b55"/><path d="M480 430 Q512 456 544 430" stroke="#201a14" stroke-width="8" fill="none" stroke-linecap="round"/></svg>',
      ),
      top: 0,
      left: 0,
    },
  ])
  .png()
  .toBuffer();
const mockVideoPath = path.join(mockDir, 'mock-raw.mp4');
execFileSync('ffmpeg', [
  '-y',
  '-hide_banner',
  '-loglevel',
  'error',
  '-f',
  'lavfi',
  '-i',
  'color=c=0x00FF00:s=320x320:d=1.2:r=15',
  '-f',
  'lavfi',
  '-i',
  'sine=frequency=440:duration=1.2',
  '-vf',
  'drawbox=x=100:y=90:w=120:h=140:color=0xD98C4A:t=fill',
  '-c:v',
  'libx264',
  '-pix_fmt',
  'yuv420p',
  '-c:a',
  'aac',
  '-shortest',
  '-movflags',
  '+faststart',
  mockVideoPath,
]);
const mockVideoBuffer = fs.readFileSync(mockVideoPath);

const mockState = {
  imageRequests: [],
  videoRequests: [],
  taskPolls: 0,
  taskSeq: 0,
  cosObjects: new Map(),
  cosRequests: [],
};

function mockJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload));
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': body.length });
  res.end(body);
}

async function readRequestBuffer(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function readRequestBody(req) {
  return (await readRequestBuffer(req)).toString('utf8');
}

const mockServer = http.createServer(async (req, res) => {
  try {
    if (!req.url) return mockJson(res, 404, { code: 'NotFound', message: 'not found' });
    const url = new URL(req.url, 'http://127.0.0.1');
    const port = mockServer.address()?.port ?? 0;

    // 模拟腾讯云 COS：SDK 通过自定义 Endpoint 将对象读写到这里
    if (url.pathname.startsWith('/animapet/')) {
      const key = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
      mockState.cosRequests.push({ method: req.method, key, query: Object.fromEntries(url.searchParams.entries()) });
      if (req.method === 'PUT') {
        const body = await readRequestBuffer(req);
        const contentType = String(req.headers['content-type'] || 'application/octet-stream');
        mockState.cosObjects.set(key, { body, contentType });
        res.writeHead(200, { 'Content-Type': 'application/xml', ETag: '"mock-etag"' });
        res.end('');
        return;
      }
      if (req.method === 'GET' || req.method === 'HEAD') {
        const object = mockState.cosObjects.get(key);
        if (!object) {
          res.writeHead(404, { 'Content-Type': 'application/xml' });
          res.end('<Error><Code>NoSuchKey</Code><Message>not found</Message></Error>');
          return;
        }
        res.writeHead(200, {
          'Content-Type': object.contentType,
          'Content-Length': object.body.length,
          ETag: '"mock-etag"',
        });
        if (req.method === 'HEAD') res.end();
        else res.end(object.body);
        return;
      }
      if (req.method === 'DELETE') {
        mockState.cosObjects.delete(key);
        res.writeHead(200, { 'Content-Type': 'application/xml' });
        res.end('<DeleteResult></DeleteResult>');
        return;
      }
      return mockJson(res, 405, { code: 'MethodNotAllowed', message: 'method not allowed' });
    }
    if (req.method === 'GET' && url.pathname === '/assets/frame.png') {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': mockImageBuffer.length });
      res.end(mockImageBuffer);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/assets/frame-transparent.png') {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': mockTransparentImageBuffer.length });
      res.end(mockTransparentImageBuffer);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/assets/video.mp4') {
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': mockVideoBuffer.length });
      res.end(mockVideoBuffer);
      return;
    }
    if (req.method === 'GET' && url.pathname.startsWith('/api/v1/tasks/')) {
      if (req.headers.authorization !== `Bearer ${SMOKE_BAILIAN_KEY}`) {
        return mockJson(res, 401, { code: 'InvalidApiKey', message: 'bad authorization', request_id: 'mock-req' });
      }
      mockState.taskPolls += 1;
      const taskId = decodeURIComponent(url.pathname.split('/').pop() ?? '');
      return mockJson(res, 200, {
        request_id: 'mock-req',
        output: {
          task_id: taskId,
          task_status: 'SUCCEEDED',
          video_url: `http://127.0.0.1:${port}/assets/video.mp4`,
        },
      });
    }
    if (req.method === 'POST' && url.pathname === '/api/v1/services/aigc/multimodal-generation/generation') {
      if (req.headers.authorization !== `Bearer ${SMOKE_BAILIAN_KEY}`) {
        return mockJson(res, 401, { code: 'InvalidApiKey', message: 'bad authorization', request_id: 'mock-req' });
      }
      const body = JSON.parse(await readRequestBody(req));
      const content = body?.input?.messages?.[0]?.content ?? [];
      const text = content.find((item) => typeof item?.text === 'string')?.text ?? '';
      const image = content.find((item) => typeof item?.image === 'string')?.image ?? '';
      mockState.imageRequests.push({
        authorization: req.headers.authorization,
        model: body?.model,
        prompt: text,
        parameters: body?.parameters,
        hasImage: image.startsWith('data:image/'),
        imageLength: image.length,
      });
      const transparentModel = /^qwen-image-2\.1/i.test(String(body?.model ?? ''));
      return mockJson(res, 200, {
        request_id: 'mock-req',
        output: {
          choices: [
            {
              message: {
                content: [
                  {
                    image: `http://127.0.0.1:${port}/assets/${transparentModel ? 'frame-transparent' : 'frame'}.png`,
                  },
                ],
              },
            },
          ],
        },
      });
    }
    if (req.method === 'POST' && url.pathname === '/api/v1/services/aigc/video-generation/video-synthesis') {
      if (req.headers.authorization !== `Bearer ${SMOKE_BAILIAN_KEY}`) {
        return mockJson(res, 401, { code: 'InvalidApiKey', message: 'bad authorization', request_id: 'mock-req' });
      }
      const body = JSON.parse(await readRequestBody(req));
      mockState.taskSeq += 1;
      const taskId = `mock-task-${mockState.taskSeq}`;
      mockState.videoRequests.push({
        authorization: req.headers.authorization,
        asyncHeader: req.headers['x-dashscope-async'],
        taskId,
        model: body?.model,
        prompt: body?.input?.prompt,
        negativePrompt: body?.input?.negative_prompt,
        hasImage: typeof body?.input?.img_url === 'string' && body.input.img_url.startsWith('data:image/'),
        parameters: body?.parameters,
      });
      return mockJson(res, 200, {
        request_id: 'mock-req',
        output: { task_id: taskId, task_status: 'PENDING' },
      });
    }
    return mockJson(res, 404, { code: 'NotFound', message: 'not found' });
  } catch (error) {
    return mockJson(res, 500, { code: 'MockError', message: String(error) });
  }
});
const smokeMockPort = process.env.SMOKE_MOCK_PORT ? Number(process.env.SMOKE_MOCK_PORT) : 0;
await new Promise((resolve) => mockServer.listen(smokeMockPort, '127.0.0.1', resolve));
const mockPort = mockServer.address().port;
const mockBaseUrl = `http://127.0.0.1:${mockPort}`;

const results = [];
let failed = 0;

function check(name, condition, extra = '') {
  const ok = Boolean(condition);
  results.push({ name, ok, extra });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !extra ? '' : ` — ${extra}`}`);
}

class Client {
  constructor(label) {
    this.label = label;
    this.cookies = new Map();
  }

  cookieHeader() {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  async request(method, url, { body, formData, headers = {}, redirect = 'manual' } = {}) {
    const h = { ...headers };
    const cookie = this.cookieHeader();
    if (cookie) h.Cookie = cookie;
    let payload;
    if (formData) {
      payload = formData;
    } else if (body !== undefined) {
      h['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(`${BASE}${url}`, { method, headers: h, body: payload, redirect });
    const setCookies = res.headers.getSetCookie?.() ?? [];
    for (const raw of setCookies) {
      const [pair] = raw.split(';');
      const idx = pair.indexOf('=');
      const name = pair.slice(0, idx).trim();
      const value = pair.slice(idx + 1).trim();
      if (!value || /Expires=Thu, 01 Jan 1970/i.test(raw)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const type = res.headers.get('content-type') || '';
    let data = null;
    if (type.includes('application/json')) data = await res.json();
    else data = Buffer.from(await res.arrayBuffer());
    return { status: res.status, headers: res.headers, data, setCookies };
  }

  get(url, opts) {
    return this.request('GET', url, opts);
  }
  post(url, body, opts = {}) {
    return this.request('POST', url, { ...opts, body });
  }
  patch(url, body, opts = {}) {
    return this.request('PATCH', url, { ...opts, body });
  }
  put(url, body, opts = {}) {
    return this.request('PUT', url, { ...opts, body });
  }
  delete(url, opts) {
    return this.request('DELETE', url, opts);
  }
  async form(url, formData, opts = {}) {
    return this.request('POST', url, { ...opts, formData });
  }
}

async function getCaptcha(client) {
  const res = await client.get('/api/captcha');
  if (res.status !== 200) throw new Error(`captcha failed: ${res.status}`);
  const [rows] = await db.query('SELECT target_x FROM captchas WHERE id = ?', [res.data.token]);
  if (!rows[0]) throw new Error('captcha row missing');
  return { ...res.data, answerX: Number(rows[0].target_x) };
}

async function verifyCaptcha(client, captcha, x = captcha.answerX) {
  return client.post('/api/captcha/verify', { token: captcha.token, x });
}

async function getVerifiedCaptchaToken(client) {
  const captcha = await getCaptcha(client);
  const verified = await verifyCaptcha(client, captcha);
  if (verified.status !== 200 || verified.data.ok !== true) {
    throw new Error(`captcha verify failed: ${verified.status} ${JSON.stringify(verified.data)}`);
  }
  return captcha.token;
}

async function registerUser(username, password, inviteCode) {
  const client = new Client(username);
  const captchaToken = await getVerifiedCaptchaToken(client);
  const res = await client.post('/api/auth/register', {
    username,
    password,
    inviteCode,
    captchaToken,
  });
  return { client, res, captchaToken };
}

function makeImageBlob(filePath, type) {
  const buf = fs.readFileSync(filePath);
  return new Blob([buf], { type });
}

async function fetchUrl(url) {
  const res = await fetch(url);
  return {
    status: res.status,
    headers: res.headers,
    data: Buffer.from(await res.arrayBuffer()),
  };
}

async function fetchMedia(client, url) {
  const res = await client.get(url);
  if (res.status === 302) {
    const location = res.headers.get('location') || '';
    const media = await fetchUrl(location);
    return { ...media, redirected: true, location };
  }
  return {
    status: res.status,
    headers: res.headers,
    data: res.data,
    redirected: false,
    location: '',
  };
}

async function main() {
  /* ------------------------------ 基础与验证码 ------------------------------ */
  const anon = new Client('anon');
  const health = await anon.get('/api/health');
  check('health 返回 ok 且不暴露演示模式字段', health.status === 200 && health.data.ok === true && !('demoMode' in health.data) && !('demoVideoDelayMs' in health.data), JSON.stringify(health.data));

  const cap1 = await getCaptcha(anon);
  check('验证码包含主图/拼图块且不泄漏答案', cap1.bg.startsWith('data:image/jpeg;base64,') && cap1.piece.startsWith('data:image/png;base64,') && !('targetX' in cap1));

  const unauthed = await anon.get('/api/pets');
  check('未登录访问 /api/pets 返回 401', unauthed.status === 401 && unauthed.data.code === 'UNAUTHENTICATED');

  /* ------------------------------ 注册校验 ------------------------------- */
  {
    const badClient = new Client('bad');
    const badCap = await getCaptcha(badClient);
    const wrongX = badCap.answerX > 200 ? badCap.answerX - 90 : badCap.answerX + 90;
    const miss1 = await verifyCaptcha(badClient, badCap, wrongX);
    check(
      '错误滑块位置校验返回未通过并保留剩余次数',
      miss1.status === 200 && miss1.data.ok === false && miss1.data.reason === 'miss' && miss1.data.attemptsLeft === 2,
      JSON.stringify(miss1.data),
    );

    const unverified = await badClient.post('/api/auth/register', {
      username: `bad_${stamp}`,
      password: 'Password@123',
      inviteCode: bootstrapInvite,
      captchaToken: badCap.token,
    });
    check(
      '未通过滑块验证的 token 不能用于注册',
      unverified.status === 400 &&
        unverified.data.code === 'CAPTCHA_FAILED' &&
        /请先拖动滑块/.test(unverified.data.error || ''),
      JSON.stringify(unverified.data),
    );

    const miss2 = await verifyCaptcha(badClient, badCap, wrongX);
    const miss3 = await verifyCaptcha(badClient, badCap, wrongX);
    check(
      '同一题最多校验 3 次，用尽后作废',
      miss2.data.attemptsLeft === 1 && miss3.data.ok === false && miss3.data.attemptsLeft === 0,
      JSON.stringify(miss3.data),
    );
    const reuse = await verifyCaptcha(badClient, badCap, badCap.answerX);
    check(
      '已作废的验证码 token 不能再次校验',
      reuse.status === 200 && reuse.data.ok === false && reuse.data.reason === 'used',
      JSON.stringify(reuse.data),
    );
  }
  {
    const retryClient = new Client('retry');
    const retryCap = await getCaptcha(retryClient);
    const wrongX = retryCap.answerX > 200 ? retryCap.answerX - 90 : retryCap.answerX + 90;
    const miss = await verifyCaptcha(retryClient, retryCap, wrongX);
    const hit = await verifyCaptcha(retryClient, retryCap, retryCap.answerX);
    check(
      '同一题答错后仍可在剩余次数内校验通过',
      miss.status === 200 &&
        miss.data.ok === false &&
        miss.data.attemptsLeft === 2 &&
        hit.status === 200 &&
        hit.data.ok === true &&
        hit.data.expiresIn > 0,
      JSON.stringify(hit.data),
    );
    const firstUse = await retryClient.post('/api/auth/register', {
      username: `bad_${stamp}`,
      password: 'Password@123',
      inviteCode: 'AP-NOPE-0000',
      captchaToken: retryCap.token,
    });
    check(
      '已验证 token 提交注册时会被一次性消费',
      firstUse.status === 400 && firstUse.data.code === 'INVITE_INVALID',
      JSON.stringify(firstUse.data),
    );
    const reusedToken = await retryClient.post('/api/auth/register', {
      username: `bad_${stamp}`,
      password: 'Password@123',
      inviteCode: 'AP-NOPE-0000',
      captchaToken: retryCap.token,
    });
    check('已使用过的验证码 token 不能复用', reusedToken.status === 400 && reusedToken.data.code === 'CAPTCHA_FAILED');
  }

  /* ------------------------------ 用户 A 注册 ----------------------------- */
  const userA = `alice_${stamp}`;
  const password = 'Animapet@123';
  const regA = await registerUser(userA, password, bootstrapInvite);
  check('用户 A 用初始邀请码注册成功并获得 4 积分', regA.res.status === 201 && regA.res.data.user.credits === 4 && regA.res.data.config.signupCredits === 4 && regA.res.data.config.defaultFrameCredits === 4 && regA.res.data.config.defaultVideoCredits === 16 && !('demoMode' in regA.res.data.config) && !('demoVideoDelayMs' in regA.res.data.config), JSON.stringify(regA.res.data));
  const clientA = regA.client;
  const userIdA = regA.res.data.user.id;

  {
    // 初始邀请码已被使用，再注册应提示已使用
    const again = await registerUser(`carol_${stamp}`, password, bootstrapInvite);
    check('已使用的邀请码不能再次注册', again.res.status === 400 && again.res.data.code === 'INVITE_USED');
  }

  const meA = await clientA.get('/api/auth/me');
  check('/api/auth/me 返回 4 积分', meA.status === 200 && meA.data.user.credits === 4 && meA.data.user.username === userA);

  /* ------------------------------ 登录失败/验证码 --------------------------- */
  {
    const guest = new Client('guest');
    const cap = await getVerifiedCaptchaToken(guest);
    const wrongPwd = await guest.post('/api/auth/login', {
      username: userA,
      password: 'WrongPass@123',
      captchaToken: cap,
    });
    check('错误密码登录返回 401', wrongPwd.status === 401 && wrongPwd.data.code === 'INVALID_CREDENTIALS');

    const cap2 = await getVerifiedCaptchaToken(guest);
    const okLogin = await guest.post('/api/auth/login', {
      username: userA,
      password,
      captchaToken: cap2,
    });
    check('正确密码 + 验证码登录成功', okLogin.status === 200 && okLogin.data.user.username === userA);
  }

  /* ------------------------------ 管理后台登录与百炼测试配置 ---------------- */
  const admin = new Client('admin');
  {
    const adminToken = await getVerifiedCaptchaToken(admin);
    const login = await admin.post('/api/ops-7k3m/auth/login', {
      username: ADMIN_USERNAME,
      password: ADMIN_PASSWORD,
      captchaToken: adminToken,
    });
    check('管理员用验证码登录成功', login.status === 200 && login.data.admin.username === ADMIN_USERNAME, JSON.stringify(login.data));
  }
  const adminMe = await admin.get('/api/ops-7k3m/auth/me');
  check('管理员会话可用', adminMe.status === 200 && adminMe.data.admin.username === ADMIN_USERNAME);
  const adminNoAuth = await clientA.get('/api/ops-7k3m/overview');
  check('普通用户无法访问后台接口', adminNoAuth.status === 401 && adminNoAuth.data.code === 'ADMIN_UNAUTHENTICATED');

  const initialAiConfig = await admin.get('/api/ops-7k3m/ai-config');
  const savedMockConfig = await admin.put('/api/ops-7k3m/ai-config', {
    bailian: {
      baseUrl: mockBaseUrl,
      apiKey: SMOKE_BAILIAN_KEY,
      imageModel: 'qwen-image-2.1-turbo',
      videoModel: 'wan2.6-i2v-flash',
      resolution: '720P',
      durationSeconds: 6,
      audio: false,
      promptExtend: false,
      watermark: false,
    },
    prompts: initialAiConfig.data.prompts,
  });
  check(
    '后台保存百炼配置（模拟服务地址）并对 API Key 脱敏',
    savedMockConfig.status === 200 &&
      savedMockConfig.data.bailian.baseUrl === mockBaseUrl &&
      savedMockConfig.data.bailian.apiKeyConfigured === true &&
      savedMockConfig.data.bailian.apiKeyMasked === 'sk-****1234' &&
      !JSON.stringify(savedMockConfig.data).includes(SMOKE_BAILIAN_KEY),
    JSON.stringify(savedMockConfig.data),
  );

  /* ------------------------------ 动作与宠物 ------------------------------ */
  const actionsRes = await clientA.get('/api/actions?species=cat');
  const catActions = actionsRes.data.actions;
  check('获取猫动作 3 个且不含提示词', actionsRes.status === 200 && catActions.length === 3 && !('promptZh' in catActions[0]) && catActions.every((a) => a.species === 'cat'));
  const nest = catActions.find((a) => a.actionId === 'idle_day_nest');
  const roll = catActions.find((a) => a.actionId === 'click_roll_belly');
  const dogActions = (await clientA.get('/api/actions?species=dog')).data.actions;
  const dogNest = dogActions.find((a) => a.actionId === 'idle_day_nest');
  check('默认积分为首帧 4 / 视频 16', nest.frameCredits === 4 && nest.videoCredits === 16);

  const catPhoto = path.join(WEB_ROOT, 'client', 'public', 'demo', 'cat-source.jpg');
  const fd = new FormData();
  fd.append('name', '小橘');
  fd.append('species', 'cat');
  fd.append('image', makeImageBlob(catPhoto, 'image/jpeg'), 'cat.jpg');
  const petRes = await clientA.form('/api/pets', fd);
  check('上传参考图创建猫咪宠物成功', petRes.status === 201 && petRes.data.pet.species === 'cat' && petRes.data.pet.refImageUrl.startsWith('/media/object?key='), JSON.stringify(petRes.data));
  const petId = petRes.data.pet.id;

  const refImg = await fetchMedia(clientA, petRes.data.pet.refImageUrl);
  check(
    '登录用户可访问自己的参考图（image/jpeg）',
    refImg.status === 200 &&
      refImg.headers.get('content-type')?.includes('image/jpeg') &&
      refImg.data.length > 500 &&
      (!refImg.redirected || (refImg.location.startsWith(mockBaseUrl) && refImg.location.includes('/animapet/refs/') && refImg.location.includes('q-signature='))),
    `${refImg.status} ${refImg.data.length} ${refImg.location}`,
  );
  const refUnauth = await anon.get(petRes.data.pet.refImageUrl);
  check('未登录访问私有 /media 返回 401', refUnauth.status === 401);

  // 第二只宠物（狗）
  const dogPhoto = path.join(WEB_ROOT, 'client', 'public', 'demo', 'dog-source.jpg');
  const fd2 = new FormData();
  fd2.append('name', '旺财');
  fd2.append('species', 'dog');
  fd2.append('image', makeImageBlob(dogPhoto, 'image/jpeg'), 'dog.jpg');
  const pet2 = await clientA.form('/api/pets', fd2);
  check('可添加第二只宠物（狗）', pet2.status === 201 && pet2.data.pet.species === 'dog');
  const petDogId = pet2.data.pet.id;

  // 物种不匹配
  const mismatch = await clientA.post(`/api/pets/${petId}/frame`, { actionId: dogNest.id });
  check('物种不匹配的首帧生成被拒绝', mismatch.status === 400 && mismatch.data.code === 'SPECIES_MISMATCH');

  // 替换参考图
  {
    const fd3 = new FormData();
    fd3.append('image', makeImageBlob(dogPhoto, 'image/jpeg'), 'cat2.jpg');
    const replaced = await clientA.form(`/api/pets/${petDogId}/image`, fd3);
    check('可替换宠物参考图', replaced.status === 200 && replaced.data.pet.refImageUrl !== pet2.data.pet.refImageUrl);
  }

  // 无效文件
  {
    const badFd = new FormData();
    badFd.append('name', '坏图');
    badFd.append('species', 'cat');
    badFd.append('image', new Blob(['not an image'], { type: 'image/jpeg' }), 'bad.jpg');
    const badRes = await clientA.form('/api/pets', badFd);
    check('损坏图片被拒绝', badRes.status === 400 && badRes.data.code === 'IMAGE_INVALID');
  }

  /* ------------------------------ 首帧扣费 ------------------------------- */
  const frameRes = await clientA.post(`/api/pets/${petId}/frame`, { actionId: nest.id });
  check('生成首帧扣 4 积分，余额归零', frameRes.status === 201 && frameRes.data.frame.creditsCost === 4 && frameRes.data.credits === 0, JSON.stringify(frameRes.data));
  const frameId = frameRes.data.frame.id;
  const imageReq = mockState.imageRequests.at(-1);
  check(
    '首帧实际调用百炼图生图并携带后台 Key 与拼接后的中文提示词',
    Boolean(imageReq) &&
      imageReq.authorization === `Bearer ${SMOKE_BAILIAN_KEY}` &&
      imageReq.model === 'qwen-image-2.1-turbo' &&
      imageReq.hasImage &&
      imageReq.imageLength > 1000 &&
      imageReq.prompt.includes('【透明背景输出要求】') &&
      imageReq.prompt.includes('透明背景') &&
      !imageReq.prompt.includes('纯绿色绿幕') &&
      imageReq.prompt.includes('【物种主体约束】') &&
      imageReq.prompt.includes('【物种首帧规范】') &&
      imageReq.prompt.includes('猫') &&
      imageReq.prompt.includes('【动作专属提示词】') &&
      !imageReq.prompt.includes('【统一视频公共约束】') &&
      !imageReq.prompt.includes('【物种视频约束】') &&
      imageReq.prompt.includes('玩具球') &&
      !/[A-Za-z]/.test(imageReq.prompt) &&
      !('enable_interleave' in (imageReq.parameters ?? {})) &&
      imageReq.parameters?.size === '1024*1024' &&
      imageReq.parameters?.prompt_extend === false &&
      imageReq.parameters?.watermark === false,
    JSON.stringify(imageReq),
  );
  const frameImg = await fetchMedia(clientA, frameRes.data.frame.imageUrl);
  check(
    '生成的首帧透明 PNG 可访问（COS 签名地址或本地回退）',
    frameImg.status === 200 &&
      frameImg.headers.get('content-type')?.includes('image/png') &&
      frameImg.data.length > 500 &&
      (!frameImg.redirected || (frameImg.location.startsWith(mockBaseUrl) && frameImg.location.includes('/animapet/frames/'))),
    `${frameImg.status} ${frameImg.data?.length} ${frameImg.location}`,
  );
  {
    const frameRaw = await sharp(frameImg.data).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const fw = frameRaw.info.width;
    const fh = frameRaw.info.height;
    const cornerAlpha = frameRaw.data[3];
    let maxAlpha = 0;
    for (let i = 3; i < frameRaw.data.length; i += 4) {
      if (frameRaw.data[i] > maxAlpha) maxAlpha = frameRaw.data[i];
    }
    check(
      '首帧使用图像模型原生透明通道（四角透明、主体不透明，无需绿幕抠像）',
      fw === 720 &&
        fh === 720 &&
        cornerAlpha === 0 &&
        maxAlpha >= 250,
      `${fw}x${fh} corner=${cornerAlpha} max=${maxAlpha}`,
    );
  }

  const cheap = await clientA.post(`/api/pets/${petId}/frame`, { actionId: nest.id });
  check('积分不足时生成首帧返回 402', cheap.status === 402 && cheap.data.code === 'INSUFFICIENT_CREDITS' && cheap.data.details?.required === 4);

  /* ------------------------------ 后台调分 --------------------------------- */
  const adjust = await admin.post(`/api/ops-7k3m/users/${userIdA}/credits`, { delta: 30, reason: '冒烟测试补分' });
  check('管理员为用户加分 30 成功', adjust.status === 200 && adjust.data.user.credits === 30, JSON.stringify(adjust.data));
  const adjustNeg = await admin.post(`/api/ops-7k3m/users/${userIdA}/credits`, { delta: -31, reason: '超额扣分' });
  check('管理员扣分不能使余额为负', adjustNeg.status === 409 && adjustNeg.data.code === 'INSUFFICIENT_BALANCE');

  /* ------------------------------ 视频生成与预览 --------------------------- */
  const videoRes = await clientA.post(`/api/pets/${petId}/video`, { actionId: nest.id, frameId });
  check('生成视频扣 16 积分，初始为 processing', videoRes.status === 201 && videoRes.data.video.status === 'processing' && videoRes.data.credits === 14 && videoRes.data.video.previewUrl === null, JSON.stringify(videoRes.data));
  const videoId = videoRes.data.video.id;

  const dupVideo = await clientA.post(`/api/pets/${petId}/video`, { actionId: nest.id, frameId });
  check('同一帧不能重复生成视频', dupVideo.status === 409 && dupVideo.data.code === 'VIDEO_EXISTS');

  const previewEarly = await clientA.get(`/api/videos/${videoId}/preview`);
  check('processing 阶段预览返回 409', previewEarly.status === 409 && previewEarly.data.code === 'VIDEO_NOT_READY');

  const poll1 = await clientA.get(`/api/videos/${videoId}`);
  check('视频查询返回进度', poll1.status === 200 && typeof poll1.data.video.progress === 'number');

  let poll2 = null;
  for (let i = 0; i < 80; i += 1) {
    await new Promise((r) => setTimeout(r, 500));
    const pr = await clientA.get(`/api/videos/${videoId}`);
    if (pr.data.video.status !== 'processing') {
      poll2 = pr;
      break;
    }
  }
  check(
    '百炼视频任务完成后变为 ready 并返回站内预览与 .pet 地址',
    poll2?.data.video.status === 'ready' &&
      poll2.data.video.progress === 100 &&
      poll2.data.video.previewUrl === `/api/videos/${videoId}/preview` &&
      poll2.data.video.petUrl === `/api/videos/${videoId}/pet` &&
      poll2.data.video.durationMs > 0,
    JSON.stringify(poll2?.data?.video ?? poll2?.data),
  );

  const videoReq = mockState.videoRequests.at(-1);
  check(
    '动作视频实际调用百炼图生视频并携带首帧、负面词与无音频参数',
    Boolean(videoReq) &&
      videoReq.authorization === `Bearer ${SMOKE_BAILIAN_KEY}` &&
      videoReq.asyncHeader === 'enable' &&
      videoReq.model === 'wan2.6-i2v-flash' &&
      videoReq.hasImage &&
      videoReq.prompt.includes('【物种视频约束】') &&
      videoReq.prompt.includes('【统一视频公共约束】') &&
      videoReq.prompt.includes('【动作专属提示词】') &&
      videoReq.prompt.includes('首帧') &&
      videoReq.prompt.includes('末帧') &&
      videoReq.prompt.includes('音频') &&
      !videoReq.prompt.includes('【物种主体约束】') &&
      videoReq.prompt.includes('玩具球') &&
      videoReq.negativePrompt.includes('镜头移动') &&
      videoReq.parameters?.resolution === '720P' &&
      videoReq.parameters?.duration === 6 &&
      videoReq.parameters?.audio === false &&
      videoReq.parameters?.prompt_extend === false &&
      videoReq.parameters?.watermark === false,
    JSON.stringify(videoReq),
  );
  check('后台已轮询百炼视频任务状态', mockState.taskPolls >= 1, String(mockState.taskPolls));

  const preview = await fetchMedia(clientA, `/api/videos/${videoId}/preview`);
  check(
    '预览为后台实际生成并转码的透明 WebM（非内置样例素材）',
    preview.status === 200 &&
      (preview.headers.get('content-type') || '').includes('video/webm') &&
      preview.data.length > 1000 &&
      preview.data[0] === 0x1a &&
      preview.data[1] === 0x45 &&
      preview.data[2] === 0xdf &&
      preview.data[3] === 0xa3 &&
      Buffer.compare(preview.data, fs.readFileSync(path.join(WEB_ROOT, 'client', 'public', 'demo', 'cat-nest.webm'))) !== 0 &&
      (preview.redirected
        ? preview.location.startsWith(mockBaseUrl) &&
          preview.location.includes('/animapet/videos/') &&
          decodeURIComponent(preview.location).includes('response-content-disposition=inline') &&
          !decodeURIComponent(preview.location).includes('attachment')
        : (preview.headers.get('content-disposition') || '') === 'inline' &&
          (preview.headers.get('cache-control') || '').includes('no-store')),
    `${preview.status} ${preview.data?.length} ${preview.location}`,
  );
  const previewAnon = await anon.get(`/api/videos/${videoId}/preview`);
  check('未登录不能预览视频', previewAnon.status === 401);

  /* ------------------------------ .pet 打包下载 --------------------------- */
  const petZip = await clientA.get(`/api/videos/${videoId}/pet`);
  const disposition = petZip.headers.get('content-disposition') || '';
  check('.pet 下载返回 application/zip + attachment', petZip.status === 200 && petZip.headers.get('content-type') === 'application/zip' && disposition.includes('attachment') && disposition.includes('filename='), disposition);
  const zipPath = path.join('/private/var/folders/6s/0r72mtcj0_n2lzkxg4890t2w0000gn/T/opencode', `smoke-${stamp}.pet`);
  fs.writeFileSync(zipPath, petZip.data);
  check('.pet 是合法 zip（PK 头）', petZip.data[0] === 0x50 && petZip.data[1] === 0x4b);
  const manifest = JSON.parse(execFileSync('unzip', ['-p', zipPath, 'action.json'], { encoding: 'utf8' }));
  const petExtractDir = path.join(SMOKE_TMP_DIR, `smoke-pet-${stamp}`);
  fs.mkdirSync(petExtractDir, { recursive: true });
  execFileSync('unzip', ['-o', zipPath, 'video.mp4', '-d', petExtractDir], { stdio: 'ignore' });
  const petProbe = JSON.parse(
    execFileSync(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'stream=codec_type,width,height', '-of', 'json', path.join(petExtractDir, 'video.mp4')],
      { encoding: 'utf8' },
    ),
  );
  fs.rmSync(petExtractDir, { recursive: true, force: true });
  check(
    '.pet 内 action.json 与 960×960 无音轨绿幕 video.mp4 来自实际生成',
    manifest.schema === 3 &&
      manifest.id === 'cat_idle_day_nest' &&
      manifest.name === '小橘-玩球' &&
      manifest.species === 'cat' &&
      manifest.video?.width === 960 &&
      manifest.video?.height === 960 &&
      manifest.video?.durationMs > 0 &&
      petProbe.streams?.length === 1 &&
      petProbe.streams[0].codec_type === 'video' &&
      petProbe.streams[0].width === 960 &&
      petProbe.streams[0].height === 960,
    JSON.stringify({ manifest, streams: petProbe.streams }),
  );
  const petLink = await clientA.get(`/api/videos/${videoId}/pet-link`);
  const petLinkUrl = petLink.data?.url || '';
  const petLinkIsCos = petLinkUrl.startsWith('http');
  check(
    '.pet 下载链接返回可用地址（COS 签名直链或本地兼容地址）',
    petLink.status === 200 &&
      (petLinkIsCos
        ? petLinkUrl.startsWith(mockBaseUrl) &&
          petLinkUrl.includes('/animapet/packs/') &&
          decodeURIComponent(petLinkUrl).includes('response-content-disposition=attachment') &&
          decodeURIComponent(petLinkUrl).includes('filename=')
        : petLinkUrl === `/api/videos/${videoId}/pet`) &&
      typeof petLink.data?.filename === 'string' &&
      petLink.data.filename.endsWith('.pet'),
    JSON.stringify(petLink.data),
  );
  const petDirect = petLinkIsCos ? await fetchUrl(petLinkUrl) : await clientA.get(petLinkUrl);
  check(
    '通过 .pet 下载地址可获取完整 .pet 动作包',
    petDirect.status === 200 && Buffer.compare(petDirect.data, petZip.data) === 0,
    `${petDirect.status} ${petDirect.data?.length}`,
  );
  if (mockState.cosObjects.size > 0) {
    const cosKeys = [...mockState.cosObjects.keys()];
    check(
      'COS 模式：参考图 / 首帧源图与透明首帧 / 预览视频 / 绿幕视频 / .pet 均写入 COS',
      cosKeys.some((k) => /^animapet\/refs\/.*\.jpg$/.test(k)) &&
        cosKeys.some((k) => /^animapet\/frames\/.*-source\.png$/.test(k)) &&
        cosKeys.some((k) => /^animapet\/frames\/[0-9a-f-]+\.png$/.test(k)) &&
        cosKeys.some((k) => /^animapet\/videos\/.*\.webm$/.test(k)) &&
        cosKeys.some((k) => /^animapet\/videos\/.*\.mp4$/.test(k)) &&
        cosKeys.some((k) => /^animapet\/packs\/.*\.pet$/.test(k)),
      JSON.stringify(cosKeys),
    );
  }
  console.log(`      .pet 保存于：${zipPath}`);

  const resultsRes = await clientA.get(`/api/pets/${petId}/results?actionId=${nest.id}`);
  check('results 返回最新首帧、对应视频与已生成动作包', resultsRes.status === 200 && resultsRes.data.frame?.id === frameId && resultsRes.data.video?.id === videoId && resultsRes.data.video?.status === 'ready' && resultsRes.data.completedVideo?.id === videoId && resultsRes.data.completedVideo?.status === 'ready');

  /* ------------------------------ 邀请码 ------------------------------- */
  const inv1 = await clientA.post('/api/invites');
  const inv2 = await clientA.post('/api/invites');
  const inv3 = await clientA.post('/api/invites');
  const inv4 = await clientA.post('/api/invites');
  check('每人生成 3 个邀请码成功，第 4 个返回 409', inv1.status === 201 && inv2.status === 201 && inv3.status === 201 && inv4.status === 409 && inv4.data.code === 'INVITE_QUOTA');
  const inviteCode = inv1.data.code?.code;

  const beforeInviter = (await clientA.get('/api/auth/me')).data.user.credits;
  const regB = await registerUser(`bob_${stamp}`, password, inviteCode);
  check('用户 B 用 A 的邀请码注册成功（4 积分）', regB.res.status === 201 && regB.res.data.user?.credits === 4, JSON.stringify(regB.res.data));
  const afterInviter = (await clientA.get('/api/auth/me')).data.user.credits;
  check('邀请人 A 获得 6 积分奖励', afterInviter === beforeInviter + 6, `${beforeInviter} -> ${afterInviter}`);

  const invList = await clientA.get('/api/invites');
  check('邀请码列表显示已使用状态', invList.status === 200 && invList.data.quota === 3 && invList.data.usedQuota === 3 && invList.data.codes.some((c) => c.code === inviteCode && c.status === 'used' && c.usedBy === `bob_${stamp}`));

  const ledger = await clientA.get('/api/me/ledger');
  check('积分流水包含注册/首帧/视频/邀请/管理调整', ['signup', 'frame', 'video', 'invite_reward', 'admin_adjust'].every((t) => ledger.data.ledger.some((l) => l.type === t)) && ledger.data.credits === afterInviter, JSON.stringify(ledger.data.ledger.map((l) => l.type)));

  /* ------------------------------ 兑换码充值 ------------------------------ */
  {
    const draftBatch = await admin.post('/api/ops-7k3m/redeem-codes', {
      credits: 7,
      count: 2,
      batch: '冒烟草稿',
      publish: false,
    });
    check(
      '后台生成草稿兑换码成功',
      draftBatch.status === 201 &&
        draftBatch.data.codes.length === 2 &&
        draftBatch.data.codes.every((c) => c.status === 'draft' && c.publishedAt === null && c.credits === 7),
      JSON.stringify(draftBatch.data),
    );

    const pubBatch = await admin.post('/api/ops-7k3m/redeem-codes', {
      credits: 12,
      count: 2,
      batch: '冒烟活动',
      publish: true,
    });
    check(
      '后台生成并发布兑换码成功',
      pubBatch.status === 201 &&
        pubBatch.data.codes.length === 2 &&
        pubBatch.data.codes.every((c) => c.status === 'published' && c.publishedAt && c.credits === 12),
      JSON.stringify(pubBatch.data),
    );

    const draftCode = draftBatch.data.codes[0];
    const pubCode = pubBatch.data.codes[0];
    const pubCode2 = pubBatch.data.codes[1];

    const unavailable = await clientA.post('/api/redeem', { code: draftCode.code });
    check(
      '未发布的兑换码不可兑换',
      unavailable.status === 400 && unavailable.data.code === 'REDEEM_UNAVAILABLE',
      JSON.stringify(unavailable.data),
    );

    const invalid = await regB.client.post('/api/redeem', { code: 'RC-AAAA-BBBB-CCCC' });
    check('无效兑换码被拒绝', invalid.status === 400 && invalid.data.code === 'REDEEM_INVALID', JSON.stringify(invalid.data));

    const beforeB = (await regB.client.get('/api/auth/me')).data.user.credits;
    const redeemed = await regB.client.post('/api/redeem', { code: pubCode.code.toLowerCase() });
    const afterMeB = await regB.client.get('/api/auth/me');
    const ledgerB = await regB.client.get('/api/me/ledger');
    check(
      '用户兑换已发布兑换码成功并即时到账',
      redeemed.status === 200 &&
        redeemed.data.ok === true &&
        redeemed.data.credits === beforeB + 12 &&
        afterMeB.data.user.credits === beforeB + 12,
      JSON.stringify(redeemed.data),
    );
    check(
      '兑换记录写入积分流水',
      ledgerB.data.ledger.some(
        (l) =>
          l.type === 'redeem' && l.delta === 12 && l.balanceAfter === beforeB + 12 && l.reason.includes(pubCode.code),
      ),
      JSON.stringify(ledgerB.data.ledger.slice(0, 3)),
    );

    const reuse = await clientA.post('/api/redeem', { code: pubCode.code });
    check('同一兑换码不能重复兑换', reuse.status === 409 && reuse.data.code === 'REDEEM_USED', JSON.stringify(reuse.data));

    const listAdmin = await admin.get('/api/ops-7k3m/redeem-codes');
    const usedItem = listAdmin.data.items?.find((i) => i.code === pubCode.code);
    check(
      '后台兑换码列表记录兑换用户与时间',
      listAdmin.status === 200 &&
        usedItem?.state === 'used' &&
        usedItem.used === true &&
        usedItem.usedBy === `bob_${stamp}` &&
        typeof usedItem.usedAt === 'string' &&
        listAdmin.data.summary.used >= 1 &&
        listAdmin.data.summary.available >= 1 &&
        listAdmin.data.summary.draft >= 2,
      JSON.stringify(usedItem),
    );

    const lockUsed = await admin.patch(`/api/ops-7k3m/redeem-codes/${pubCode.id}/publish`, { published: false });
    check(
      '已兑换的兑换码不能修改发布状态',
      lockUsed.status === 409 && lockUsed.data.code === 'REDEEM_CODE_USED',
      JSON.stringify(lockUsed.data),
    );

    const publishOne = await admin.patch(`/api/ops-7k3m/redeem-codes/${draftCode.id}/publish`, { published: true });
    check(
      '后台可发布单个草稿兑换码',
      publishOne.status === 200 && publishOne.data.status === 'published' && Boolean(publishOne.data.publishedAt),
      JSON.stringify(publishOne.data),
    );
    const redeemTwo = await regB.client.post('/api/redeem', { code: draftCode.code });
    check(
      '发布后可被用户兑换（第二枚）',
      redeemTwo.status === 200 &&
        redeemTwo.data.redeem.credits === 7 &&
        redeemTwo.data.credits === beforeB + 19,
      JSON.stringify(redeemTwo.data),
    );

    const publishAll = await admin.post('/api/ops-7k3m/redeem-codes/publish-all');
    check(
      '后台可一键发布全部草稿兑换码',
      publishAll.status === 200 && publishAll.data.published === 1,
      JSON.stringify(publishAll.data),
    );

    const unpublish = await admin.patch(`/api/ops-7k3m/redeem-codes/${pubCode2.id}/publish`, { published: false });
    check('后台可下架未兑换的已发布兑换码', unpublish.status === 200 && unpublish.data.status === 'draft');
    const blocked = await regB.client.post('/api/redeem', { code: pubCode2.code });
    check('下架后的兑换码不可兑换', blocked.status === 400 && blocked.data.code === 'REDEEM_UNAVAILABLE');
  }

  // 越权访问
  const otherPet = await regB.client.get(`/api/pets/${petId}/results?actionId=${nest.id}`);
  check('用户 B 无法读取 A 的宠物作品', otherPet.status === 404);
  const otherPreview = await regB.client.get(`/api/videos/${videoId}/preview`);
  check('用户 B 无法预览 A 的视频', otherPreview.status === 404);
  const otherPetPatch = await regB.client.patch(`/api/pets/${petId}`, { name: '篡改' });
  check('用户 B 无法改名 A 的宠物', otherPetPatch.status === 404);

  /* ------------------------------ 百炼与公共提示词 ------------------------ */
  const aiConfig = initialAiConfig;
  {
    const prompts = aiConfig.data.prompts ?? {};
    const promptValues = Object.values(prompts).filter((v) => typeof v === 'string');
    check(
      '后台可读取百炼默认配置与公共提示词',
      aiConfig.status === 200 &&
        aiConfig.data.bailian.baseUrl === 'https://dashscope.aliyuncs.com' &&
        aiConfig.data.bailian.imageModel === 'qwen-image-2.1-turbo' &&
        aiConfig.data.bailian.videoModel === 'wan2.6-i2v-flash' &&
        aiConfig.data.bailian.resolution === '720P' &&
        aiConfig.data.bailian.durationSeconds === 6 &&
        aiConfig.data.bailian.audio === false &&
        aiConfig.data.bailian.promptExtend === false &&
        aiConfig.data.bailian.watermark === false &&
        aiConfig.data.bailian.apiKeyConfigured === false &&
        promptValues.length === 2 &&
        promptValues.every((v) => v.length > 20 && !/[A-Za-z]/.test(v)),
      JSON.stringify(aiConfig.data),
    );
    check(
      '统一公共提示词包含固定机位、首尾帧一致、无缝循环与无音频约束',
      [prompts.video, prompts.negative].every((v) => typeof v === 'string' && v.length > 20) &&
        typeof prompts.subject === 'undefined' &&
        typeof prompts.frame === 'undefined' &&
        prompts.video.includes('固定机位') &&
        prompts.video.includes('首帧') &&
        prompts.video.includes('末帧') &&
        prompts.video.includes('无缝循环') &&
        prompts.video.includes('音频') &&
        prompts.negative.includes('镜头移动'),
      JSON.stringify(prompts),
    );

    const basePayload = {
      baseUrl: mockBaseUrl,
      imageModel: 'qwen-image-2.1-turbo',
      videoModel: 'wan2.6-i2v-flash',
      resolution: '720P',
      durationSeconds: 6,
      audio: false,
      promptExtend: false,
      watermark: false,
    };
    const saved = await admin.put('/api/ops-7k3m/ai-config', {
      bailian: { ...basePayload, apiKey: SMOKE_BAILIAN_KEY, clearApiKey: false },
      prompts,
    });
    check(
      '后台保存百炼配置并对 API Key 脱敏',
      saved.status === 200 &&
        saved.data.bailian.baseUrl === mockBaseUrl &&
        saved.data.bailian.apiKeyConfigured === true &&
        saved.data.bailian.apiKeyMasked === 'sk-****1234' &&
        !JSON.stringify(saved.data).includes(SMOKE_BAILIAN_KEY),
      JSON.stringify(saved.data),
    );
    const reread = await admin.get('/api/ops-7k3m/ai-config');
    check(
      'API Key 明文不会通过后台接口返回',
      reread.status === 200 &&
        reread.data.bailian.apiKeyConfigured === true &&
        reread.data.bailian.apiKeyMasked === 'sk-****1234' &&
        !JSON.stringify(reread.data).includes(SMOKE_BAILIAN_KEY),
      JSON.stringify(reread.data),
    );

    const englishCommon = await admin.put('/api/ops-7k3m/ai-config', {
      bailian: { ...basePayload, apiKey: '', clearApiKey: false },
      prompts: { ...prompts, video: 'Keep the pet identity from the reference image' },
    });
    check(
      '统一公共提示词仅允许中文（拒绝英文字母）',
      englishCommon.status === 400 && englishCommon.data.code === 'VALIDATION',
      JSON.stringify(englishCommon.data),
    );

    const englishAction = await admin.post('/api/ops-7k3m/actions', {
      species: 'cat',
      actionId: `smoke_en_${stamp}`,
      name: '英文提示词',
      promptZh: 'The cat yawns widely.',
      triggerKey: 'idle',
      frameCredits: 2,
      videoCredits: 18,
      status: 'draft',
    });
    check(
      '动作提示词仅允许中文（拒绝英文字母）',
      englishAction.status === 400 && englishAction.data.code === 'VALIDATION',
      JSON.stringify(englishAction.data),
    );
  }

  /* ------------------------------ 后台物种管理 ---------------------------- */
  {
    const speciesList = await admin.get('/api/ops-7k3m/species');
    const catSpecies = speciesList.data.items.find((s) => s.key === 'cat');
    const dogSpecies = speciesList.data.items.find((s) => s.key === 'dog');
    check(
      '后台物种列表包含默认猫 / 狗及各自的物种公共提示词',
      speciesList.status === 200 &&
        catSpecies?.label === '猫' &&
        dogSpecies?.label === '狗' &&
        [catSpecies, dogSpecies].every(
          (s) =>
            typeof s?.subjectPrompt === 'string' &&
            s.subjectPrompt.includes(s.label) &&
            s.subjectPrompt.includes('图生图') &&
            s.subjectPrompt.includes('牵引绳') &&
            typeof s?.framePrompt === 'string' &&
            s.framePrompt.includes(s.label) &&
            s.framePrompt.includes('透明') &&
            typeof s?.videoPrompt === 'string' &&
            s.videoPrompt.includes(s.label) &&
            [s.subjectPrompt, s.framePrompt, s.videoPrompt].every((v) => v.length > 20 && !/[A-Za-z]/.test(v)),
        ),
      JSON.stringify(speciesList.data),
    );

    const createdSpecies = await admin.post('/api/ops-7k3m/species', { key: 'rabbit', label: '兔子' });
    check(
      '后台新增宠物物种成功并自动生成默认物种公共提示词',
      createdSpecies.status === 201 &&
        createdSpecies.data.species.key === 'rabbit' &&
        createdSpecies.data.species.label === '兔子' &&
        createdSpecies.data.species.status === 'active' &&
        createdSpecies.data.species.subjectPrompt.includes('兔子') &&
        createdSpecies.data.species.framePrompt.includes('兔子') &&
        createdSpecies.data.species.videoPrompt.includes('兔子') &&
        !/[A-Za-z]/.test(
          createdSpecies.data.species.subjectPrompt +
            createdSpecies.data.species.framePrompt +
            createdSpecies.data.species.videoPrompt,
        ),
      JSON.stringify(createdSpecies.data),
    );
    const rabbitSpeciesId = createdSpecies.data.species?.id;

    const customRabbitSubject = '物种主体约束：严格保留参考图中兔子的长耳朵与毛色特征。';
    const customRabbitFrame = '物种首帧规范：透明背景，兔子居中并完整位于画面内。';
    const customRabbitVideo = '物种视频约束：全片保持兔子长耳朵与毛色一致。';
    const updatedSpecies = await admin.patch(`/api/ops-7k3m/species/${rabbitSpeciesId}`, {
      subjectPrompt: customRabbitSubject,
      framePrompt: customRabbitFrame,
      videoPrompt: customRabbitVideo,
    });
    check(
      '后台可单独更新物种公共提示词',
      updatedSpecies.status === 200 &&
        updatedSpecies.data.species.subjectPrompt === customRabbitSubject &&
        updatedSpecies.data.species.framePrompt === customRabbitFrame &&
        updatedSpecies.data.species.videoPrompt === customRabbitVideo,
      JSON.stringify(updatedSpecies.data),
    );
    const englishSpeciesPrompt = await admin.patch(`/api/ops-7k3m/species/${rabbitSpeciesId}`, {
      videoPrompt: 'Keep rabbit ears consistent in English',
    });
    check(
      '物种公共提示词仅允许中文（拒绝英文字母）',
      englishSpeciesPrompt.status === 400 && englishSpeciesPrompt.data.code === 'VALIDATION',
      JSON.stringify(englishSpeciesPrompt.data),
    );

    const dupSpeciesKey = await admin.post('/api/ops-7k3m/species', { key: 'rabbit', label: '兔兔' });
    check(
      '重复物种标识被拒绝',
      dupSpeciesKey.status === 409 && dupSpeciesKey.data.code === 'SPECIES_TAKEN',
      JSON.stringify(dupSpeciesKey.data),
    );
    const badSpeciesKey = await admin.post('/api/ops-7k3m/species', { key: 'Rabbit!', label: '兔兔' });
    check(
      '非法物种标识被拒绝',
      badSpeciesKey.status === 400 && badSpeciesKey.data.code === 'VALIDATION',
      JSON.stringify(badSpeciesKey.data),
    );

    const publicSpecies = await anon.get('/api/species');
    check(
      '新增物种在 C 端物种接口展示',
      publicSpecies.status === 200 &&
        publicSpecies.data.species.some((s) => s.key === 'rabbit' && s.label === '兔子'),
      JSON.stringify(publicSpecies.data),
    );

    const rabbitPetForm = new FormData();
    rabbitPetForm.append('name', '小白');
    rabbitPetForm.append('species', 'rabbit');
    rabbitPetForm.append('image', makeImageBlob(path.join(WEB_ROOT, 'client', 'public', 'demo', 'cat-source.jpg'), 'image/jpeg', 'rabbit.jpg'), 'rabbit.jpg');
    const rabbitPet = await regB.client.form('/api/pets', rabbitPetForm);
    check(
      'C 端可使用后台新增物种创建宠物',
      rabbitPet.status === 201 &&
        rabbitPet.data.pet.species === 'rabbit' &&
        rabbitPet.data.pet.speciesLabel === '兔子',
      JSON.stringify(rabbitPet.data),
    );
    const rabbitPetId = rabbitPet.data.pet?.id;

    const rabbitAction = await admin.post('/api/ops-7k3m/actions', {
      species: 'rabbit',
      actionId: `smoke_hop_${stamp}`,
      name: '蹦一下',
      description: '冒烟测试新物种动作',
      promptZh: '宠物兔在桌面上轻轻向前蹦一下，然后回到原位，结尾与开头姿态一致。',
      triggerKey: 'wake',
      frameCredits: 2,
      videoCredits: 18,
      status: 'published',
    });
    check(
      '后台可为新增物种创建动作（无需选择演示素材）',
      rabbitAction.status === 201 &&
        rabbitAction.data.action.species === 'rabbit' &&
        rabbitAction.data.action.speciesLabel === '兔子' &&
        rabbitAction.data.action.frameCredits === 2,
      JSON.stringify(rabbitAction.data),
    );
    const rabbitActions = await regB.client.get('/api/actions?species=rabbit');
    check(
      'C 端新物种可获取对应动作列表',
      rabbitActions.status === 200 &&
        rabbitActions.data.actions.some((a) => a.id === rabbitAction.data.action.id && a.speciesLabel === '兔子'),
      JSON.stringify(rabbitActions.data),
    );
    const rabbitImageCountBefore = mockState.imageRequests.length;
    const rabbitFrame = await regB.client.post(`/api/pets/${rabbitPetId}/frame`, {
      actionId: rabbitAction.data.action.id,
    });
    const rabbitPrompt = mockState.imageRequests.at(-1)?.prompt ?? '';
    check(
      '新物种宠物实际调用百炼生成首帧并带入该物种自定义公共提示词',
      rabbitFrame.status === 201 &&
        rabbitFrame.data.frame.imageUrl.startsWith('/media/object?key=') &&
        mockState.imageRequests.length === rabbitImageCountBefore + 1 &&
        rabbitPrompt.includes('【物种主体约束】') &&
        rabbitPrompt.includes(customRabbitSubject) &&
        rabbitPrompt.includes('【物种首帧规范】') &&
        rabbitPrompt.includes(customRabbitFrame) &&
        rabbitPrompt.includes('宠物兔在桌面上轻轻向前蹦一下') &&
        !rabbitPrompt.includes('【统一视频公共约束】') &&
        !rabbitPrompt.includes('宠物猫'),
      JSON.stringify({ frame: rabbitFrame.data, prompt: rabbitPrompt }),
    );

    const disableSpecies = await admin.patch(`/api/ops-7k3m/species/${rabbitSpeciesId}`, { status: 'disabled' });
    const publicAfterDisable = await anon.get('/api/species');
    const disabledPetForm = new FormData();
    disabledPetForm.append('name', '小灰');
    disabledPetForm.append('species', 'rabbit');
    disabledPetForm.append('image', makeImageBlob(path.join(WEB_ROOT, 'client', 'public', 'demo', 'cat-source.jpg'), 'image/jpeg', 'rabbit2.jpg'), 'rabbit2.jpg');
    const disabledPet = await regB.client.form('/api/pets', disabledPetForm);
    check(
      '停用物种后 C 端新宠物不可再选择',
      disableSpecies.status === 200 &&
        !publicAfterDisable.data.species.some((s) => s.key === 'rabbit') &&
        disabledPet.status === 400 &&
        disabledPet.data.code === 'SPECIES_INVALID',
      JSON.stringify({ disable: disableSpecies.data, public: publicAfterDisable.data, pet: disabledPet.data }),
    );
    const enableSpecies = await admin.patch(`/api/ops-7k3m/species/${rabbitSpeciesId}`, { status: 'active' });
    check('后台可重新启用物种', enableSpecies.status === 200 && enableSpecies.data.species.status === 'active');
  }

  /* ------------------------------ 后台动作管理 --------------------------- */
  const actionList = await admin.get('/api/ops-7k3m/actions');
  check(
    '后台动作列表含中文提示词/触发事件/动态物种与素材预设',
    actionList.status === 200 &&
      actionList.data.actions.length >= 6 &&
      actionList.data.actions[0].promptZh.length > 20 &&
      !/[A-Za-z]/.test(actionList.data.actions[0].promptZh) &&
      !('promptEn' in actionList.data.actions[0]) &&
      actionList.data.triggerOptions.length === 10 &&
      actionList.data.fixtureOptions.length === 2,
    JSON.stringify(actionList.data.actions[0]),
  );

  const slug = `smoke_act_${stamp}`;
  const actionPrompt = '宠物猫坐在地面上，张大嘴巴打一个长长的哈欠，然后慢慢闭上嘴巴，结尾回到起始姿态。';
  const created = await admin.post('/api/ops-7k3m/actions', {
    species: 'cat',
    actionId: slug,
    name: '打哈欠',
    description: '冒烟测试动作',
    promptZh: actionPrompt,
    triggerKey: 'wake',
    fixtureKey: 'meal',
    frameCredits: 3,
    videoCredits: 21,
    status: 'draft',
  });
  check('后台创建草稿动作成功', created.status === 201 && created.data.action.status === 'draft' && created.data.action.frameCredits === 3 && created.data.action.promptZh === actionPrompt, JSON.stringify(created.data));
  const newActionId = created.data.action.id;

  const pubListBefore = (await clientA.get('/api/actions?species=cat')).data.actions;
  check('草稿动作不出现在用户端列表', !pubListBefore.some((a) => a.id === newActionId));

  const patched = await admin.patch(`/api/ops-7k3m/actions/${newActionId}`, {
    status: 'published',
    frameCredits: 4,
    videoCredits: 25,
  });
  check('后台发布动作并修改积分价格', patched.status === 200 && patched.data.action.status === 'published' && patched.data.action.frameCredits === 4 && patched.data.action.videoCredits === 25);
  const pubListAfter = (await clientA.get('/api/actions?species=cat')).data.actions;
  check('发布后动作出现在用户端列表', pubListAfter.some((a) => a.id === newActionId && a.frameCredits === 4 && a.videoCredits === 25));

  const dupSlug = await admin.post('/api/ops-7k3m/actions', {
    species: 'cat', actionId: slug, name: '重复', promptZh: '打哈欠', triggerKey: 'idle', fixtureKey: 'nest', frameCredits: 2, videoCredits: 18,
  });
  check('同物种重复 actionId 被拒绝', dupSlug.status === 409 && dupSlug.data.code === 'ACTION_ID_TAKEN');

  // 测试动作：与 C 端一致，上传参考照片 → 先看首帧 → 再生成视频
  const testPrompt = '宠物猫坐在地面上，张大嘴巴打一个长长的哈欠。';
  const videoRequestCountBeforeTest = mockState.videoRequests.length;
  const imageRequestCountBeforeTest = mockState.imageRequests.length;

  {
    const noImageForm = new FormData();
    noImageForm.append('species', 'cat');
    noImageForm.append('name', '打哈欠');
    noImageForm.append('actionId', slug);
    noImageForm.append('promptZh', testPrompt);
    noImageForm.append('triggerKey', 'wake');
    const noImageTest = await admin.form('/api/ops-7k3m/actions/test', noImageForm);
    check(
      '后台测试必须上传参考照片',
      noImageTest.status === 400 && noImageTest.data.code === 'IMAGE_REQUIRED',
      JSON.stringify(noImageTest.data),
    );
  }

  const testForm = new FormData();
  testForm.append('species', 'cat');
  testForm.append('name', '打哈欠');
  testForm.append('actionId', slug);
  testForm.append('promptZh', testPrompt);
  testForm.append('triggerKey', 'wake');
  testForm.append(
    'image',
    makeImageBlob(path.join(WEB_ROOT, 'client', 'public', 'demo', 'cat-source.jpg'), 'image/jpeg'),
    'cat-test.jpg',
  );
  const testJobRes = await admin.form('/api/ops-7k3m/actions/test', testForm);
  const frameJob = testJobRes.data?.job;
  const jobId = frameJob?.id;
  check(
    '后台测试上传照片后先生成首帧（不自动生成视频）',
    testJobRes.status === 201 &&
      frameJob?.status === 'ready' &&
      frameJob?.frameReady === true &&
      frameJob?.videoStatus === 'idle' &&
      frameJob?.frameUrl === `/api/ops-7k3m/test-jobs/${jobId}/frame` &&
      frameJob?.videoUrl === null &&
      mockState.imageRequests.length === imageRequestCountBeforeTest + 1 &&
      mockState.videoRequests.length === videoRequestCountBeforeTest,
    JSON.stringify(frameJob),
  );
  if (frameJob?.frameUrl) {
    const earlyFrame = await fetchMedia(admin, frameJob.frameUrl);
    check(
      '后台测试首帧仅后台鉴权可读（PNG）',
      earlyFrame.status === 200 &&
        (earlyFrame.headers.get('content-type') || '').includes('image/png') &&
        earlyFrame.data.length > 500,
      `${earlyFrame.status} ${earlyFrame.data?.length}`,
    );
  }

  const videoStart = jobId
    ? await admin.post(`/api/ops-7k3m/test-jobs/${jobId}/video`, {})
    : { status: 0, data: {} };
  check(
    '后台测试确认首帧后再发起视频生成',
    videoStart.status === 202 &&
      videoStart.data.job?.status === 'processing' &&
      videoStart.data.job?.frameReady === true &&
      videoStart.data.job?.videoStatus === 'processing',
    JSON.stringify(videoStart.data),
  );

  let job = null;
  for (let i = 0; i < 90; i += 1) {
    await new Promise((r) => setTimeout(r, 500));
    const jr = await admin.get(`/api/ops-7k3m/test-jobs/${jobId}`);
    job = jr.data.job;
    if (job.status === 'ready' || job.status === 'failed') break;
  }
  check(
    '测试工单在同首帧上实际调用百炼生成预览视频',
    job?.status === 'ready' &&
      job.frameUrl === `/api/ops-7k3m/test-jobs/${jobId}/frame` &&
      job.videoUrl === `/api/ops-7k3m/test-jobs/${jobId}/video` &&
      job.videoStatus === 'ready' &&
      job.durationMs > 0 &&
      mockState.imageRequests.length === imageRequestCountBeforeTest + 1 &&
      mockState.videoRequests.length === videoRequestCountBeforeTest + 1,
    JSON.stringify(job),
  );
  const duplicateTestVideo = jobId
    ? await admin.post(`/api/ops-7k3m/test-jobs/${jobId}/video`, {})
    : { status: 0, data: {} };
  check(
    '同一首帧测试视频不可重复生成',
    duplicateTestVideo.status === 409 && duplicateTestVideo.data.code === 'TEST_VIDEO_EXISTS',
    JSON.stringify(duplicateTestVideo.data),
  );
  if (job?.status === 'ready') {
    const testFrame = await fetchMedia(admin, job.frameUrl);
    const testVideo = await fetchMedia(admin, job.videoUrl);
    const testVideoAnon = await anon.get(job.videoUrl);
    check(
      '测试首帧与视频仅后台鉴权可读（PNG / WebM）',
      testFrame.status === 200 &&
        (testFrame.headers.get('content-type') || '').includes('image/png') &&
        testFrame.data.length > 500 &&
        testVideo.status === 200 &&
        (testVideo.headers.get('content-type') || '').includes('video/webm') &&
        testVideo.data[0] === 0x1a &&
        testVideo.data[1] === 0x45 &&
        testVideoAnon.status === 401 &&
        (!testFrame.redirected || testFrame.location.includes('/animapet/test-jobs/')) &&
        (!testVideo.redirected || testVideo.location.includes('/animapet/test-jobs/')),
      `${testFrame.status} ${testVideo.status} ${testVideoAnon.status}`,
    );
    if (mockState.cosObjects.size > 0) {
      check(
        'COS 模式：后台测试的首帧与视频写入 COS test-jobs 前缀',
        [...mockState.cosObjects.keys()].some((k) => k.startsWith('animapet/test-jobs/') && k.endsWith('-frame.png')) &&
          [...mockState.cosObjects.keys()].some((k) => k.startsWith('animapet/test-jobs/') && k.endsWith('-preview.webm')),
      );
    }
  }
  const snap = job?.promptSnapshot ?? {};
  const catSpeciesForSnapshot = (await admin.get('/api/ops-7k3m/species')).data.items.find((s) => s.key === 'cat');
  check(
    '测试快照自动拼接物种公共提示词、统一公共提示词与百炼参数且不含密钥',
    snap.promptZh === testPrompt &&
      typeof snap.composedPromptZh === 'string' &&
      snap.composedPromptZh.includes('【物种主体约束】') &&
      snap.composedPromptZh.includes('【物种首帧规范】') &&
      snap.composedPromptZh.includes('【物种视频约束】') &&
      snap.composedPromptZh.includes('【统一视频公共约束】') &&
      snap.composedPromptZh.includes('【动作专属提示词】') &&
      snap.composedPromptZh.includes(testPrompt) &&
      snap.composedPromptZh.includes('牵引绳') &&
      typeof snap.framePrompt === 'string' &&
      snap.framePrompt.includes('【透明背景输出要求】') &&
      snap.framePrompt.includes('【物种主体约束】') &&
      snap.framePrompt.includes('【物种首帧规范】') &&
      !snap.framePrompt.includes('【统一视频公共约束】') &&
      !snap.framePrompt.includes('【物种视频约束】') &&
      typeof snap.videoPrompt === 'string' &&
      snap.videoPrompt.includes('【物种视频约束】') &&
      snap.videoPrompt.includes('【统一视频公共约束】') &&
      snap.videoPrompt.includes(testPrompt) &&
      !snap.videoPrompt.includes('【物种主体约束】') &&
      snap.negativePrompt.includes('镜头移动') &&
      snap.speciesSubject === catSpeciesForSnapshot?.subjectPrompt &&
      snap.speciesFrame === catSpeciesForSnapshot?.framePrompt &&
      snap.speciesVideo === catSpeciesForSnapshot?.videoPrompt &&
      snap.commonVideo === aiConfig.data.prompts.video &&
      snap.commonNegative === aiConfig.data.prompts.negative &&
      snap.bailian?.audio === false &&
      snap.bailian?.promptExtend === false &&
      snap.bailian?.watermark === false &&
      !('promptEn' in snap) &&
      !JSON.stringify(snap).includes(SMOKE_BAILIAN_KEY),
    JSON.stringify(snap),
  );

  // 未配置 API Key 时用户端只返回通用提示，且不扣积分
  {
    const beforeMissingKey = (await clientA.get('/api/auth/me')).data.user.credits;
    const clearKey = await admin.put('/api/ops-7k3m/ai-config', {
      bailian: {
        baseUrl: mockBaseUrl,
        apiKey: '',
        clearApiKey: true,
        imageModel: 'qwen-image-2.1-turbo',
        videoModel: 'wan2.6-i2v-flash',
        resolution: '720P',
        durationSeconds: 6,
        audio: false,
        promptExtend: false,
        watermark: false,
      },
      prompts: aiConfig.data.prompts,
    });
    const noKeyFrame = await clientA.post(`/api/pets/${petId}/frame`, { actionId: nest.id });
    const afterMissingKey = (await clientA.get('/api/auth/me')).data.user.credits;
    check(
      '未配置 API Key 时生成返回通用不可用提示且不扣积分',
      clearKey.status === 200 &&
        clearKey.data.bailian.apiKeyConfigured === false &&
        noKeyFrame.status === 503 &&
        noKeyFrame.data.code === 'GENERATION_UNAVAILABLE' &&
        !/百炼|API Key|模型|dashscope/i.test(noKeyFrame.data.error || '') &&
        afterMissingKey === beforeMissingKey,
      JSON.stringify({ clearKey: clearKey.data, noKeyFrame: noKeyFrame.data, beforeMissingKey, afterMissingKey }),
    );
    const restoreKey = await admin.put('/api/ops-7k3m/ai-config', {
      bailian: {
        baseUrl: mockBaseUrl,
        apiKey: SMOKE_BAILIAN_KEY,
        clearApiKey: false,
        imageModel: 'qwen-image-2.1-turbo',
        videoModel: 'wan2.6-i2v-flash',
        resolution: '720P',
        durationSeconds: 6,
        audio: false,
        promptExtend: false,
        watermark: false,
      },
      prompts: aiConfig.data.prompts,
    });
    check('重新配置 API Key 后百炼配置恢复', restoreKey.status === 200 && restoreKey.data.bailian.apiKeyConfigured === true);
  }


  /* ------------------------------ 后台积分配置管理 ------------------------- */
  {
    const creditCfg = await admin.get('/api/ops-7k3m/credits-config');
    check(
      '后台可读取默认积分配置（首帧 4 / 视频 16 / 注册赠送 4）',
      creditCfg.status === 200 &&
        creditCfg.data.config.defaultFrameCredits === 4 &&
        creditCfg.data.config.defaultVideoCredits === 16 &&
        creditCfg.data.config.signupCredits === 4 &&
        creditCfg.data.config.inviteRewardCredits === 6 &&
        creditCfg.data.config.inviteQuota === 3 &&
        creditCfg.data.actionCount >= 8,
      JSON.stringify(creditCfg.data),
    );

    const changed = await admin.put('/api/ops-7k3m/credits-config', {
      defaultFrameCredits: 5,
      defaultVideoCredits: 15,
      signupCredits: 5,
      inviteRewardCredits: 7,
      inviteQuota: 4,
      applyToActions: true,
    });
    const publicAfterCredits = await anon.get('/api/config');
    const catAfterCredits = await clientA.get('/api/actions?species=cat');
    check(
      '后台修改积分配置并同步全部动作后公开配置与动作价格生效',
      changed.status === 200 &&
        changed.data.config.defaultFrameCredits === 5 &&
        changed.data.config.defaultVideoCredits === 15 &&
        changed.data.config.signupCredits === 5 &&
        changed.data.config.inviteRewardCredits === 7 &&
        changed.data.config.inviteQuota === 4 &&
        changed.data.actionsUpdated >= 8 &&
        publicAfterCredits.data.config.defaultFrameCredits === 5 &&
        publicAfterCredits.data.config.defaultVideoCredits === 15 &&
        catAfterCredits.status === 200 &&
        catAfterCredits.data.actions.every((a) => a.frameCredits === 5 && a.videoCredits === 15),
      JSON.stringify({ changed: changed.data, publicConfig: publicAfterCredits.data }),
    );

    const badCredits = await admin.put('/api/ops-7k3m/credits-config', {
      defaultFrameCredits: -1,
      defaultVideoCredits: 15,
      signupCredits: 5,
      inviteRewardCredits: 7,
      inviteQuota: 4,
      applyToActions: true,
    });
    check('积分配置拒绝负数', badCredits.status === 400 && badCredits.data.code === 'VALIDATION', JSON.stringify(badCredits.data));

    const restored = await admin.put('/api/ops-7k3m/credits-config', {
      defaultFrameCredits: 4,
      defaultVideoCredits: 16,
      signupCredits: 4,
      inviteRewardCredits: 6,
      inviteQuota: 3,
      applyToActions: true,
    });
    const publicRestored = await anon.get('/api/config');
    const catRestored = await clientA.get('/api/actions?species=cat');
    check(
      '积分配置可恢复且动作价格同步恢复',
      restored.status === 200 &&
        restored.data.config.defaultFrameCredits === 4 &&
        restored.data.config.defaultVideoCredits === 16 &&
        publicRestored.data.config.signupCredits === 4 &&
        publicRestored.data.config.inviteQuota === 3 &&
        catRestored.data.actions.every((a) => a.frameCredits === 4 && a.videoCredits === 16),
      JSON.stringify({ restored: restored.data, publicConfig: publicRestored.data }),
    );
  }

  // 下架已产生数据的动作时物种锁定
  const lockSpecies = await admin.patch(`/api/ops-7k3m/actions/${nest.id}`, { species: 'dog' });
  check('已有作品的动作不能修改物种', lockSpecies.status === 409 && lockSpecies.data.code === 'ACTION_SPECIES_LOCKED');

  /* ------------------------------ 后台用户管理 --------------------------- */
  const users = await admin.get(`/api/ops-7k3m/users?q=${encodeURIComponent(`alice_${stamp}`)}`);
  check('后台用户搜索可用', users.status === 200 && users.data.items.length === 1 && users.data.items[0].username === userA && users.data.items[0].credits === afterInviter && users.data.items[0].invitedBy === null);
  const userDetail = await admin.get(`/api/ops-7k3m/users/${userIdA}`);
  check('后台用户详情含流水、宠物、邀请码', userDetail.status === 200 && userDetail.data.ledger.length >= 5 && userDetail.data.pets.length === 2 && userDetail.data.inviteCodes.length === 3);

  const ban = await admin.patch(`/api/ops-7k3m/users/${userIdA}/status`, { status: 'banned' });
  check('后台封禁用户成功', ban.status === 200 && ban.data.status === 'banned');
  const bannedAccess = await clientA.get('/api/pets');
  check('被封禁用户的会话立即失效', bannedAccess.status === 401);
  {
    const guest = new Client('banned-login');
    const cap = await getVerifiedCaptchaToken(guest);
    const bannedLogin = await guest.post('/api/auth/login', { username: userA, password, captchaToken: cap });
    check('被封禁用户无法登录并给出提示', bannedLogin.status === 403 && bannedLogin.data.code === 'ACCOUNT_BANNED');
  }
  const unban = await admin.patch(`/api/ops-7k3m/users/${userIdA}/status`, { status: 'active' });
  check('后台解封用户成功', unban.status === 200 && unban.data.status === 'active');
  {
    const cap = await getVerifiedCaptchaToken(clientA);
    const relogin = await clientA.post('/api/auth/login', { username: userA, password, captchaToken: cap });
    check('解封后可重新登录', relogin.status === 200 && relogin.data.user.status === 'active');
  }

  /* ------------------------------ 后台概览与邀请码 -------------------------- */
  const overview = await admin.get('/api/ops-7k3m/overview');
  check('后台概览返回统计与最近数据', overview.status === 200 && overview.data.stats.users >= 2 && overview.data.stats.frames >= 1 && overview.data.stats.videosReady >= 1 && Array.isArray(overview.data.recentLedger));

  const sysInvites = await admin.post('/api/ops-7k3m/invites', { count: 2 });
  check('后台可生成系统邀请码', sysInvites.status === 201 && sysInvites.data.codes.length === 2 && sysInvites.data.codes.every((c) => /^AP-/.test(c.code)));
  const inviteListAdmin = await admin.get('/api/ops-7k3m/invites');
  check('后台邀请码列表包含系统码', inviteListAdmin.status === 200 && inviteListAdmin.data.items.some((i) => i.createdBy === 'admin'));

  /* ------------------------------ 系统更新（网页一键更新） ------------------ */
  {
    const anonUpdate = await anon.get('/api/ops-7k3m/system/update');
    check('未登录无法访问系统更新接口', anonUpdate.status === 401 && anonUpdate.data.code === 'ADMIN_UNAUTHENTICATED');
    const updateStatus = await admin.get('/api/ops-7k3m/system/update');
    check(
      '后台系统更新状态可读取（未安装更新服务时返回安装引导）',
      updateStatus.status === 200 &&
        (updateStatus.data.installed === false
          ? updateStatus.data.setupCommand === './deploy/install-updater.sh'
          : updateStatus.data.installed === true && typeof updateStatus.data.branch === 'string'),
      JSON.stringify(updateStatus.data),
    );
    if (updateStatus.data.installed === false) {
      const runUpdate = await admin.post('/api/ops-7k3m/system/update/run', { backup: true });
      check(
        '未安装更新服务时触发系统更新返回明确引导错误',
        runUpdate.status === 503 && runUpdate.data.code === 'UPDATER_UNAVAILABLE',
        JSON.stringify(runUpdate.data),
      );
      const checkUpdate = await admin.post('/api/ops-7k3m/system/update/check', {});
      check(
        '未安装更新服务时检查远程更新返回明确引导错误',
        checkUpdate.status === 503 && checkUpdate.data.code === 'UPDATER_UNAVAILABLE',
        JSON.stringify(checkUpdate.data),
      );
    }
  }

  /* ------------------------------ 下载与版本管理 --------------------------- */
  {
    const initial = await anon.get('/api/downloads');
    check(
      '公开下载接口返回 Mac 与 Windows 当前发布版本',
      initial.status === 200 &&
        initial.data.downloads?.mac?.version === '0.1.2' &&
        initial.data.downloads?.win?.version === '0.1.2' &&
        /^(\/|https:\/\/)/.test(initial.data.downloads.mac.downloadUrl) &&
        /^(\/|https:\/\/)/.test(initial.data.downloads.win.downloadUrl) &&
        !JSON.stringify(initial.data).includes('github.com') &&
        !JSON.stringify(initial.data).includes('tyro-coder'),
      JSON.stringify(initial.data),
    );

    const adminReleases = await admin.get('/api/ops-7k3m/releases');
    check(
      '后台版本列表含 Mac / Windows 当前版本与统计',
      adminReleases.status === 200 &&
        adminReleases.data.items.length >= 2 &&
        adminReleases.data.summary.current.mac?.version === '0.1.2' &&
        adminReleases.data.summary.current.win?.version === '0.1.2',
      JSON.stringify(adminReleases.data.summary),
    );

    const createdDraft = await admin.post('/api/ops-7k3m/releases', {
      platform: 'mac',
      version: `0.0.9-smoke-${stamp}`,
      downloadUrl: 'https://example.com/animapet-smoke.dmg',
      notes: '冒烟测试草稿版本',
      publish: false,
    });
    check(
      '后台新建未发布版本草稿成功',
      createdDraft.status === 201 &&
        createdDraft.data.release.status === 'draft' &&
        createdDraft.data.release.publishedAt === null,
      JSON.stringify(createdDraft.data),
    );
    const draftReleaseId = createdDraft.data.release.id;

    const afterDraft = await anon.get('/api/downloads');
    check('草稿版本不会出现在公开下载接口', afterDraft.data.downloads.mac.version === '0.1.2');

    const dupVersion = await admin.post('/api/ops-7k3m/releases', {
      platform: 'mac',
      version: '0.1.2',
      downloadUrl: 'https://example.com/dup.dmg',
    });
    check(
      '同一平台重复版本号被拒绝',
      dupVersion.status === 409 && dupVersion.data.code === 'RELEASE_VERSION_TAKEN',
      JSON.stringify(dupVersion.data),
    );

    const badUrl = await admin.post('/api/ops-7k3m/releases', {
      platform: 'win',
      version: `0.0.9-bad-${stamp}`,
      downloadUrl: 'javascript:alert(1)',
    });
    check('非法下载链接被拒绝', badUrl.status === 400 && badUrl.data.code === 'VALIDATION', JSON.stringify(badUrl.data));

    const edited = await admin.patch(`/api/ops-7k3m/releases/${draftReleaseId}`, {
      version: `0.0.10-smoke-${stamp}`,
      downloadUrl: 'https://example.com/animapet-smoke-2.dmg',
      notes: '冒烟测试更新说明',
    });
    check(
      '后台可编辑版本号、下载链接与说明',
      edited.status === 200 &&
        edited.data.release.version === `0.0.10-smoke-${stamp}` &&
        edited.data.release.notes === '冒烟测试更新说明',
      JSON.stringify(edited.data),
    );

    const published = await admin.patch(`/api/ops-7k3m/releases/${draftReleaseId}/publish`, { published: true });
    const afterPublish = await anon.get('/api/downloads');
    const listAfterPublish = await admin.get('/api/ops-7k3m/releases');
    const oldMac = listAfterPublish.data.items.find((i) => i.platform === 'mac' && i.version === '0.1.2');
    check(
      '发布新版本后自动替换当前版本并下架旧版本',
      published.status === 200 &&
        published.data.release.status === 'published' &&
        afterPublish.data.downloads.mac.version === `0.0.10-smoke-${stamp}` &&
        afterPublish.data.downloads.mac.downloadUrl === 'https://example.com/animapet-smoke-2.dmg' &&
        oldMac?.status === 'draft',
      JSON.stringify({ download: afterPublish.data.downloads.mac, oldMac }),
    );

    const rollback = await admin.patch(`/api/ops-7k3m/releases/${oldMac.id}/publish`, { published: true });
    const afterRollback = await anon.get('/api/downloads');
    const listAfterRollback = await admin.get('/api/ops-7k3m/releases');
    const demoted = listAfterRollback.data.items.find((i) => i.id === draftReleaseId);
    check(
      '重新发布旧版本可回滚当前版本',
      rollback.status === 200 &&
        afterRollback.data.downloads.mac.version === '0.1.2' &&
        demoted?.status === 'draft',
      JSON.stringify({ mac: afterRollback.data.downloads.mac.version, demotedStatus: demoted?.status }),
    );

    const removed = await admin.delete(`/api/ops-7k3m/releases/${draftReleaseId}`);
    const afterDelete = await admin.get('/api/ops-7k3m/releases');
    check(
      '后台可删除未发布版本',
      removed.status === 200 &&
        removed.data.ok === true &&
        !afterDelete.data.items.some((i) => i.id === draftReleaseId),
      JSON.stringify(removed.data),
    );

    // 后台上传安装包 + 永久稳定下载链接
    const oldWin = listAfterRollback.data.items.find((i) => i.platform === 'win' && i.version === '0.1.2');
    const uploadDraft = await admin.post('/api/ops-7k3m/releases', {
      platform: 'win',
      version: `0.0.12-upload-${stamp}`,
      downloadUrl: '',
      notes: '安装包上传冒烟测试',
      publish: false,
    });
    check(
      '后台可创建待上传安装包的草稿版本',
      uploadDraft.status === 201 &&
        uploadDraft.data.release.status === 'draft' &&
        uploadDraft.data.release.hasFile === false,
      JSON.stringify(uploadDraft.data),
    );
    const uploadReleaseId = uploadDraft.data.release.id;

    const badUploadForm = new FormData();
    badUploadForm.append('file', new Blob(['not an installer'], { type: 'text/plain' }), 'bad.txt');
    const badUpload = await admin.form(`/api/ops-7k3m/releases/${uploadReleaseId}/file`, badUploadForm);
    check(
      '后台上传安装包拒绝非安装包扩展名',
      badUpload.status === 400 && badUpload.data.code === 'INSTALLER_TYPE',
      JSON.stringify(badUpload.data),
    );

    const fakeInstaller = Buffer.from(`fake-windows-installer-${stamp}-`.repeat(128), 'utf8');
    const uploadForm = new FormData();
    uploadForm.append(
      'file',
      new Blob([fakeInstaller], { type: 'application/octet-stream' }),
      '小宠_测试安装包.msi',
    );
    const uploadedFile = await admin.form(`/api/ops-7k3m/releases/${uploadReleaseId}/file`, uploadForm);
    check(
      '后台上传安装包成功并生成永久下载地址',
      uploadedFile.status === 200 &&
        uploadedFile.data.release.hasFile === true &&
        uploadedFile.data.release.fileName === '小宠_测试安装包.msi' &&
        uploadedFile.data.release.fileSize === fakeInstaller.length &&
        uploadedFile.data.release.downloadUrl === `/api/downloads/releases/${uploadReleaseId}/file`,
      JSON.stringify(uploadedFile.data),
    );

    const publishUpload = await admin.patch(`/api/ops-7k3m/releases/${uploadReleaseId}/publish`, { published: true });
    const downloadsAfterUpload = await anon.get('/api/downloads');
    const stableDownloadUrl = downloadsAfterUpload.data.downloads?.win?.downloadUrl || '';
    check(
      '上传安装包的发布版本返回永久稳定下载链接（非临时签名地址）',
      publishUpload.status === 200 &&
        publishUpload.data.release.status === 'published' &&
        downloadsAfterUpload.data.downloads?.win?.version === `0.0.12-upload-${stamp}` &&
        stableDownloadUrl === `/api/downloads/releases/${uploadReleaseId}/file` &&
        !stableDownloadUrl.includes('q-signature') &&
        !stableDownloadUrl.includes('expires'),
      JSON.stringify(downloadsAfterUpload.data),
    );

    const installerFirst = await anon.get(stableDownloadUrl);
    let installerResponse = installerFirst;
    if (installerFirst.status === 302) {
      const installerLocation = installerFirst.headers.get('location') || '';
      check(
        'COS 模式：安装包下载接口跳转到带附件头的 COS 安装包对象',
        installerLocation.startsWith(mockBaseUrl) &&
          installerLocation.includes('/animapet/installers/') &&
          decodeURIComponent(installerLocation).includes('response-content-disposition=attachment'),
        installerLocation,
      );
      installerResponse = await fetchUrl(installerLocation);
    }
    check(
      '点击永久下载链接可直接下载安装包文件',
      installerResponse.status === 200 &&
        Buffer.compare(installerResponse.data, fakeInstaller) === 0 &&
        (installerFirst.status === 302 || (installerFirst.headers.get('content-disposition') || '').includes('attachment')),
      `${installerResponse.status} ${installerResponse.data?.length}`,
    );
    const installerAgain = await anon.get(stableDownloadUrl);
    check('永久下载链接可重复访问（不会因临时链接过期失效）', installerAgain.status === 302 || installerAgain.status === 200);

    await admin.patch(`/api/ops-7k3m/releases/${oldWin.id}/publish`, { published: true });
    const deleteUploadRelease = await admin.delete(`/api/ops-7k3m/releases/${uploadReleaseId}`);
    const afterDeleteUpload = await anon.get('/api/downloads');
    check(
      '删除上传安装包的版本后下载入口恢复旧版本',
      deleteUploadRelease.status === 200 && afterDeleteUpload.data.downloads?.win?.version === '0.1.2',
      JSON.stringify(afterDeleteUpload.data),
    );
  }

  // 重新生成首帧后，用户仍可继续下载之前已生成的动作包
  {
    const regenFrame = await clientA.post(`/api/pets/${petId}/frame`, { actionId: nest.id });
    const resultsAfterRegen = await clientA.get(`/api/pets/${petId}/results?actionId=${nest.id}`);
    const oldPackLink = await clientA.get(`/api/videos/${videoId}/pet-link`);
    check(
      '重新生成首帧后仍可继续下载之前已生成的动作包（无需重新生成）',
      regenFrame.status === 201 &&
        resultsAfterRegen.status === 200 &&
        resultsAfterRegen.data.frame?.id === regenFrame.data.frame.id &&
        resultsAfterRegen.data.video === null &&
        resultsAfterRegen.data.completedVideo?.id === videoId &&
        resultsAfterRegen.data.completedVideo?.status === 'ready' &&
        oldPackLink.status === 200 &&
        Boolean(oldPackLink.data?.url),
      JSON.stringify(resultsAfterRegen.data),
    );
  }

  // 下架动作后，用户端不可再生成
  await admin.patch(`/api/ops-7k3m/actions/${newActionId}`, { status: 'draft' });
  const hidden = (await clientA.get('/api/actions?species=cat')).data.actions.some((a) => a.id === newActionId);
  check('下架后动作不再出现在用户端', hidden === false);

  // 管理后台登出
  const logoutAdmin = await admin.post('/api/ops-7k3m/auth/logout');
  const afterLogout = await admin.get('/api/ops-7k3m/auth/me');
  check('管理员登出后会话失效', logoutAdmin.status === 200 && afterLogout.status === 401);

  // 用户登出
  const logoutUser = await regB.client.post('/api/auth/logout');
  const afterUserLogout = await regB.client.get('/api/auth/me');
  check('用户登出后会话失效', logoutUser.status === 200 && afterUserLogout.status === 401);
}

let exitCode = 0;
try {
  await main();
} catch (error) {
  console.error('SMOKE ERROR', error);
  exitCode = 1;
} finally {
  await new Promise((resolve) => mockServer.close(resolve));
  fs.rmSync(mockDir, { recursive: true, force: true });
  await db.end().catch(() => undefined);
  console.log(`\n共 ${results.length} 项检查，失败 ${failed} 项。`);
  if (failed > 0) exitCode = 1;
  process.exit(exitCode);
}

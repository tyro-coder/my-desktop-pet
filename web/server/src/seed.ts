import fs from 'node:fs';
import path from 'node:path';
import { execute, pool, query, type Row } from './db';
import { env, SERVER_ROOT } from './env';
import { ensureFixtures } from './fixtures';
import { ensureCaptchaColumns } from './lib/captcha';
import { DEFAULT_SETTINGS } from './lib/credits';
import { ensureGenerationSchema } from './lib/generation-schema';
import { ensureActionPromptSchema } from './lib/prompt-config';
import { ensureRedeemSchema } from './lib/redeem';
import { ensureReleaseSchema } from './lib/releases';
import { ensureUploadDirs, generateInviteCode, hashPassword } from './lib/security';
import { ensureSpeciesSchema } from './lib/species';

interface SeedActionDef {
  species: 'cat' | 'dog';
  fixtureSpecies: 'cat' | 'dog';
  actionId: string;
  name: string;
  description: Record<'cat' | 'dog', string>;
  promptZh: string;
  triggerKey: string;
  fixtureKey: 'nest' | 'roll' | 'meal';
  sortOrder: number;
}

const SEED_ACTIONS: SeedActionDef[] = [
  {
    species: 'cat',
    fixtureSpecies: 'cat',
    actionId: 'idle_day_nest',
    name: '玩球',
    description: {
      cat: '一只小球，一只拨来拨去的猫。没人打扰的时候，它就这样安静地陪着你。',
      dog: '尾巴摇成小风扇，追着彩球在桌面上来来回回。常驻的动作，也要有精神。',
    },
    promptZh:
      '画面中只有宠物猫和它前爪前方地面上的一个小巧柔软玩具球，周围没有宠物窝、篮子、箱子、笼子或其他道具。宠物猫四肢站在地面上，正面朝向镜头，姿态活泼而警觉，两只前爪微微分开。动作循环：它用前爪轻轻拨弄小球，小球向前滚动一小段，宠物猫轻快小跑一两步跟上，再把球拨回身前；同时抬头看向镜头、轻摆尾巴、耳朵微微转动。整段动作节拍均匀，结尾回到小球与宠物猫都位于开场时的位置与姿态，形成自然流畅的无缝循环。',
    triggerKey: 'idle',
    fixtureKey: 'nest',
    sortOrder: 1,
  },
  {
    species: 'cat',
    fixtureSpecies: 'cat',
    actionId: 'click_roll_belly',
    name: '露肚皮',
    description: {
      cat: '点它一下，四脚朝天躺在桌上，蹬呀蹬。是猫猫能给出的最高信任。',
      dog: '点它一下，整只狗仰面躺平，四只爪子在空中积极踩踏。毫无保留的开心。',
    },
    promptZh:
      '画面中只有宠物猫，周围没有其他动物、人物或道具。宠物猫先四肢站在地面上，正面朝向镜头；动作循环：它轻巧地向一侧躺倒，四脚朝天仰面躺着，露出肚皮，四只爪子在空中交替轻轻蹬动，尾巴自然摆动，头部略微抬起看向镜头，耳朵轻轻抖动。随后它顺着原来的节奏翻身回到起始站姿，结尾姿态与首帧一致，形成自然流畅的无缝循环。',
    triggerKey: 'singleClick',
    fixtureKey: 'roll',
    sortOrder: 2,
  },
  {
    species: 'cat',
    fixtureSpecies: 'cat',
    actionId: 'meal_time',
    name: '吃东西',
    description: {
      cat: '午饭时间一到，低头凑近食盆认真干饭。比闹钟更让人舍不得忽略。',
      dog: '食盆一放，脑袋就埋进去了。到了饭点，它比谁都准时。',
    },
    promptZh:
      '画面中只有一个干净的陶瓷宠物食盆放在宠物猫正前方的地面上，盆中可见适量干粮，周围没有其他道具或人物。宠物猫站在食盆后方，正面朝向镜头；动作循环：它低头凑近食盆，小口吃几口并轻轻咀嚼，耳朵随咀嚼微微抖动，然后略微抬头吞咽，再低头继续进食。整个进食节拍平稳均匀，结尾回到低头进食的起始姿态，形成自然流畅的无缝循环。',
    triggerKey: 'lunch',
    fixtureKey: 'meal',
    sortOrder: 3,
  },
  {
    species: 'dog',
    fixtureSpecies: 'dog',
    actionId: 'idle_day_nest',
    name: '玩球',
    description: {
      cat: '一只小球，一只拨来拨去的猫。没人打扰的时候，它就这样安静地陪着你。',
      dog: '尾巴摇成小风扇，追着彩球在桌面上来来回回。常驻的动作，也要有精神。',
    },
    promptZh:
      '画面中只有宠物狗和它前爪前方地面上的一个小巧柔软玩具球，周围没有宠物窝、篮子、箱子、笼子或其他道具。宠物狗四肢站在地面上，正面朝向镜头，姿态活泼而警觉，两只前爪微微分开。动作循环：它用前爪轻轻拨弄小球，小球向前滚动一小段，宠物狗轻快小跑一两步跟上，再把球拨回身前；同时抬头看向镜头、轻摆尾巴、耳朵微微转动。整段动作节拍均匀，结尾回到小球与宠物狗都位于开场时的位置与姿态，形成自然流畅的无缝循环。',
    triggerKey: 'idle',
    fixtureKey: 'nest',
    sortOrder: 1,
  },
  {
    species: 'dog',
    fixtureSpecies: 'dog',
    actionId: 'click_roll_belly',
    name: '露肚皮',
    description: {
      cat: '点它一下，四脚朝天躺在桌上，蹬呀蹬。是猫猫能给出的最高信任。',
      dog: '点它一下，整只狗仰面躺平，四只爪子在空中积极踩踏。毫无保留的开心。',
    },
    promptZh:
      '画面中只有宠物狗，周围没有其他动物、人物或道具。宠物狗先四肢站在地面上，正面朝向镜头；动作循环：它轻巧地向一侧躺倒，四脚朝天仰面躺着，露出肚皮，四只爪子在空中交替轻轻蹬动，尾巴自然摆动，头部略微抬起看向镜头，耳朵轻轻抖动。随后它顺着原来的节奏翻身回到起始站姿，结尾姿态与首帧一致，形成自然流畅的无缝循环。',
    triggerKey: 'singleClick',
    fixtureKey: 'roll',
    sortOrder: 2,
  },
  {
    species: 'dog',
    fixtureSpecies: 'dog',
    actionId: 'meal_time',
    name: '吃东西',
    description: {
      cat: '午饭时间一到，低头凑近食盆认真干饭。比闹钟更让人舍不得忽略。',
      dog: '食盆一放，脑袋就埋进去了。到了饭点，它比谁都准时。',
    },
    promptZh:
      '画面中只有一个干净的陶瓷宠物食盆放在宠物狗正前方的地面上，盆中可见适量干粮，周围没有其他道具或人物。宠物狗站在食盆后方，正面朝向镜头；动作循环：它低头凑近食盆，小口吃几口并轻轻咀嚼，耳朵随咀嚼微微抖动，然后略微抬头吞咽，再低头继续进食。整个进食节拍平稳均匀，结尾回到低头进食的起始姿态，形成自然流畅的无缝循环。',
    triggerKey: 'lunch',
    fixtureKey: 'meal',
    sortOrder: 3,
  },
];

async function waitForDb(attempts = 20): Promise<void> {
  for (let i = 1; i <= attempts; i += 1) {
    try {
      await pool.query('SELECT 1');
      return;
    } catch (error) {
      if (i === attempts) throw error;
      process.stdout.write(`等待 MySQL 就绪（${i}/${attempts}）…\n`);
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  }
}

function splitSql(sql: string): string[] {
  return sql
    .split(/;\s*(?:\r?\n|$)/)
    .map((piece) => piece.replace(/^\s*--.*$/gm, '').trim())
    .filter((piece) => piece.length > 0);
}

async function ensureSchema(): Promise<void> {
  const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  for (const statement of splitSql(schema)) {
    await execute(pool, statement);
  }
}

async function seedSettings(): Promise<void> {
  for (const [name, value] of Object.entries(DEFAULT_SETTINGS)) {
    await execute(pool, 'INSERT IGNORE INTO settings (name, value) VALUES (?, ?)', [name, value]);
  }
}

async function seedAdmin(): Promise<{ username: string; created: boolean }> {
  const username = env.adminUsername.trim();
  if (!username) throw new Error('ADMIN_USERNAME 不能为空');
  if (env.adminPassword.length < 8) throw new Error('ADMIN_PASSWORD 至少需要 8 位');
  const existing = await query<Row & { id: number }>(pool, 'SELECT id FROM admins WHERE username = ? LIMIT 1', [
    username,
  ]);
  if (existing[0]) return { username, created: false };
  const count = await query<Row & { total: number }>(pool, 'SELECT COUNT(*) AS total FROM admins');
  if (Number(count[0]?.total ?? 0) > 0) return { username, created: false };
  const hash = await hashPassword(env.adminPassword);
  await execute(pool, 'INSERT INTO admins (username, password_hash) VALUES (?, ?)', [username, hash]);
  return { username, created: true };
}

async function seedActions(): Promise<{ inserted: number; skipped: number }> {
  let inserted = 0;
  let skipped = 0;
  for (const def of SEED_ACTIONS) {
    const exists = await query<Row & { id: number }>(
      pool,
      'SELECT id FROM actions WHERE species = ? AND action_id = ? LIMIT 1',
      [def.species, def.actionId],
    );
    if (exists[0]) {
      skipped += 1;
      continue;
    }
    await execute(
      pool,
      `INSERT INTO actions
        (species, fixture_species, action_id, name, description, prompt_zh,
         trigger_key, fixture_key, frame_credits, video_credits, status, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', ?)`,
      [
        def.species,
        def.fixtureSpecies,
        def.actionId,
        def.name,
        def.description[def.species],
        def.promptZh,
        def.triggerKey,
        def.fixtureKey,
        Number(DEFAULT_SETTINGS.default_frame_credits),
        Number(DEFAULT_SETTINGS.default_video_credits),
        def.sortOrder,
      ],
    );
    inserted += 1;
  }
  return { inserted, skipped };
}

async function ensureBootstrapInvite(): Promise<string> {
  const unused = await query<Row & { code: string }>(
    pool,
    "SELECT code FROM invite_codes WHERE created_by = 'admin' AND used_by_user_id IS NULL ORDER BY id DESC LIMIT 1",
  );
  if (unused[0]) return unused[0].code;

  const preferred = env.bootstrapInviteCode.trim().toUpperCase();
  if (preferred) {
    const codeSchema = /^[A-Z0-9_-]{4,32}$/;
    if (!codeSchema.test(preferred)) {
      throw new Error('BOOTSTRAP_INVITE_CODE 只能包含字母、数字、下划线或连字符，长度 4–32');
    }
    const existing = await query<Row & { used_by_user_id: number | null; created_by: string }>(
      pool,
      'SELECT used_by_user_id, created_by FROM invite_codes WHERE code = ? LIMIT 1',
      [preferred],
    );
    if (!existing[0]) {
      await execute(pool, "INSERT INTO invite_codes (code, owner_user_id, created_by) VALUES (?, NULL, 'admin')", [
        preferred,
      ]);
      return preferred;
    }
    // 已存在同名邀请码：未使用则直接复用；已使用则回退到随机生成
  }

  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = generateInviteCode();
    try {
      await execute(pool, "INSERT INTO invite_codes (code, owner_user_id, created_by) VALUES (?, NULL, 'admin')", [
        candidate,
      ]);
      return candidate;
    } catch (error) {
      if ((error as { code?: string }).code !== 'ER_DUP_ENTRY') throw error;
    }
  }
  throw new Error('生成初始邀请码失败');
}

/** 首次种子写入当前桌面端版本（Mac / Windows 0.1.2），已有版本时跳过 */
async function seedReleases(): Promise<number> {
  const rows = await query<Row & { total: number }>(pool, 'SELECT COUNT(*) AS total FROM app_releases');
  if (Number(rows[0]?.total ?? 0) > 0) return 0;
  const defaults = [
    {
      platform: 'mac',
      version: '0.1.2',
      downloadUrl: '/downloads/animapet-0.1.2.dmg',
      notes: 'macOS Universal 安装包（Apple Silicon / Intel）',
    },
    {
      platform: 'win',
      version: '0.1.2',
      downloadUrl: '/downloads/animapet-0.1.2.msi',
      notes: 'Windows x64 安装包（MSI）',
    },
  ];
  for (const item of defaults) {
    await execute(
      pool,
      `INSERT INTO app_releases (platform, version, download_url, notes, status, published_at)
       VALUES (?, ?, ?, ?, 'published', NOW(3))`,
      [item.platform, item.version, item.downloadUrl, item.notes],
    );
  }
  return defaults.length;
}

async function main(): Promise<void> {
  await waitForDb();
  await ensureSchema();
  await ensureSpeciesSchema();
  await ensureCaptchaColumns();
  await ensureRedeemSchema();
  await ensureGenerationSchema();
  await ensureReleaseSchema();
  await ensureActionPromptSchema();
  ensureUploadDirs();
  ensureFixtures();
  await seedSettings();

  const admin = await seedAdmin();
  const actions = await seedActions();
  const releasesSeeded = await seedReleases();
  const bootstrapInviteCode = await ensureBootstrapInvite();

  const output = {
    adminUsername: admin.username,
    adminCreated: admin.created,
    bootstrapInviteCode,
    seededAt: new Date().toISOString(),
    notes: '管理员密码来自 ADMIN_PASSWORD 环境变量（默认见 web/.env.example）。后台入口不在公开页面展示；生成调用百炼所需 API Key 请在后台「百炼」页面配置。',
  };
  const outputPath = path.join(SERVER_ROOT, 'seed-output.json');
  fs.writeFileSync(outputPath, `${JSON.stringify(output, null, 2)}\n`, { mode: 0o600 });

  console.log('种子数据写入完成：');
  console.log(`  - 数据库：${env.mysqlHost}:${env.mysqlPort}/${env.mysqlDatabase}`);
  console.log(`  - 管理员：${admin.username}（${admin.created ? '已创建' : '已存在，未修改密码'}）`);
  console.log(`  - 动作：新增 ${actions.inserted} 个，已存在跳过 ${actions.skipped} 个`);
  console.log(`  - 桌面端版本：新增 ${releasesSeeded} 条默认发布版本${releasesSeeded === 0 ? '（已存在，跳过）' : ''}`);
  console.log(`  - 初始邀请码：${bootstrapInviteCode}`);
  console.log(`  - 写入文件：${outputPath}`);
}

main()
  .catch((error) => {
    console.error('种子数据写入失败：', error instanceof Error ? error.message : error);
    if (error instanceof Error && error.stack) console.error(error.stack);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end().catch(() => undefined);
  });

import fs from 'node:fs';
import path from 'node:path';
import { FIXTURES_DIR, WEB_ROOT } from './env';

export type Species = 'cat' | 'dog';
export type FixtureKey = 'nest' | 'roll' | 'meal';

export interface FixtureDef {
  species: Species;
  key: FixtureKey;
  /** 与 prompts/animations.json 对齐的动作 slug */
  actionId: string;
  name: string;
  trigger: string;
  /** 绿幕 H.264 原片（用于打包 .pet 的 video.mp4） */
  cutSource: string;
  durationMs: number;
  /** 从绿幕原片四角采样得到的色键（与桌面端 action.json 对齐） */
  keyColor: string;
  similarity: number;
  blend: number;
}

/**
 * 官网示例与后台动作缩略图使用的 6 段示例素材（猫 / 狗 × 玩球 / 露肚皮 / 吃东西）。
 * 用户首帧与动作视频均由百炼模型实际生成，不再使用这些素材替代生成结果。
 */
export const FIXTURES: FixtureDef[] = [
  {
    species: 'cat',
    key: 'nest',
    actionId: 'idle_day_nest',
    name: '玩球',
    trigger: 'idle',
    cutSource: 'cat_idle_day_nest.cut.mp4',
    durationMs: 7633,
    keyColor: '0x03F009',
    similarity: 0.08,
    blend: 0.2,
  },
  {
    species: 'cat',
    key: 'roll',
    actionId: 'click_roll_belly',
    name: '露肚皮',
    trigger: 'singleClick',
    cutSource: 'cat_click_roll_belly.cut.mp4',
    durationMs: 6933,
    keyColor: '0x0CBE2F',
    similarity: 0.08,
    blend: 0.12,
  },
  {
    species: 'cat',
    key: 'meal',
    actionId: 'meal_time',
    name: '吃东西',
    trigger: 'lunch',
    cutSource: 'cat_meal_time.cut.mp4',
    durationMs: 6100,
    keyColor: '0x0BAF30',
    similarity: 0.08,
    blend: 0.12,
  },
  {
    species: 'dog',
    key: 'nest',
    actionId: 'idle_day_nest',
    name: '玩球',
    trigger: 'idle',
    cutSource: 'dog_idle_day_nest.cut.mp4',
    durationMs: 7933,
    keyColor: '0x00F205',
    similarity: 0.08,
    blend: 0.2,
  },
  {
    species: 'dog',
    key: 'roll',
    actionId: 'click_roll_belly',
    name: '露肚皮',
    trigger: 'singleClick',
    cutSource: 'dog_click_roll_belly.cut.mp4',
    durationMs: 7566,
    keyColor: '0x00EC03',
    similarity: 0.08,
    blend: 0.12,
  },
  {
    species: 'dog',
    key: 'meal',
    actionId: 'meal_time',
    name: '吃东西',
    trigger: 'lunch',
    cutSource: 'dog_meal_time.cut.mp4',
    durationMs: 4133,
    keyColor: '0x00F40B',
    similarity: 0.08,
    blend: 0.12,
  },
];

export const FIXTURE_KEYS: FixtureKey[] = ['nest', 'roll', 'meal'];

export const FIXTURE_LABELS: Record<FixtureKey, { label: string; hint: string }> = {
  nest: { label: '玩球 · 常驻', hint: '活泼地追球、适合作为默认常驻动作' },
  roll: { label: '露肚皮 · 互动', hint: '仰躺露肚皮，适合单击 / 双击互动' },
  meal: { label: '吃东西 · 生活', hint: '低头干饭，适合午餐 / 投喂提醒' },
};

export function getFixture(species: Species, key: string): FixtureDef | undefined {
  return FIXTURES.find((item) => item.species === species && item.key === key);
}

export function isFixtureKey(value: string): value is FixtureKey {
  return (FIXTURE_KEYS as string[]).includes(value);
}

export function fixturePaths(species: Species, key: FixtureKey) {
  const base = `${species}-${key}`;
  return {
    webm: path.join(FIXTURES_DIR, 'webm', `${base}.webm`),
    png: path.join(FIXTURES_DIR, 'png', `${base}.png`),
    cut: path.join(FIXTURES_DIR, 'cut', `${base}.mp4`),
  };
}

export function fixtureSourcePath(species: Species): string {
  return path.join(FIXTURES_DIR, 'source', `${species}-source.jpg`);
}

export function fixtureDemoUrls(species: Species, key: FixtureKey) {
  const base = `${species}-${key}`;
  return {
    posterUrl: `/demo/${base}.png`,
    previewUrl: `/demo/${base}.webm`,
  };
}

/**
 * 确保验证码与后台测试所需的示例参考照片存在于 server/fixtures/source。
 * 用户首帧 / 动作视频均由百炼实际生成，不再依赖仓库根目录的 assets/raw 裁切视频。
 * 支持从 client/public/demo、client/dist/demo 或已有 fixtures/source 复制。
 */
export function ensureFixtures(): void {
  const sourceDir = path.join(FIXTURES_DIR, 'source');
  fs.mkdirSync(sourceDir, { recursive: true });

  const candidateDirs = [
    path.join(WEB_ROOT, 'client', 'public', 'demo'),
    path.join(WEB_ROOT, 'client', 'dist', 'demo'),
  ];

  for (const species of ['cat', 'dog'] as Species[]) {
    const target = fixtureSourcePath(species);
    if (fs.existsSync(target)) continue;
    const source = candidateDirs
      .map((dir) => path.join(dir, `${species}-source.jpg`))
      .find((candidate) => fs.existsSync(candidate));
    if (!source) {
      throw new Error(
        `缺少示例参考照片：${species}-source.jpg\n请确认 web/client/public/demo 下存在示例照片，或先完成前端素材准备。`,
      );
    }
    fs.copyFileSync(source, target);
  }
}

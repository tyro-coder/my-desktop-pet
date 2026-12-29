import { execute, pool, query, type Row } from '../db';

/**
 * 提示词与百炼配置：
 * - 所有提示词仅支持中文（不允许英文字母），便于统一审核与模型输入；
 * - 公共约束统一在此维护，动作记录只保存动作专属的中文描述，生成时再拼接；
 * - 百炼配置保存在 settings 表中，API Key 仅在后台脱敏展示，不会通过公开接口返回。
 */

export const PROMPT_SETTING_KEYS = {
  /** 与物种无关的统一视频公共约束（固定机位、首尾帧一致、无缝循环、无音频等） */
  video: 'common_prompt_video',
  /** 与物种无关的统一公共负面提示词 */
  negative: 'common_prompt_negative',
} as const;

export const BAILIAN_SETTING_KEYS = {
  baseUrl: 'bailian_base_url',
  apiKey: 'bailian_api_key',
  imageModel: 'bailian_image_model',
  videoModel: 'bailian_video_model',
  resolution: 'bailian_resolution',
  durationSeconds: 'bailian_duration_seconds',
  audio: 'bailian_audio',
  promptExtend: 'bailian_prompt_extend',
  watermark: 'bailian_watermark',
} as const;

export const COMMON_PROMPT_DEFAULTS = {
  video:
    '统一视频公共约束：以生成的首帧图作为开场画面，全片动作自然流畅、节拍均匀；全片固定机位，不移动、不缩放、不摇镜、不切镜，单镜头连续完成；动作结尾回到与首帧一致的姿态与位置，保证首帧与末帧画面一致，形成无缝循环。视频不需要音频，不生成音轨、旁白、音乐或音效。',
  negative:
    '镜头移动、镜头缩放、摇镜、切镜、场景切换、多只宠物、出现人物或人体部位或人手、文字、水印、标志、背景渐变、背景阴影、地面线、主体投影、毛发染绿、绿色偏色、绿色反光、绿色镶边、画面模糊、画质粗糙、肢体畸形、多余四肢、多余爪子、多余尾巴、缺腿、少爪、宠物被裁切、身体出画、尾巴出画、宠物过小或过大、身份漂移、毛色改变、花纹改变、耳朵变色、宠物变成其他品种或通用形象、牵引绳、项圈、胸背带、嘴套、挂牌、锁链、带子、背包、铃铛、帽子、鞋子等非宠物本体物件、静态不动、卡帧、跳变、闪帧、背景音乐、音效、人声、音频波形',
};

export interface SpeciesPrompts {
  subject: string;
  frame: string;
  video: string;
}

/** 原生支持透明背景输出的图像模型（千问图像 2.1 系列，编辑模式自动输出透明通道） */
export const NATIVE_TRANSPARENT_IMAGE_MODEL = 'qwen-image-2.1-turbo';

export function supportsNativeTransparentImage(model: string): boolean {
  return /^qwen-image-2\.1/i.test(model.trim());
}

/** 旧版默认物种首帧规范（绿幕版），用于升级时只迁移未被自定义过的默认值 */
export function legacyDefaultSpeciesFrame(label: string): string {
  const name = label.trim() || '宠物';
  return `物种首帧规范：画面采用超写实棚拍质感，${name}的外表细节自然，清晰对焦；使用从${name}正前方打来的柔和均匀漫射光，不要逆光、不要轮廓光、不要彩色打光。背景必须是全画幅完全一致、平整均匀的纯绿色绿幕，无渐变、无地面线、无阴影、无文字、无水印。将${name}渲染为边缘干净锐利的贴纸式完整抠图，边缘不得出现绿色偏色、绿色反光或绿色镶边。${name}保持居中并明显小于画面，四周至少保留两成纯绿空白，${name}全身各部位完整位于画面内，不得被裁切或截断；画面采用正方形一比一构图。`;
}

/** 新增物种 / 旧库补齐时的默认物种公共提示词模板（按物种名称生成） */
export function defaultSpeciesPrompts(label: string): SpeciesPrompts {
  const name = label.trim() || '宠物';
  return {
    subject: `物种主体约束：以用户上传的${name}参考照片作为唯一形象依据进行图生图生成，严格保留${name}主角的关键特征，包括其具体品种或类型、面部轮廓、眼睛颜色与形状、耳朵或头部形态、毛色羽色或花纹分布、体型比例与尾巴或身体形态；不要把${name}定死为某一个固定类型，也不要替换成通用${name}形象。去除参考图中不属于${name}本体的外部物件，例如牵引绳、项圈、胸背带、嘴套、挂牌、名牌、锁链、绳子、带子、背包、铃铛、蝴蝶结、帽子、鞋子等；${name}身上穿着的衣服请原样保留。`,
    frame: `物种首帧规范：画面采用超写实棚拍质感，${name}的外表细节自然，清晰对焦；使用从${name}正前方打来的柔和均匀漫射光，不要逆光、不要轮廓光、不要彩色打光。背景必须完全透明（透明通道），无任何纯色底、渐变、地面线、阴影、文字或水印。将${name}渲染为边缘干净锐利的贴纸式完整抠图，边缘自然，不得出现绿色偏色、彩色描边或残留底色。${name}保持居中并明显小于画面，四周至少保留两成透明空白，${name}全身各部位完整位于画面内，不得被裁切或截断；画面采用正方形一比一构图。`,
    video: `物种视频约束：全片严格锁定${name}主角的身份特征与画面风格，毛色羽色花纹、脸部、眼睛、耳朵或头部、体型比例与尾巴或身体形态保持一致，不改变品种或外貌；${name}始终完整位于画面内。`,
  };
}

export const BAILIAN_DEFAULTS = {
  baseUrl: 'https://dashscope.aliyuncs.com',
  apiKey: '',
  imageModel: NATIVE_TRANSPARENT_IMAGE_MODEL,
  videoModel: 'wan2.6-i2v-flash',
  resolution: '720P',
  durationSeconds: 6,
  audio: false,
  promptExtend: false,
  watermark: false,
} as const;

export const DEFAULT_PROMPT_AI_SETTINGS: Record<string, string> = {
  [PROMPT_SETTING_KEYS.video]: COMMON_PROMPT_DEFAULTS.video,
  [PROMPT_SETTING_KEYS.negative]: COMMON_PROMPT_DEFAULTS.negative,
  [BAILIAN_SETTING_KEYS.baseUrl]: BAILIAN_DEFAULTS.baseUrl,
  [BAILIAN_SETTING_KEYS.apiKey]: BAILIAN_DEFAULTS.apiKey,
  [BAILIAN_SETTING_KEYS.imageModel]: BAILIAN_DEFAULTS.imageModel,
  [BAILIAN_SETTING_KEYS.videoModel]: BAILIAN_DEFAULTS.videoModel,
  [BAILIAN_SETTING_KEYS.resolution]: BAILIAN_DEFAULTS.resolution,
  [BAILIAN_SETTING_KEYS.durationSeconds]: String(BAILIAN_DEFAULTS.durationSeconds),
  [BAILIAN_SETTING_KEYS.audio]: String(BAILIAN_DEFAULTS.audio),
  [BAILIAN_SETTING_KEYS.promptExtend]: String(BAILIAN_DEFAULTS.promptExtend),
  [BAILIAN_SETTING_KEYS.watermark]: String(BAILIAN_DEFAULTS.watermark),
};

export interface CommonPrompts {
  video: string;
  negative: string;
}

export interface BailianConfig {
  baseUrl: string;
  apiKey: string;
  imageModel: string;
  videoModel: string;
  resolution: '480P' | '720P' | '1080P';
  durationSeconds: number;
  audio: boolean;
  promptExtend: boolean;
  watermark: boolean;
}

export const BAILIAN_RESOLUTIONS = ['480P', '720P', '1080P'] as const;

/** 提示词仅支持中文：必须包含汉字，且不允许出现英文字母 */
export function isChineseOnlyPrompt(value: string): boolean {
  return /[\u3400-\u9fff]/.test(value) && !/[A-Za-z]/.test(value);
}

function boolValue(value: string | undefined, fallback: boolean): boolean {
  if (value === 'true' || value === '1') return true;
  if (value === 'false' || value === '0') return false;
  return fallback;
}

export function getCommonPrompts(settings: Record<string, string>): CommonPrompts {
  return {
    video: settings[PROMPT_SETTING_KEYS.video] ?? COMMON_PROMPT_DEFAULTS.video,
    negative: settings[PROMPT_SETTING_KEYS.negative] ?? COMMON_PROMPT_DEFAULTS.negative,
  };
}

export function getBailianConfig(settings: Record<string, string>): BailianConfig {
  const resolutionRaw = settings[BAILIAN_SETTING_KEYS.resolution];
  const resolution = (BAILIAN_RESOLUTIONS as readonly string[]).includes(resolutionRaw ?? '')
    ? (resolutionRaw as BailianConfig['resolution'])
    : BAILIAN_DEFAULTS.resolution;
  const duration = Number.parseInt(settings[BAILIAN_SETTING_KEYS.durationSeconds] ?? '', 10);
  return {
    baseUrl: settings[BAILIAN_SETTING_KEYS.baseUrl] ?? BAILIAN_DEFAULTS.baseUrl,
    apiKey: settings[BAILIAN_SETTING_KEYS.apiKey] ?? BAILIAN_DEFAULTS.apiKey,
    imageModel: settings[BAILIAN_SETTING_KEYS.imageModel] ?? BAILIAN_DEFAULTS.imageModel,
    videoModel: settings[BAILIAN_SETTING_KEYS.videoModel] ?? BAILIAN_DEFAULTS.videoModel,
    resolution,
    durationSeconds: Number.isFinite(duration) ? duration : BAILIAN_DEFAULTS.durationSeconds,
    audio: boolValue(settings[BAILIAN_SETTING_KEYS.audio], BAILIAN_DEFAULTS.audio),
    promptExtend: boolValue(settings[BAILIAN_SETTING_KEYS.promptExtend], BAILIAN_DEFAULTS.promptExtend),
    watermark: boolValue(settings[BAILIAN_SETTING_KEYS.watermark], BAILIAN_DEFAULTS.watermark),
  };
}

/** 只返回脱敏信息，绝不把完整 API Key 返回给前端或写入测试快照 */
export function maskApiKey(apiKey: string): string | null {
  if (!apiKey) return null;
  const tail = apiKey.length > 4 ? apiKey.slice(-4) : '';
  return apiKey.startsWith('sk-') ? `sk-****${tail}` : `****${tail}`;
}

/** 生成后台留痕的完整中文提示词：物种公共提示词 + 统一公共约束 + 动作专属描述 */
export function composeChinesePrompt(
  actionPrompt: string,
  species: SpeciesPrompts,
  common: CommonPrompts,
): string {
  return [
    `【物种主体约束】\n${species.subject}`,
    `【物种首帧规范】\n${species.frame}`,
    `【物种视频约束】\n${species.video}`,
    `【统一视频公共约束】\n${common.video}`,
    actionPrompt.trim() ? `【动作专属提示词】\n${actionPrompt}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** 实际提交给图片模型的首帧提示词：物种主体约束 + 物种首帧规范 + 动作专属描述 */
export function composeFramePrompt(actionPrompt: string, species: SpeciesPrompts): string {
  return [
    `【物种主体约束】\n${species.subject}`,
    `【物种首帧规范】\n${species.frame}`,
    actionPrompt.trim() ? `【动作专属提示词】\n${actionPrompt}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** 将物种首帧规范中的绿幕措辞转换为透明背景要求，兼容旧库/自定义的绿幕提示词 */
export function sanitizeFramePromptForTransparent(prompt: string): string {
  return prompt
    .replace(/纯绿色绿幕/g, '完全透明背景')
    .replace(/绿色绿幕/g, '透明背景')
    .replace(/纯绿色背景/g, '完全透明背景')
    .replace(/绿色背景/g, '透明背景')
    .replace(/绿幕/g, '透明背景')
    .replace(/纯绿空白/g, '透明空白')
    .replace(/绿色偏色、绿色反光或绿色镶边/g, '绿色偏色、彩色描边或残留底色')
    .replace(/绿色偏色、绿色反光或/g, '');
}

/** 原生透明背景模型的首帧提示词：透明通道要求 + 物种主体约束 + 首帧规范 + 动作专属描述 */
export function composeTransparentFramePrompt(actionPrompt: string, species: SpeciesPrompts): string {
  return [
    '【透明背景输出要求】\n这是一张带有真实透明背景的透明图片素材，必须输出带有透明通道的图片；除宠物主体以外，背景、地面线、场景和投影全部完全透明，不要任何纯色底、绿色幕布、棋盘格、阴影或背景纹理；主体边缘保持干净，不要残留底色、绿色偏色或彩色描边。',
    `【物种主体约束】\n${species.subject}`,
    `【物种首帧规范】\n${sanitizeFramePromptForTransparent(species.frame)}`,
    actionPrompt.trim() ? `【动作专属提示词】\n${actionPrompt}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** 实际提交给视频模型的提示词：物种视频约束 + 统一视频公共约束 + 动作专属描述（负面词单独提交） */
export function composeVideoPrompt(
  actionPrompt: string,
  species: SpeciesPrompts,
  common: CommonPrompts,
): string {
  return [
    `【物种视频约束】\n${species.video}`,
    `【统一视频公共约束】\n${common.video}`,
    actionPrompt.trim() ? `【动作专属提示词】\n${actionPrompt}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** 旧库升级：移除动作表中已废弃的英文提示词与逐动作重复的公共提示词列 */
export async function ensureActionPromptSchema(): Promise<void> {
  // 一次性迁移：旧默认图片模型 wan2.6-image 切换为原生透明背景模型 qwen-image-2.1-turbo
  const migrated = await query<Row & { value: string }>(
    pool,
    "SELECT value FROM settings WHERE name = 'bailian_image_model_qwen21_migrated' LIMIT 1",
  );
  if (!migrated[0]) {
    await execute(
      pool,
      'UPDATE settings SET value = ? WHERE name = ? AND value = ?',
      [NATIVE_TRANSPARENT_IMAGE_MODEL, BAILIAN_SETTING_KEYS.imageModel, 'wan2.6-image'],
    );
    await execute(pool, "INSERT IGNORE INTO settings (name, value) VALUES ('bailian_image_model_qwen21_migrated', '1')");
  }

  const rows = await query<Row & { COLUMN_NAME: string }>(
    pool,
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'actions'
       AND COLUMN_NAME IN ('prompt_en', 'global_style', 'global_negative')`,
  );
  const droppable = new Set(['prompt_en', 'global_style', 'global_negative']);
  for (const row of rows) {
    if (droppable.has(row.COLUMN_NAME)) {
      await execute(pool, `ALTER TABLE actions DROP COLUMN ${row.COLUMN_NAME}`);
    }
  }
}

import fs from 'node:fs';
import { ZipArchive } from 'archiver';
import { ApiError } from './http';

/** 与桌面端 desktop/src-tauri/src/packs.rs 的 VALID_TRIGGERS 保持一致（含 idle 常驻） */
export const TRIGGER_KEYS = [
  'idle',
  'singleClick',
  'doubleClick',
  'wake',
  'shutdown',
  'sedentary',
  'water',
  'lunch',
  'offWork',
  'manual',
] as const;

export type TriggerKey = (typeof TRIGGER_KEYS)[number];

export const TRIGGER_OPTIONS: { value: TriggerKey; label: string; hint: string }[] = [
  { value: 'idle', label: '默认常驻 / 待机', hint: '未绑定动作时轮流展示的常驻动作' },
  { value: 'singleClick', label: '单击互动', hint: '鼠标单击桌面宠物时触发' },
  { value: 'doubleClick', label: '双击互动', hint: '鼠标双击桌面宠物时触发' },
  { value: 'wake', label: '开机 / 唤醒', hint: '电脑唤醒或启动后触发' },
  { value: 'shutdown', label: '关机 / 休眠', hint: '电脑准备休眠时触发' },
  { value: 'sedentary', label: '久坐提醒', hint: '久坐计时到达时触发' },
  { value: 'water', label: '喝水提醒', hint: '喝水提醒时间到达时触发' },
  { value: 'lunch', label: '午餐提醒', hint: '午餐时间到达时触发' },
  { value: 'offWork', label: '下班提醒', hint: '下班时间到达时触发' },
  { value: 'manual', label: '仅手动播放', hint: '只出现在动作列表里，手动切换播放' },
];

export function isTriggerKey(value: string): value is TriggerKey {
  return (TRIGGER_KEYS as readonly string[]).includes(value);
}

export function triggerLabel(key: string): string {
  return TRIGGER_OPTIONS.find((item) => item.value === key)?.label ?? key;
}

const VALID_SLUG = /^[a-z][a-z0-9_]{2,47}$/;
const VALID_PACK_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function isValidActionSlug(value: string): boolean {
  return VALID_SLUG.test(value);
}

export function packActionId(species: string, actionSlug: string): string {
  const id = `${species}_${actionSlug}`;
  if (!VALID_PACK_ID.test(id)) {
    throw new ApiError(400, 'BAD_ACTION_ID', '动作 ID 不符合 .pet 规范（仅小写字母、数字、下划线、连字符）');
  }
  return id;
}

export function sanitizeFilenamePart(value: string): string {
  return (
    value
      .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 40) || 'animapet'
  );
}

export interface PetPackAction {
  species: string;
  actionId: string; // slug，例如 click_roll_belly
  name: string;
  triggerKey: string;
  cutPath: string;
  durationMs: number;
  keyColor: string;
}

export function petPackFilenames(
  petName: string,
  species: string,
  actionSlug: string,
  actionName: string,
): { asciiFilename: string; utf8Filename: string } {
  const id = packActionId(species, actionSlug);
  const petPart = sanitizeFilenamePart(petName);
  const actionPart = sanitizeFilenamePart(actionName);
  return {
    asciiFilename: `${id}.pet`,
    utf8Filename: `${petPart}-${actionPart}.pet`,
  };
}

export interface PetPackResult {
  buffer: Buffer;
  asciiFilename: string;
  utf8Filename: string;
  manifest: Record<string, unknown>;
}

/**
 * 按桌面端 schema 3 生成 .pet（zip）：action.json + 绿幕 H.264 video.mp4。
 * 打包结果与 packs/dist/*.pet 的结构保持一致，可直接导入小宠桌面端。
 */
export async function buildPetPack(petName: string, action: PetPackAction): Promise<PetPackResult> {
  const species = action.species;
  const id = packActionId(species, action.actionId);
  if (!isTriggerKey(action.triggerKey)) {
    throw new ApiError(400, 'BAD_TRIGGER', `动作绑定的触发事件不合法：${action.triggerKey}`);
  }
  if (!action.cutPath || !fs.existsSync(action.cutPath)) {
    throw new ApiError(500, 'VIDEO_FILE_MISSING', '绿幕视频文件缺失，无法打包');
  }
  if (!Number.isFinite(action.durationMs) || action.durationMs <= 0) {
    throw new ApiError(500, 'VIDEO_FILE_BROKEN', '视频时长信息异常，无法打包');
  }

  const manifest = {
    schema: 3,
    id,
    name: `${petName.trim()}-${action.name}`,
    species,
    author: 'animapet',
    version: '1.0.0',
    trigger: action.triggerKey,
    loop: true,
    render: {
      frameSize: 480,
      quality: 80,
    },
    files: {
      video: 'video.mp4',
    },
    video: {
      width: 960,
      height: 960,
      fps: 30.0,
      durationMs: action.durationMs,
      color: {
        keyColor: action.keyColor || '0x00FF00',
        similarity: 0.08,
        blend: 0.12,
        despill: 'green',
        watermarkMask: false,
      },
    },
  };

  const buffer = await new Promise<Buffer>((resolve, reject) => {
    const archive = new ZipArchive({ zlib: { level: 6 } });
    const chunks: Buffer[] = [];
    archive.on('data', (chunk: Buffer) => chunks.push(chunk));
    archive.on('warning', (err) => {
      if (err.code !== 'ENOENT') reject(err);
    });
    archive.on('error', reject);
    archive.on('end', () => resolve(Buffer.concat(chunks)));

    archive.append(Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8'), {
      name: 'action.json',
    });
    archive.append(fs.createReadStream(action.cutPath), { name: 'video.mp4' });
    void archive.finalize();
  });

  const filenames = petPackFilenames(petName, species, action.actionId, action.name);
  return {
    buffer,
    asciiFilename: filenames.asciiFilename,
    utf8Filename: filenames.utf8Filename,
    manifest,
  };
}

export function contentDispositionAttachment(asciiName: string, utf8Name: string): string {
  const ascii = asciiName.replace(/["\\\r\n]/g, '_');
  const encoded = encodeURIComponent(utf8Name).replace(/['()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

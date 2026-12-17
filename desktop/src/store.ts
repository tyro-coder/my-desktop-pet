import { invoke } from "@tauri-apps/api/core";

/**
 * Shared reminder state for both 小宠 windows.
 *
 * The pet window (`main.ts`) and the reminder settings window (`settings.ts`)
 * read and write the same JSON document through the Rust backend
 * (`get_settings` / `set_settings`), which persists it in the app config dir and
 * broadcasts `animapet://settings-changed` so the other window can refresh.
 */

export type ReminderKind = "sedentary" | "water" | "lunch" | "offWork";

/** A user-defined reminder: fires a custom message at a fixed time each day. */
export interface CustomReminder {
  /** Stable id (uuid-ish) used as the snooze/fire key. */
  id: string;
  /** Master switch for this reminder. */
  enabled: boolean;
  /** Bubble text shown when the reminder fires. */
  text: string;
  /** Time of day to fire, `HH:mm`. */
  time: string;
  /** `true`: fire every day; `false`: fire once then auto-disable. */
  repeat: boolean;
  /** Action key bound to this reminder (empty = no binding). */
  actionKey: string;
}

/** User-configurable trigger -> action bindings. */
export interface InteractionToastTexts {
  singleClick: string[];
  doubleClick: string[];
}

export interface TriggerBindings {
  /** Default/idle action. */
  idle: string;
  singleClick: string;
  doubleClick: string;
  /** Screen unlocked, back to desktop. */
  wake: string;
  /** OS shutdown / restart / logout intercepted. */
  shutdown: string;
  reminders: {
    sedentary: string;
    water: string;
    lunch: string;
    offWork: string;
  };
}

export interface ReminderSettings {
  /** How long "稍后提醒" pushes a reminder back, in minutes. */
  snoozeMin: number;
  sedentary: { enabled: boolean; intervalMin: number };
  water: { enabled: boolean; goal: number };
  lunch: { enabled: boolean; time: string };
  offWork: { enabled: boolean; time: string };
  /** User-defined reminders. */
  custom: CustomReminder[];
}

export interface WaterState {
  date: string;
  cups: number;
}

export interface FiredState {
  date: string;
  lunch: boolean;
  offWork: boolean;
}

export interface SettingsState {
  reminders: ReminderSettings;
  bindings: TriggerBindings;
  toasts: InteractionToastTexts;
  water: WaterState;
  fired: FiredState;
}

/** Emitted by the backend every time the settings document is written. */
export const EVENT_SETTINGS = "animapet://settings-changed";

export const DEFAULT_REMINDERS: ReminderSettings = {
  snoozeMin: 15,
  sedentary: { enabled: true, intervalMin: 120 },
  water: { enabled: true, goal: 8 },
  lunch: { enabled: false, time: "12:00" },
  offWork: { enabled: false, time: "18:00" },
  custom: [],
};

export const DEFAULT_BINDINGS: TriggerBindings = {
  idle: "",
  singleClick: "",
  doubleClick: "",
  wake: "",
  shutdown: "",
  reminders: { sedentary: "", water: "", lunch: "", offWork: "" },
};

export const DEFAULT_TOASTS: InteractionToastTexts = {
  singleClick: ["喵～", "摸摸头", "叫我干嘛呀？", "在呢在呢～"],
  doubleClick: ["双击收到！", "陪你玩一会儿吧～", "今天也要开心呀", "再点一下试试？"],
};

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

export function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function clampInt(raw: string, lo: number, hi: number, fallback: number): number {
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
}

/** Fill in defaults and drop counters left over from a previous day. */
function normalize(raw: Partial<SettingsState>): SettingsState {
  const rem: Partial<ReminderSettings> = raw.reminders ?? {};
  const day = today();
  const water = raw.water;
  const fired = raw.fired;
  const rawBindings = (raw.bindings ?? {}) as Partial<TriggerBindings>;
  const rawRem = (rawBindings.reminders ?? {}) as Partial<TriggerBindings["reminders"]>;
  const rawToasts = (raw.toasts ?? {}) as Partial<InteractionToastTexts>;
  const toastList = (v: unknown, fallback: string[]): string[] =>
    Array.isArray(v)
      ? v.map((x) => String(x).trim()).filter((x) => x.length > 0)
      : [...fallback];
  // Migrate the old lunch/offWork reminder-level actionKey fields if present.
  const legacyRem: Record<string, unknown> = rem as Record<string, unknown>;
  const legacyLunch = str((legacyRem.lunch as Record<string, unknown> | undefined)?.actionKey);
  const legacyOff = str((legacyRem.offWork as Record<string, unknown> | undefined)?.actionKey);
  return {
    reminders: {
      snoozeMin: Number.isFinite(rem.snoozeMin)
        ? Math.min(120, Math.max(1, Math.round(rem.snoozeMin as number)))
        : DEFAULT_REMINDERS.snoozeMin,
      sedentary: { ...DEFAULT_REMINDERS.sedentary, ...rem.sedentary },
      water: { ...DEFAULT_REMINDERS.water, ...rem.water },
      lunch: { ...DEFAULT_REMINDERS.lunch, ...rem.lunch },
      offWork: { ...DEFAULT_REMINDERS.offWork, ...rem.offWork },
      custom: Array.isArray(rem.custom)
        ? rem.custom
            .map((c: Partial<CustomReminder>) => ({
              id: String(c.id ?? ""),
              enabled: !!c.enabled,
              text: String(c.text ?? ""),
              time: String(c.time ?? "09:00"),
              repeat: c.repeat !== false,
              actionKey: str(c.actionKey),
            }))
            .filter((c) => c.id && c.text)
        : [],
    },
    bindings: {
      idle: str(rawBindings.idle),
      singleClick: str(rawBindings.singleClick),
      doubleClick: str(rawBindings.doubleClick),
      wake: str(rawBindings.wake),
      shutdown: str(rawBindings.shutdown),
      reminders: {
        sedentary: str(rawRem.sedentary),
        water: str(rawRem.water),
        lunch: str(rawRem.lunch) || legacyLunch,
        offWork: str(rawRem.offWork) || legacyOff,
      },
    },
    toasts: {
      singleClick: toastList(rawToasts.singleClick, DEFAULT_TOASTS.singleClick),
      doubleClick: toastList(rawToasts.doubleClick, DEFAULT_TOASTS.doubleClick),
    },
    water:
      water && water.date === day && Number.isFinite(water.cups)
        ? { date: day, cups: water.cups }
        : { date: day, cups: 0 },
    fired:
      fired && fired.date === day
        ? { date: day, lunch: !!fired.lunch, offWork: !!fired.offWork }
        : { date: day, lunch: false, offWork: false },
  };
}

export async function loadSettings(): Promise<SettingsState> {
  let raw: Partial<SettingsState> = {};
  try {
    raw = JSON.parse(await invoke<string>("get_settings")) as Partial<SettingsState>;
  } catch {
    raw = {};
  }
  return normalize(raw);
}

export async function saveSettings(state: SettingsState): Promise<void> {
  try {
    await invoke("set_settings", { json: JSON.stringify(state) });
  } catch (err) {
    console.error("saveSettings failed", err);
    throw err;
  }
}

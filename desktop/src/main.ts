import { emit, listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow, LogicalPosition, LogicalSize } from "@tauri-apps/api/window";
import { PetRenderer, prefetchSource, forgetPack, type ClipSource } from "./player";
import { EVENT_REGISTRY, getRegistry, type Entry } from "./registry";
import {
  EVENT_SETTINGS,
  loadSettings,
  pad2,
  saveSettings,
  today,
  type CustomReminder,
  type ReminderKind,
  type SettingsState,
} from "./store";

/**
 * 小宠 - desktop pet front-end.
 *
 * Renders pre-rendered transparent clips (720x720 animated WebP with an alpha
 * channel) inside a frameless, always-on-top, transparent window. Which
 * actions exist comes from the backend registry (`get_registry`), so packs can
 * be imported/removed at runtime without a recompile.
 *
 * Interaction
 *  - drag the pet            -> move the window
 *  - single click            -> no-op (clicking never triggers an action)
 *  - right click             -> disabled: the pet window has no context menu
 *  - no actions installed    -> a dashed placeholder box is shown; clicking it
 *                               opens the "import action pack" dialog
 *  - tray icon menu          -> size / action / action packs / click-through /
 *                               reminder settings (separate window) / about / quit
 *
 * Reminder settings live in their own window (`settings.html`, opened from the
 * tray); both windows share one settings document through the Rust backend.
 *
 * Every clip is a seamless loop (first frame == last frame), so once an action
 * is picked it stays on screen and simply keeps looping until another is picked.
 */

const win = getCurrentWindow();

/** The three fixed pet sizes offered by the tray menu. */
const SIZES = [120, 180, 240] as const;
const DEFAULT_SIZE = 180;
const SIZE_KEY = "animapet.size";
/** Old 160/220/300 tiers -> new 120/180/240 tiers, so saved choices keep their label. */
const LEGACY_SIZE_MAP: Record<number, number> = { 160: 120, 220: 180, 300: 240 };
const DRAG_THRESHOLD = 4;

/** Extra height added above the pet while a reminder bubble is open, so the
 * bubble's top glow is not clipped by the window edge. The window grows upward
 * and the pet stays pinned to the bottom. */
const BUBBLE_EXTRA_H = 70;

const pet = document.getElementById("pet")!;
/** Renders the pet: a WebGL canvas for frame-carrier clips, `<img>`s otherwise. */
const renderer = new PetRenderer(document.getElementById("stage")!);
const hud = document.getElementById("hud")!;
const bubble = document.getElementById("bubble")!;
const bubbleText = document.getElementById("bubble-text")!;
const bubbleActions = document.getElementById("bubble-actions")!;
const emptyBox = document.getElementById("empty")!;
const transcodeBox = document.getElementById("transcode")!;
const transcodeTitle = document.getElementById("transcode-title")!;
const transcodeFill = document.getElementById("transcode-fill")!;
const transcodeDetail = document.getElementById("transcode-detail")!;
const interactionToast = document.getElementById("interaction-toast")!;
const shutdownBox = document.getElementById("shutdown")!;
const shutdownDetail = document.getElementById("shutdown-detail")!;
const shutdownCancel = document.getElementById("shutdown-cancel") as HTMLButtonElement;
const shutdownConfirm = document.getElementById("shutdown-confirm") as HTMLButtonElement;

// ---------------------------------------------------------------- state ----

let size = readStoredSize();
let currentSource: ClipSource | null = null; // clip source currently on screen
let registry: Entry[] = []; // every playable action, from the backend
let pinnedKey: string | null = null; // user-picked action ("<packId>.<actionId>")

// --------------------------------------------------------------- helpers ---

/** Snap an arbitrary value to the closest of the three allowed sizes. */
function snapSize(v: number): number {
  return SIZES.reduce((best, s) => (Math.abs(s - v) < Math.abs(best - v) ? s : best), SIZES[0]);
}

function readStoredSize(): number {
  const raw = Number.parseInt(localStorage.getItem(SIZE_KEY) ?? "", 10);
  if (!Number.isFinite(raw)) return DEFAULT_SIZE;
  if (raw in LEGACY_SIZE_MAP) {
    const migrated = LEGACY_SIZE_MAP[raw];
    localStorage.setItem(SIZE_KEY, String(migrated));
    return migrated;
  }
  return snapSize(raw);
}

let hudTimer: number | undefined;
function showHud(text: string): void {
  // The bubble and the HUD both live at the top edge; the bubble wins.
  if (bubbleVisible()) return;
  hud.textContent = text;
  hud.classList.add("show");
  if (hudTimer !== undefined) window.clearTimeout(hudTimer);
  hudTimer = window.setTimeout(() => hud.classList.remove("show"), 900);
}

// ------------------------------------------------------------------ size ---

let queuedSize: number | null = null;
let resizing = false;

async function applySize(next: number, persist = true): Promise<void> {
  size = snapSize(Math.round(next));
  if (persist) localStorage.setItem(SIZE_KEY, String(size));

  // Keep the tray check marks in sync (also covers the boot size).
  void emit("animapet://size", size);

  if (resizing) {
    queuedSize = size;
    return;
  }

  resizing = true;
  try {
    let target: number | null = size;
    while (target !== null) {
      queuedSize = null;
      // The window is always `size + BUBBLE_EXTRA_H` tall: the bottom `size` px
      // holds the pet (pinned to the bottom via CSS), the top band is reserved
      // for the reminder bubble so its glow is never clipped. No runtime resize
      // is needed when the bubble opens/closes.
      await win.setSize(new LogicalSize(target, target + BUBBLE_EXTRA_H));
      target = queuedSize;
    }
  } catch (err) {
    console.error("setSize failed", err);
  } finally {
    resizing = false;
  }
}

// ------------------------------------------------------------- animation ---

function entryByKey(key: string): Entry | undefined {
  return registry.find((e) => e.key === key);
}

/** Resolve an action key from settings bindings. */
function boundEntry(key: string | undefined): Entry | undefined {
  return key ? entryByKey(key) : undefined;
}

/** Keys of actions bound to any special trigger/reminder (not resident). */
function specialBoundKeys(): Set<string> {
  const keys = new Set<string>();
  const b = state.bindings;
  for (const k of [b.singleClick, b.doubleClick, b.wake, b.shutdown]) {
    if (k) keys.add(k);
  }
  for (const k of Object.values(b.reminders)) {
    if (k) keys.add(k);
  }
  for (const c of state.reminders.custom) {
    if (c.actionKey) keys.add(c.actionKey);
  }
  return keys;
}

/** All resident actions: every action not specially bound. If none are left,
 *  fall back to the user-chosen default action (or the first installed one). */
function idlePool(): Entry[] {
  if (!state) return [];
  const bound = specialBoundKeys();
  const pool = registry.filter((e) => !bound.has(e.key));
  if (pool.length > 0) return pool;
  const fallback = boundEntry(state.bindings.idle) ?? registry[0];
  return fallback ? [fallback] : [];
}

/** Next resident action after the one currently on screen (rotates through pool). */
function nextIdleEntry(): Entry | undefined {
  const pool = idlePool();
  if (pool.length === 0) return undefined;
  const currentEntry = registry.find((e) => sameSource(e.source, currentSource));
  if (currentEntry) {
    const i = pool.findIndex((e) => e.key === currentEntry.key);
    if (i >= 0) return pool[(i + 1) % pool.length];
  }
  return pool[0];
}

let idleRotationTimer: number | undefined;

function clearIdleRotation(): void {
  if (idleRotationTimer !== undefined) {
    window.clearTimeout(idleRotationTimer);
    idleRotationTimer = undefined;
  }
}

function scheduleIdleRotation(entry: Entry): void {
  clearIdleRotation();
  if (idlePool().length <= 1) return;
  const total = entry.source.durationsMs?.reduce((a, b) => a + b, 0) ?? 5000;
  idleRotationTimer = window.setTimeout(() => {
    idleRotationTimer = undefined;
    if (!pinnedKey && reminderActionKey === null && interactionActionKey === null && !shutdownActive) {
      goIdle();
    }
  }, Math.max(1500, total));
}

/** Two sources address the same clip (same pack, same carrier path). */
function sameSource(a: ClipSource | null, b: ClipSource | null): boolean {
  if (!a || !b) return a === b;
  return (
    a.kind === b.kind &&
    a.packId === b.packId &&
    a.file === b.file &&
    a.framesDir === b.framesDir
  );
}

/**
 * Show a clip, cross-fading from whatever is on screen.
 *
 * The renderer keeps the current clip on screen until the new one's first frame
 * is ready, then fades between them — inside the shader when both clips carry
 * frames (no decode, no jank), via CSS for the `<img>` path and cross-carrier
 * switches.
 */
function showSource(source: ClipSource): void {
  clearIdleRotation();
  if (sameSource(source, currentSource)) return;
  currentSource = source;
  void renderer.show(source);
}

/** Action temporarily forced while a reminder bubble with an action binding is open. */
let reminderActionKey: string | null = null;

/** Action temporarily forced by a non-blocking interaction trigger (loops once). */
let interactionActionKey: string | null = null;
let interactionTimer: number | undefined;

/** Action shown while the shutdown confirmation modal is open. */
let shutdownActionKey: string | null = null;

/** Show the current action: reminder, shutdown modal, interaction, pinned, then resident pool. */
function goIdle(): void {
  clearIdleRotation();
  const forced =
    (reminderActionKey ? entryByKey(reminderActionKey) : undefined) ??
    (shutdownActionKey ? entryByKey(shutdownActionKey) : undefined) ??
    (interactionActionKey ? entryByKey(interactionActionKey) : undefined) ??
    (pinnedKey ? entryByKey(pinnedKey) : undefined);
  if (forced) {
    showSource(forced.source);
    return;
  }
  const entry = nextIdleEntry();
  if (entry) {
    showSource(entry.source);
    scheduleIdleRotation(entry);
  } else {
    // No playable action left: clear the stage so the transparent window
    // does not keep drawing deleted textures (which renders black).
    currentSource = null;
    renderer.clear();
  }
}

function clearInteraction(): void {
  if (interactionTimer !== undefined) {
    window.clearTimeout(interactionTimer);
    interactionTimer = undefined;
  }
  interactionActionKey = null;
}

/** Switch to a menu action; it becomes the loop the pet stays on. */
function runAction(key: string): void {
  const entry = entryByKey(key);
  if (!entry) return;
  clearInteraction();
  pinnedKey = key;
  showSource(entry.source);
}

/** Play an interaction-bound action for one loop, then return to regular idle. */
function startInteractionAction(key: string): void {
  const entry = entryByKey(key);
  if (!entry) return;
  clearInteraction();
  interactionActionKey = key;
  showSource(entry.source);
  const loopMs = entry.source.durationsMs?.reduce((a, b) => a + b, 0) ?? 5000;
  interactionTimer = window.setTimeout(() => {
    interactionTimer = undefined;
    interactionActionKey = null;
    goIdle();
  }, Math.max(1000, loopMs));
}

type InteractionTrigger = "singleClick" | "doubleClick" | "wake" | "shutdown";

/** Play the action bound to a trigger. Unbound triggers keep the previous action. */
function playTrigger(trigger: Exclude<InteractionTrigger, "shutdown">): void {
  const key = state?.bindings?.[trigger] ?? "";
  const entry = boundEntry(key);
  if (!entry) return;
  startInteractionAction(entry.key);
}

/** Switch to the action bound to the current reminder; invalid bindings are ignored. */
function startReminderAction(key: string): void {
  const entry = key ? entryByKey(key) : undefined;
  if (!entry) {
    reminderActionKey = null;
    goIdle();
    return;
  }
  clearInteraction();
  reminderActionKey = key;
  showSource(entry.source);
}

/** Restore the user's normal action after the reminder bubble closes. */
function endReminderAction(): void {
  if (reminderActionKey === null) return;
  reminderActionKey = null;
  goIdle();
}

// ------------------------------------------------------------ interaction --

let pressX = 0;
let pressY = 0;
let pressed = false;
let dragged = false;
let dragging = false;
/** Offset from screen pointer (CSS px) to the window's logical top-left. */
let dragOffset: { x: number; y: number } | null = null;
let dragFrame = 0;
let pendingDrag: { x: number; y: number } | null = null;

function applyQueuedDrag(): void {
  const pos = pendingDrag;
  pendingDrag = null;
  if (!pos) return;
  void win.setPosition(new LogicalPosition(pos.x, pos.y)).catch((err) => {
    console.error("setPosition failed", err);
  });
}

// The pet window has no menus: swallow the webview context menu entirely.
window.addEventListener("contextmenu", (e) => e.preventDefault());

pet.addEventListener("mousedown", (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  pressX = e.screenX;
  pressY = e.screenY;
  pressed = true;
  dragged = false;
  dragOffset = null;
  // Move the window ourselves instead of win.startDragging(): a native window
  // drag lets macOS show its screen-edge tiling/zoom preview.
  const downX = e.screenX;
  const downY = e.screenY;
  void Promise.all([win.outerPosition(), win.scaleFactor()])
    .then(([pos, scale]) => {
      if (!pressed) return;
      dragOffset = { x: downX - pos.x / scale, y: downY - pos.y / scale };
    })
    .catch((err) => console.error("drag anchor failed", err));
});

window.addEventListener("mousemove", (e) => {
  if (!pressed) return;
  if (!dragged) {
    if (
      Math.abs(e.screenX - pressX) <= DRAG_THRESHOLD &&
      Math.abs(e.screenY - pressY) <= DRAG_THRESHOLD
    ) {
      return;
    }
    dragged = true;
    dragging = true;
    pet.classList.add("dragging");
  }
  if (!dragOffset) return;
  pendingDrag = {
    x: Math.round(e.screenX - dragOffset.x),
    y: Math.round(e.screenY - dragOffset.y),
  };
  if (!dragFrame) {
    dragFrame = requestAnimationFrame(() => {
      dragFrame = 0;
      applyQueuedDrag();
    });
  }
});

function endDrag(): void {
  pressed = false;
  dragged = false;
  if (dragFrame) {
    cancelAnimationFrame(dragFrame);
    dragFrame = 0;
  }
  dragOffset = null;
  if (dragging) {
    dragging = false;
    pet.classList.remove("dragging");
  }
  applyQueuedDrag();
}
let singleClickTimer: number | undefined;
let interactionToastTimer: number | undefined;
const lastToastIndex: Record<"singleClick" | "doubleClick", number> = {
  singleClick: -1,
  doubleClick: -1,
};

/** Show a random configured toast text for the interaction scene. */
function showInteractionToast(scene: "singleClick" | "doubleClick"): void {
  const texts = state?.toasts?.[scene] ?? [];
  if (texts.length === 0) return;
  let idx = Math.floor(Math.random() * texts.length);
  if (texts.length > 1 && idx === lastToastIndex[scene]) {
    idx = (idx + 1) % texts.length;
  }
  lastToastIndex[scene] = idx;
  interactionToast.textContent = texts[idx];
  interactionToast.classList.add("show");
  if (interactionToastTimer !== undefined) window.clearTimeout(interactionToastTimer);
  interactionToastTimer = window.setTimeout(() => {
    interactionToastTimer = undefined;
    interactionToast.classList.remove("show");
  }, 2200);
}

function handlePetClick(): void {
  if (singleClickTimer !== undefined) {
    window.clearTimeout(singleClickTimer);
    singleClickTimer = undefined;
    showInteractionToast("doubleClick");
    playTrigger("doubleClick");
    return;
  }
  singleClickTimer = window.setTimeout(() => {
    singleClickTimer = undefined;
    showInteractionToast("singleClick");
    playTrigger("singleClick");
  }, 250);
}

window.addEventListener("mouseup", (e) => {
  const wasClick = pressed && !dragging && e.button === 0;
  endDrag();
  if (wasClick) handlePetClick();
});
window.addEventListener("blur", endDrag);

// Empty-state box: clicking it opens the import dialog.
emptyBox.addEventListener("click", () => void importPack());
emptyBox.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    void importPack();
  }
});

// ----------------------------------------------------------- transcode ---

const EVENT_TRANSCODE = "animapet://transcode-progress";

interface TranscodeEvent {
  phase: "start" | "running" | "packDone" | "done" | "queueDone" | "error";
  packId?: string;
  packName?: string;
  actionId?: string;
  actionName?: string;
  actionIndex?: number;
  actionCount?: number;
  packIndex?: number;
  packCount?: number;
  done?: number;
  total?: number;
  ok?: boolean;
  message?: string;
}

let queueIndex = 1;
let queueCount = 1;

function hideTranscode(): void {
  transcodeBox.classList.add("hidden");
}

void listen<TranscodeEvent>(EVENT_TRANSCODE, (event) => {
  const p = event.payload;
  if (p.phase === "queueDone") {
    hideTranscode();
    return;
  }
  if (p.phase === "start") {
    queueIndex = p.packIndex ?? 1;
    queueCount = p.packCount ?? 1;
    transcodeBox.classList.remove("hidden");
    transcodeTitle.textContent = `正在导入 ${queueIndex}/${queueCount}`;
    transcodeFill.style.width = "0%";
    transcodeDetail.textContent = p.packName ?? "";
    return;
  }
  if (p.phase === "packDone") {
    if (!p.ok) {
      showHud(`导入失败：${p.packName ?? ""}`);
    }
    transcodeFill.style.width = "100%";
    return;
  }
  if (p.phase !== "running") {
    hideTranscode();
    return;
  }
  const done = p.done ?? 0;
  const total = Math.max(1, p.total ?? 1);
  const pct = Math.max(0, Math.min(100, (done / total) * 100));
  transcodeBox.classList.remove("hidden");
  transcodeTitle.textContent = `正在导入 ${queueIndex}/${queueCount}`;
  transcodeFill.style.width = `${pct.toFixed(1)}%`;
  transcodeDetail.textContent = `${p.packName ?? p.packId ?? ""} · ${done}/${total} 帧`;
});

// ---------------------------------------------------------- menu bridge ----

type MenuCommand =
  | { type: "size"; value: string | number }
  | { type: "action"; value: string }
  | { type: "passthrough"; value: boolean }
  | { type: "trigger"; value: string }
  | { type: "shutdown" };

void listen<MenuCommand>("animapet://command", (event) => {
  const cmd = event.payload;
  switch (cmd.type) {
    case "size":
      void applySize(Number(cmd.value));
      break;
    case "action":
      runAction(String(cmd.value));
      break;
    case "trigger":
      if (cmd.value === "wake") playTrigger("wake");
      break;
    case "shutdown":
      onShutdownRequested();
      break;
    case "passthrough":
      showHud(cmd.value ? "固定位置：开" : "固定位置：关");
      break;
  }
});

// ----------------------------------------------------------- shutdown ---

let shutdownActive = false;
let shutdownCountdown: number | undefined;

function finishShutdown(allow: boolean): void {
  if (!shutdownActive) return;
  shutdownActive = false;
  if (shutdownCountdown !== undefined) {
    window.clearInterval(shutdownCountdown);
    shutdownCountdown = undefined;
  }
  shutdownBox.classList.add("hidden");
  void invoke("respond_shutdown", { allow });
  shutdownActionKey = null;
  if (!allow) {
    goIdle();
  }
}

function onShutdownRequested(): void {
  if (shutdownActive) return;
  shutdownActive = true;
  clearInteraction();
  const entry = boundEntry(state?.bindings?.shutdown);
  shutdownActionKey = entry ? entry.key : null;
  if (entry) {
    showSource(entry.source);
  }
  let left = 10;
  shutdownDetail.textContent = `${left} 秒后自动确认`;
  shutdownBox.classList.remove("hidden");
  shutdownCountdown = window.setInterval(() => {
    left -= 1;
    if (left <= 0) {
      finishShutdown(true);
      return;
    }
    shutdownDetail.textContent = `${left} 秒后自动确认`;
  }, 1000);
}

shutdownConfirm.addEventListener("click", () => finishShutdown(true));
shutdownCancel.addEventListener("click", () => finishShutdown(false));

// ------------------------------------------------------------- reminders ---

/** Water nudges repeat on this cadence while the daily goal is unmet. */
const WATER_INTERVAL_MS = 60 * 60 * 1000;
/** How often the reminder clock is checked. */
const TICK_MS = 30 * 1000;

/** Length of "稍后提醒", in ms, from the current settings. */
function snoozeMs(): number {
  return state.reminders.snoozeMin * 60_000;
}

/** Label for the "稍后提醒" button, showing the configured delay. */
function snoozeLabel(): string {
  return `稍后提醒 (+${state.reminders.snoozeMin}min)`;
}

/** Shared reminder state (also edited by the settings window). */
let state: SettingsState;

function saveState(): void {
  void saveSettings(state);
}

/** Reset per-day counters when the calendar day rolls over. */
function rollover(): void {
  const day = today();
  let dirty = false;
  if (state.water.date !== day) {
    state.water = { date: day, cups: 0 };
    dirty = true;
  }
  if (state.fired.date !== day) {
    state.fired = { date: day, lunch: false, offWork: false };
    dirty = true;
  }
  if (dirty) {
    firedCustom = new Set();
    saveState();
  }
}

let nextSedentaryAt = Infinity;
let nextWaterAt = Infinity;
/** Snooze timestamps keyed by reminder kind or custom-reminder id. */
const snoozeAt: Record<string, number> = {};
/** Custom-reminder ids that already fired today (daily fire-once). */
let firedCustom = new Set<string>();

/** Re-arm the interval timers relative to "now" (boot / settings change). */
function armTimers(): void {
  const now = Date.now();
  const r = state.reminders;
  nextSedentaryAt = r.sedentary.enabled ? now + r.sedentary.intervalMin * 60_000 : Infinity;
  nextWaterAt = r.water.enabled ? now + WATER_INTERVAL_MS : Infinity;
}

// --------------------------------------------------------------- bubble ----

interface BubbleAction {
  label: string;
  onClick: () => void;
}

let bubbleTimer: number | undefined;
let bubbleHideTimer: number | undefined;

/** Strong-reminder attention loop: while the bubble is visible, play the 3s
 * lift/glow animation immediately and repeat it every 30s. Cleared on dismiss. */
const BUBBLE_ATTENTION_MS = 3_000;
let bubbleFlashInterval: number | undefined;
let bubbleFlashTimeout: number | undefined;

function startBubbleFlash(): void {
  stopBubbleFlash();
  const trigger = (): void => {
    if (!bubble.classList.contains("show")) return;
    // Remove + force reflow so a repeat trigger restarts the CSS animation.
    bubble.classList.remove("flash");
    void bubble.offsetWidth;
    bubble.classList.add("flash");
    if (bubbleFlashTimeout !== undefined) window.clearTimeout(bubbleFlashTimeout);
    bubbleFlashTimeout = window.setTimeout(() => {
      bubble.classList.remove("flash");
      bubbleFlashTimeout = undefined;
    }, BUBBLE_ATTENTION_MS);
  };
  trigger(); // play once immediately
  bubbleFlashInterval = window.setInterval(trigger, 30_000);
}

function stopBubbleFlash(): void {
  if (bubbleFlashInterval !== undefined) {
    window.clearInterval(bubbleFlashInterval);
    bubbleFlashInterval = undefined;
  }
  if (bubbleFlashTimeout !== undefined) {
    window.clearTimeout(bubbleFlashTimeout);
    bubbleFlashTimeout = undefined;
  }
  bubble.classList.remove("flash");
}

/** Is a reminder bubble currently on screen? */
function bubbleVisible(): boolean {
  return bubble.classList.contains("show");
}

function showBubble(opts: { text: string; actions?: BubbleAction[]; autoHideMs?: number }): void {
  hud.classList.remove("show");
  bubbleText.textContent = opts.text;

  const actions = opts.actions ?? [];
  bubbleActions.replaceChildren(
    ...actions.map((a) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = a.label;
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        a.onClick();
      });
      return btn;
    }),
  );
  bubbleActions.classList.toggle("empty", actions.length === 0);

  if (bubbleHideTimer !== undefined) window.clearTimeout(bubbleHideTimer);
  bubble.classList.remove("hidden");
  void bubble.offsetWidth; // flush layout so the fade-in transition actually runs
  bubble.classList.add("show");

  if (bubbleTimer !== undefined) window.clearTimeout(bubbleTimer);
  // By default the bubble stays open until the user dismisses it (via a button
  // or by clicking the bubble itself); pass `autoHideMs` to auto-close.
  const ttl = opts.autoHideMs ?? 0;
  if (ttl > 0) bubbleTimer = window.setTimeout(dismissBubble, ttl);

  // Start the strong-reminder border flash (every 30s, on for 5s).
  startBubbleFlash();
}

function dismissBubble(): void {
  endReminderAction();
  if (bubbleTimer !== undefined) {
    window.clearTimeout(bubbleTimer);
    bubbleTimer = undefined;
  }
  stopBubbleFlash();
  bubble.classList.remove("show");
  if (bubbleHideTimer !== undefined) window.clearTimeout(bubbleHideTimer);
  bubbleHideTimer = window.setTimeout(() => {
    if (!bubble.classList.contains("show")) bubble.classList.add("hidden");
  }, 200);
}

// ------------------------------------------------------- reminder firing ---

function addCup(): void {
  rollover();
  state.water.cups += 1;
  saveState();
}

function fireWaterBubble(): void {
  const render = (): void => {
    const goal = state.reminders.water.goal;
    const cups = state.water.cups;
    showBubble({
      text:
        cups >= goal
          ? `今日喝水达标啦 ${cups}/${goal} 杯，真棒～`
          : `记得喝水哦，今天 ${cups}/${goal} 杯`,
      actions: [
        {
          label: "＋1 杯",
          onClick: () => {
            addCup();
            render();
          },
        },
        { label: "我知道了", onClick: dismissBubble },
      ],
    });
  };
  render();
}

function fire(kind: ReminderKind): void {
  // A new reminder bubble replaces any previous one, so release its bound action.
  endReminderAction();
  clearInteraction();
  switch (kind) {
    case "sedentary":
      showBubble({
        text: "坐太久啦，起来活动一下～",
        actions: [
          { label: "我知道了", onClick: dismissBubble },
          {
            label: snoozeLabel(),
            onClick: () => {
              snoozeAt.sedentary = Date.now() + snoozeMs();
              dismissBubble();
            },
          },
        ],
      });
      startReminderAction(state.bindings.reminders.sedentary);
      break;
    case "water":
      fireWaterBubble();
      startReminderAction(state.bindings.reminders.water);
      break;
    case "lunch":
      showBubble({
        text: `午饭时间到啦（${state.reminders.lunch.time}），去吃饭吧～`,
        actions: [
          { label: "我知道了", onClick: dismissBubble },
          {
            label: snoozeLabel(),
            onClick: () => {
              snoozeAt.lunch = Date.now() + snoozeMs();
              dismissBubble();
            },
          },
        ],
      });
      startReminderAction(state.bindings.reminders.lunch);
      break;
    case "offWork":
      showBubble({
        text: "下班时间到啦，今天辛苦啦！",
        actions: [
          { label: "我知道了", onClick: dismissBubble },
          {
            label: snoozeLabel(),
            onClick: () => {
              snoozeAt.offWork = Date.now() + snoozeMs();
              dismissBubble();
            },
          },
        ],
      });
      startReminderAction(state.bindings.reminders.offWork);
      break;
  }
}

/** Fire a user-defined reminder and (for non-repeating ones) disable it after. */
function fireCustom(c: CustomReminder): void {
  endReminderAction();
  clearInteraction();
  showBubble({
    text: c.text,
    actions: [
      { label: "我知道了", onClick: dismissBubble },
      {
        label: snoozeLabel(),
        onClick: () => {
          snoozeAt[c.id] = Date.now() + snoozeMs();
          dismissBubble();
        },
      },
    ],
  });
  if (!c.repeat) {
    const target = state.reminders.custom.find((x) => x.id === c.id);
    if (target) {
      target.enabled = false;
      saveState();
    }
  }
  startReminderAction(c.actionKey || "");
}

function tick(): void {
  rollover();

  const now = Date.now();
  const clock = `${pad2(new Date().getHours())}:${pad2(new Date().getMinutes())}`;
  const r = state.reminders;

  // Wall-clock reminders fire once per day at their configured minute.
  if (r.lunch.enabled && !state.fired.lunch && clock === r.lunch.time) {
    state.fired.lunch = true;
    saveState();
    fire("lunch");
  }
  if (r.offWork.enabled && !state.fired.offWork && clock === r.offWork.time) {
    state.fired.offWork = true;
    saveState();
    fire("offWork");
  }

  // Interval reminders.
  if (r.sedentary.enabled && now >= nextSedentaryAt) {
    nextSedentaryAt = now + r.sedentary.intervalMin * 60_000;
    fire("sedentary");
  }
  if (r.water.enabled && now >= nextWaterAt && state.water.cups < r.water.goal) {
    nextWaterAt = now + WATER_INTERVAL_MS;
    fire("water");
  }

  // Custom (wall-clock) reminders: fire once per day once the configured time
  // has been reached. Use a minutes-since-midnight comparison instead of an
  // exact-minute match so a tick that skips the exact minute still fires.
  const nowMin = new Date().getHours() * 60 + new Date().getMinutes();
  for (const c of r.custom) {
    if (!c.enabled || firedCustom.has(c.id)) continue;
    const [h, m] = c.time.split(":").map((n) => Number.parseInt(n, 10));
    const cMin = h * 60 + m;
    if (nowMin < cMin) continue;
    firedCustom.add(c.id);
    fireCustom(c);
  }

  // Snoozed reminders (built-in kinds + custom ids).
  for (const [key, at] of Object.entries(snoozeAt)) {
    if (at === undefined || now < at) continue;
    delete snoozeAt[key];
    if (key === "sedentary" || key === "water" || key === "lunch" || key === "offWork") {
      fire(key);
    } else {
      const c = r.custom.find((x) => x.id === key);
      if (c) fireCustom(c);
    }
  }
}

function startReminders(): void {
  armTimers();
  window.setInterval(tick, TICK_MS);
  tick();
}

/** Reload the shared state after the settings window wrote it. */
async function onSettingsChanged(): Promise<void> {
  const next = await loadSettings();
  if (JSON.stringify(next) === JSON.stringify(state)) return;
  const remindersChanged = JSON.stringify(next.reminders) !== JSON.stringify(state.reminders);
  state = next;
  if (remindersChanged) {
    armTimers();
    // Check immediately so a just-saved reminder whose time has arrived fires
    // without waiting for the next 30s tick.
    tick();
  }
  // Bindings changed: leave the idle loop if the current action is now
  // specially bound, otherwise refresh the resident rotation.
  if (!pinnedKey && reminderActionKey === null && interactionActionKey === null && !shutdownActive) {
    const pool = idlePool();
    const cur = registry.find((e) => sameSource(e.source, currentSource));
    if (!cur || !pool.some((e) => e.key === cur.key)) {
      goIdle();
    } else {
      scheduleIdleRotation(cur);
    }
  }
}

// -------------------------------------------------------------- registry ---

/** Show the dashed placeholder exactly while no action is installed. */
function renderEmptyState(): void {
  emptyBox.classList.toggle("hidden", registry.length > 0);
}

/** Open the "import action pack" dialog (backend shows the native picker). */
async function importPack(): Promise<void> {
  try {
    await invoke("import_action_pack");
  } catch (err) {
    console.error("import failed", err);
  }
}

/** Re-pull the action registry and warm every clip so switches feel instant. */
async function refreshRegistry(): Promise<void> {
  registry = await getRegistry();
  if (pinnedKey && !entryByKey(pinnedKey)) pinnedKey = null;
  await Promise.all(registry.map((e) => prefetchSource(e.source)));
  renderEmptyState();
}

/** A pack was imported or removed: refresh the list and the current clip. */
async function onRegistryChanged(): Promise<void> {
  const before = registry;
  let next: Entry[];
  try {
    next = await getRegistry();
  } catch (err) {
    console.error("registry refresh failed", err);
    return;
  }

  // Drop cached clips of packs that are no longer installed. Ask the
  // renderer to release its references first, then delete the GPU textures.
  const livePacks = new Set(next.map((e) => e.source.packId));
  const dropped = new Set<string>();
  for (const e of before) {
    const id = e.source.packId;
    if (!livePacks.has(id) && !dropped.has(id)) {
      dropped.add(id);
      renderer.forgetPack(id);
      forgetPack(id);
    }
  }

  registry = next;
  if (pinnedKey && !entryByKey(pinnedKey)) pinnedKey = null;
  if (interactionActionKey && !entryByKey(interactionActionKey)) clearInteraction();
  if (reminderActionKey && !entryByKey(reminderActionKey)) reminderActionKey = null;
  if (shutdownActionKey && !entryByKey(shutdownActionKey)) shutdownActionKey = null;
  void Promise.all(registry.map((e) => prefetchSource(e.source)));
  renderEmptyState();
  goIdle(); // re-resolve the on-screen action against the new registry
}

// ------------------------------------------------------------------ boot ---

async function boot(): Promise<void> {
  state = await loadSettings();
  await listen(EVENT_SETTINGS, () => void onSettingsChanged());
  await listen(EVENT_REGISTRY, () => void onRegistryChanged());
  hideTranscode();

  try {
    await applySize(size, false);
    await refreshRegistry();
    goIdle();
  } catch (err) {
    console.error("boot failed", err);
  }
  startReminders();
}

void boot();

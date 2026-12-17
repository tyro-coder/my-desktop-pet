import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  DEFAULT_REMINDERS,
  EVENT_SETTINGS,
  clampInt,
  loadSettings,
  saveSettings,
  type CustomReminder,
  type SettingsState,
} from "./store";
import { EVENT_REGISTRY, getRegistry, type Entry } from "./registry";

/**
 * 小宠 settings window (macOS-style sidebar + detail panes).
 *
 * Opened from the tray ("设置…"). Panes:
 *  - 通用: start at login
 *  - 内置提醒: sedentary / water / lunch / off-work / snooze
 *  - 自定义提醒: per-user custom reminders
 *
 * Every edit is written straight back to the shared settings document, so the
 * pet picks it up immediately.
 */

let state: SettingsState;
let registry: Entry[] = [];

/** Reminder being edited in the modal (null = modal closed). */
let draft: CustomReminder | null = null;
/** Id of the existing reminder being edited, or null when adding a new one. */
let editingId: string | null = null;

function el<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

/** Generate a reasonably unique id without pulling in a uuid dep. */
function genId(): string {
  return `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/** Carbon icon `edit` (https://icones.js.org/collection/carbon). */
const ICON_EDIT = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M2 26h28v2H2zM25.4 9c.8-.8.8-2 0-2.8l-3.6-3.6c-.8-.8-2-.8-2.8 0l-15 15V24h6.4l15-15zm-5-5L24 7.6l-3 3L17.4 7l3-3zM6 22v-3.6l10-10 3.6 3.6-10 10H6z"/></svg>`;

/** Carbon icon `trash-can` (https://icones.js.org/collection/carbon). */
const ICON_TRASH = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M12 12h2v12h-2zM18 12h2v12h-2z"/><path fill="currentColor" d="M4 6v2h2v20a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8h2V6zm4 22V8h16v20zM12 2h8v2h-8z"/></svg>`;

// ---------------------------------------------------------------- panes ---

function showPane(pane: string): void {
  for (const btn of document.querySelectorAll<HTMLButtonElement>(".nav-item")) {
    btn.classList.toggle("active", btn.dataset.pane === pane);
  }
  for (const section of document.querySelectorAll<HTMLElement>(".pane")) {
    section.classList.toggle("hidden", section.id !== `pane-${pane}`);
  }
}

function bindNav(): void {
  for (const btn of document.querySelectorAll<HTMLButtonElement>(".nav-item")) {
    btn.addEventListener("click", () => {
      const pane = btn.dataset.pane;
      if (pane) showPane(pane);
    });
  }
}

// ------------------------------------------------------- built-in pane ---

function fillActionSelect(
  select: HTMLSelectElement,
  selected: string,
  placeholder = "不绑定（保持当前动作）",
): void {
  const options = [new Option(placeholder, "")];
  for (const entry of registry) {
    options.push(new Option(entry.name, entry.key));
  }
  select.replaceChildren(...options);
  select.value = registry.some((entry) => entry.key === selected) ? selected : "";
}

/** Actions not referenced by any interaction / system / reminder trigger. */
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

function renderActionSelects(): void {
  const b = state.bindings;
  fillActionSelect(el<HTMLSelectElement>("bind-single"), b.singleClick);
  fillActionSelect(el<HTMLSelectElement>("bind-double"), b.doubleClick);
  fillActionSelect(el<HTMLSelectElement>("bind-wake"), b.wake);
  fillActionSelect(el<HTMLSelectElement>("bind-shutdown"), b.shutdown);
  fillActionSelect(el<HTMLSelectElement>("set-sedentary-action"), b.reminders.sedentary);
  fillActionSelect(el<HTMLSelectElement>("set-water-action"), b.reminders.water);
  fillActionSelect(el<HTMLSelectElement>("set-lunch-action"), b.reminders.lunch);
  fillActionSelect(el<HTMLSelectElement>("set-offwork-action"), b.reminders.offWork);

  const bound = specialBoundKeys();
  const pool = registry.filter((entry) => !bound.has(entry.key));
  const poolBox = el<HTMLDivElement>("idle-pool");
  const fallbackBox = el<HTMLDivElement>("idle-fallback");
  if (pool.length > 0) {
    poolBox.replaceChildren(
      ...pool.map((entry) => {
        const chip = document.createElement("span");
        chip.className = "action-chip";
        chip.textContent = entry.name;
        return chip;
      }),
    );
    poolBox.classList.remove("hidden");
    fallbackBox.classList.add("hidden");
  } else {
    poolBox.replaceChildren();
    poolBox.classList.add("hidden");
    fallbackBox.classList.remove("hidden");
    fillActionSelect(el<HTMLSelectElement>("bind-idle"), b.idle, "请选择默认动作");
  }
}

function render(): void {
  const r = state.reminders;
  el<HTMLInputElement>("set-snooze").value = String(r.snoozeMin);
  el<HTMLInputElement>("set-sedentary-on").checked = r.sedentary.enabled;
  el<HTMLInputElement>("set-sedentary-interval").value = String(r.sedentary.intervalMin);
  el<HTMLInputElement>("set-water-on").checked = r.water.enabled;
  el<HTMLInputElement>("set-water-goal").value = String(r.water.goal);
  el<HTMLInputElement>("set-water-cups").value = String(state.water.cups);
  el<HTMLInputElement>("set-lunch-on").checked = r.lunch.enabled;
  el<HTMLInputElement>("set-lunch-time").value = r.lunch.time;
  el<HTMLInputElement>("set-offwork-on").checked = r.offWork.enabled;
  el<HTMLInputElement>("set-offwork-time").value = r.offWork.time;
  el<HTMLTextAreaElement>("set-toast-single").value = state.toasts.singleClick.join("\n");
  el<HTMLTextAreaElement>("set-toast-double").value = state.toasts.doubleClick.join("\n");
  renderActionSelects();
}

function persist(): void {
  void saveSettings(state);
}

async function loadAutostartState(): Promise<void> {
  const checkbox = el<HTMLInputElement>("set-autostart");
  try {
    checkbox.checked = await invoke<boolean>("get_autostart_enabled");
  } catch (err) {
    console.error("get autostart state failed", err);
  }
}

// --------------------------------------------------- custom reminders ---

function renderCustomList(): void {
  const list = el<HTMLDivElement>("custom-list");
  const items = state.reminders.custom;

  if (items.length === 0) {
    list.innerHTML = `<div class="cr-empty">还没有自定义提醒，点下方按钮新增一个。</div>`;
    return;
  }

  list.replaceChildren(
    ...items.map((c, i) => {
      const item = document.createElement("section");
      item.className = "cr-item";

      const head = document.createElement("div");
      head.className = "cr-head";

      const status = document.createElement("span");
      status.className = "cr-status";
      status.textContent = c.enabled ? "已开启" : "已关闭";
      head.appendChild(status);

      const textEl = document.createElement("div");
      textEl.className = "cr-view-text";
      textEl.textContent = c.text || "（无文案）";

      const meta = document.createElement("div");
      meta.className = "cr-view-meta";
      const timeEl = document.createElement("span");
      timeEl.textContent = `⏰ ${c.time}`;
      const repEl = document.createElement("span");
      repEl.textContent = c.repeat ? "每天重复" : "仅一次";
      meta.append(timeEl, repEl);
      const bound = registry.find((e) => e.key === c.actionKey);
      if (bound) {
        const bindEl = document.createElement("span");
        bindEl.textContent = `🎬 ${bound.name}`;
        meta.append(bindEl);
      }

      const actions = document.createElement("div");
      actions.className = "cr-actions";

      const edit = document.createElement("button");
      edit.type = "button";
      edit.className = "cr-edit";
      edit.title = "编辑";
      edit.setAttribute("aria-label", "编辑");
      edit.innerHTML = ICON_EDIT;
      edit.addEventListener("click", () => openCustomModal(c));

      const del = document.createElement("button");
      del.type = "button";
      del.className = "cr-del";
      del.title = "删除";
      del.setAttribute("aria-label", "删除");
      del.innerHTML = ICON_TRASH;
      del.addEventListener("click", () => {
        state.reminders.custom.splice(i, 1);
        persist();
        renderCustomList();
      });

      actions.append(edit, del);

      const main = document.createElement("div");
      main.className = "cr-view-main";
      main.append(head, textEl, meta);

      const view = document.createElement("div");
      view.className = "cr-view";
      view.append(main, actions);

      item.append(view);
      return item;
    }),
  );
  renderActionSelects();
}

// ------------------------------------------------------- edit modal ---

function openCustomModal(existing: CustomReminder | null): void {
  const now = new Date();
  const base: CustomReminder = existing
    ? { ...existing }
    : {
        id: genId(),
        enabled: true,
        text: "",
        time: `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`,
        repeat: true,
        actionKey: "",
      };
  draft = base;
  editingId = existing ? existing.id : null;

  el<HTMLElement>("modal-title").textContent = existing ? "编辑提醒" : "新增提醒";
  el<HTMLInputElement>("modal-text").value = base.text;
  el<HTMLInputElement>("modal-time").value = base.time;
  el<HTMLInputElement>("modal-enabled").checked = base.enabled;
  el<HTMLInputElement>("modal-repeat").checked = base.repeat;
  const modalAction = el<HTMLSelectElement>("modal-action");
  fillActionSelect(modalAction, base.actionKey);

  el<HTMLElement>("modal").classList.remove("hidden");
  const textInput = el<HTMLInputElement>("modal-text");
  if (!base.text) {
    window.setTimeout(() => textInput.focus(), 0);
  }
}

function closeCustomModal(): void {
  draft = null;
  editingId = null;
  el<HTMLElement>("modal").classList.add("hidden");
}

function saveCustomModal(): void {
  if (!draft) return;
  const textInput = el<HTMLInputElement>("modal-text");
  const text = textInput.value.trim();
  if (!text) {
    textInput.focus();
    return;
  }
  draft.text = text;
  draft.time = el<HTMLInputElement>("modal-time").value || "09:00";
  draft.enabled = el<HTMLInputElement>("modal-enabled").checked;
  draft.repeat = el<HTMLInputElement>("modal-repeat").checked;
  draft.actionKey = el<HTMLSelectElement>("modal-action").value;

  const items = state.reminders.custom;
  const idx = items.findIndex((c) => c.id === draft!.id);
  if (idx >= 0) {
    items[idx] = draft;
  } else {
    items.push(draft);
  }
  persist();
  closeCustomModal();
  renderCustomList();
}

function addCustomReminder(): void {
  openCustomModal(null);
}

// ------------------------------------------------------------- binding ---

function bind(): void {
  const snooze = el<HTMLInputElement>("set-snooze");
  snooze.addEventListener("change", () => {
    const v = clampInt(snooze.value, 1, 120, DEFAULT_REMINDERS.snoozeMin);
    state.reminders.snoozeMin = v;
    snooze.value = String(v);
    persist();
  });

  const sedOn = el<HTMLInputElement>("set-sedentary-on");
  sedOn.addEventListener("change", () => {
    state.reminders.sedentary.enabled = sedOn.checked;
    persist();
  });

  const sedInt = el<HTMLInputElement>("set-sedentary-interval");
  sedInt.addEventListener("change", () => {
    const v = clampInt(sedInt.value, 15, 480, DEFAULT_REMINDERS.sedentary.intervalMin);
    state.reminders.sedentary.intervalMin = v;
    sedInt.value = String(v);
    persist();
  });

  const waterOn = el<HTMLInputElement>("set-water-on");
  waterOn.addEventListener("change", () => {
    state.reminders.water.enabled = waterOn.checked;
    persist();
  });

  const waterGoal = el<HTMLInputElement>("set-water-goal");
  waterGoal.addEventListener("change", () => {
    const v = clampInt(waterGoal.value, 1, 30, DEFAULT_REMINDERS.water.goal);
    state.reminders.water.goal = v;
    waterGoal.value = String(v);
    persist();
  });

  const waterCups = el<HTMLInputElement>("set-water-cups");
  waterCups.addEventListener("change", () => {
    const v = clampInt(waterCups.value, 0, 30, state.water.cups);
    state.water.cups = v;
    waterCups.value = String(v);
    persist();
  });

  const lunchOn = el<HTMLInputElement>("set-lunch-on");
  lunchOn.addEventListener("change", () => {
    state.reminders.lunch.enabled = lunchOn.checked;
    persist();
  });

  const lunchTime = el<HTMLInputElement>("set-lunch-time");
  lunchTime.addEventListener("change", () => {
    state.reminders.lunch.time = lunchTime.value || DEFAULT_REMINDERS.lunch.time;
    lunchTime.value = state.reminders.lunch.time;
    persist();
  });

  const lunchAction = el<HTMLSelectElement>("set-lunch-action");
  lunchAction.addEventListener("change", () => {
    state.bindings.reminders.lunch = lunchAction.value;
    persist();
  });

  const sedAction = el<HTMLSelectElement>("set-sedentary-action");
  sedAction.addEventListener("change", () => {
    state.bindings.reminders.sedentary = sedAction.value;
    persist();
  });

  const waterAction = el<HTMLSelectElement>("set-water-action");
  waterAction.addEventListener("change", () => {
    state.bindings.reminders.water = waterAction.value;
    persist();
  });

  const bindSelect = (id: string, key: "idle" | "singleClick" | "doubleClick" | "wake" | "shutdown") => {
    const select = el<HTMLSelectElement>(id);
    select.addEventListener("change", () => {
      state.bindings[key] = select.value;
      persist();
    });
  };
  bindSelect("bind-idle", "idle");
  bindSelect("bind-single", "singleClick");
  bindSelect("bind-double", "doubleClick");
  bindSelect("bind-wake", "wake");
  bindSelect("bind-shutdown", "shutdown");

  const offOn = el<HTMLInputElement>("set-offwork-on");
  offOn.addEventListener("change", () => {
    state.reminders.offWork.enabled = offOn.checked;
    persist();
  });

  const offTime = el<HTMLInputElement>("set-offwork-time");
  offTime.addEventListener("change", () => {
    state.reminders.offWork.time = offTime.value || DEFAULT_REMINDERS.offWork.time;
    offTime.value = state.reminders.offWork.time;
    persist();
  });

  const offAction = el<HTMLSelectElement>("set-offwork-action");
  offAction.addEventListener("change", () => {
    state.bindings.reminders.offWork = offAction.value;
    persist();
  });

  const parseLines = (raw: string): string[] =>
    raw.split(/\r?\n/).map((s) => s.trim()).filter((s) => s.length > 0);

  const toastSingle = el<HTMLTextAreaElement>("set-toast-single");
  toastSingle.addEventListener("change", () => {
    state.toasts.singleClick = parseLines(toastSingle.value);
    persist();
  });

  const toastDouble = el<HTMLTextAreaElement>("set-toast-double");
  toastDouble.addEventListener("change", () => {
    state.toasts.doubleClick = parseLines(toastDouble.value);
    persist();
  });

  const autostart = el<HTMLInputElement>("set-autostart");
  autostart.addEventListener("change", async () => {
    const want = autostart.checked;
    try {
      autostart.checked = await invoke<boolean>("set_autostart_enabled", { enabled: want });
    } catch (err) {
      console.error("set autostart failed", err);
      autostart.checked = !want;
    }
  });

  el<HTMLButtonElement>("custom-add").addEventListener("click", addCustomReminder);

  el<HTMLButtonElement>("modal-save").addEventListener("click", saveCustomModal);
  el<HTMLButtonElement>("modal-cancel").addEventListener("click", closeCustomModal);
  el<HTMLElement>("modal").addEventListener("click", (e) => {
    if (e.target === e.currentTarget) closeCustomModal();
  });
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && draft) closeCustomModal();
  });
}

async function boot(): Promise<void> {
  state = await loadSettings();
  try {
    registry = await getRegistry();
  } catch (err) {
    console.error("load action registry failed", err);
    registry = [];
  }
  render();
  renderCustomList();
  bindNav();
  bind();
  void loadAutostartState();

  // Refresh when the pet window edits the shared state (e.g. the "＋1 杯" button).
  await listen(EVENT_SETTINGS, async () => {
    const next = await loadSettings();
    if (JSON.stringify(next) === JSON.stringify(state)) return;
    // If the custom reminder being edited was removed elsewhere, close the modal.
    if (editingId && !next.reminders.custom.some((c) => c.id === editingId)) {
      closeCustomModal();
    }
    state = next;
    render();
    renderCustomList();
  });

  // Installed packs changed: refresh the bindable action dropdowns.
  await listen(EVENT_REGISTRY, async () => {
    try {
      registry = await getRegistry();
    } catch (err) {
      console.error("refresh action registry failed", err);
      return;
    }
    renderActionSelects();
    renderCustomList();
  });
}

void boot();

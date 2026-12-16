import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  DEFAULT_REMINDERS,
  EVENT_SETTINGS,
  clampInt,
  loadSettings,
  saveSettings,
  type SettingsState,
} from "./store";
import { EVENT_REGISTRY, getRegistry, type Entry } from "./registry";

/**
 * 小宠 reminder settings window.
 *
 * Opened from the tray ("提醒设置…"). Every edit is written straight back to the
 * shared settings document, so the pet picks it up immediately.
 */

let state: SettingsState;
let registry: Entry[] = [];

function el<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

function fillActionSelect(select: HTMLSelectElement, selected: string): void {
  const options = [new Option("不绑定（保持当前动作）", "")];
  for (const entry of registry) {
    options.push(new Option(`[${entry.packName}] ${entry.name}`, entry.key));
  }
  select.replaceChildren(...options);
  select.value = registry.some((entry) => entry.key === selected) ? selected : "";
}

function renderActionSelects(): void {
  fillActionSelect(
    el<HTMLSelectElement>("set-lunch-action"),
    state.reminders.lunch.actionKey,
  );
  fillActionSelect(
    el<HTMLSelectElement>("set-offwork-action"),
    state.reminders.offWork.actionKey,
  );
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
    state.reminders.lunch.actionKey = lunchAction.value;
    persist();
  });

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
    state.reminders.offWork.actionKey = offAction.value;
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
  bind();
  void loadAutostartState();

  // Refresh when the pet window edits the shared state (e.g. the "＋1 杯" button).
  await listen(EVENT_SETTINGS, async () => {
    const next = await loadSettings();
    if (JSON.stringify(next) === JSON.stringify(state)) return;
    state = next;
    render();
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
  });
}

void boot();

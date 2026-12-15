import { listen } from "@tauri-apps/api/event";
import {
  EVENT_SETTINGS,
  loadSettings,
  saveSettings,
  type CustomReminder,
  type SettingsState,
} from "./store";

/**
 * 小宠 custom reminders management window.
 *
 * Opened from the tray ("自定义提醒"). Each item has two modes:
 *  - view mode: shows the text + time as plain text, with 编辑 / 删除 buttons
 *  - edit mode: editable inputs, with 保存 / 取消 buttons
 *
 * Edits are only persisted when "保存" is clicked.
 */

let state: SettingsState;
/** Id of the reminder currently in edit mode (or null = all in view mode). */
let editingId: string | null = null;
/** Id of a newly added, not-yet-saved reminder (cancelled -> remove locally). */
let newId: string | null = null;

function el<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

/** Generate a reasonably unique id without pulling in a uuid dep. */
function genId(): string {
  return `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function persist(): void {
  void saveSettings(state).catch((err) => console.error("persist failed", err));
}

function render(): void {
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

      if (editingId === c.id) {
        // ---- Edit mode ----
        const onRow = document.createElement("div");
        onRow.className = "cr-row";
        const onLabel = document.createElement("label");
        onLabel.className = "cr-repeat";
        const onBox = document.createElement("input");
        onBox.type = "checkbox";
        onBox.checked = c.enabled;
        const onText = document.createElement("span");
        onText.textContent = "启用";
        onLabel.append(onBox, onText);
        onRow.append(onLabel);

        const textRow = document.createElement("div");
        textRow.className = "cr-row";
        const textLabel = document.createElement("label");
        textLabel.textContent = "弹窗文案";
        const textInput = document.createElement("input");
        textInput.type = "text";
        textInput.value = c.text;
        textInput.placeholder = "例如：该喝水啦～";
        textInput.maxLength = 60;
        textRow.append(textLabel, textInput);

        const timeRow = document.createElement("div");
        timeRow.className = "cr-row";
        const timeLabel = document.createElement("label");
        timeLabel.textContent = "触发时间";
        const timeInput = document.createElement("input");
        timeInput.type = "time";
        timeInput.value = c.time;
        timeRow.append(timeLabel, timeInput);

        const repeatRow = document.createElement("div");
        repeatRow.className = "cr-row";
        const repeatWrap = document.createElement("label");
        repeatWrap.className = "cr-repeat";
        const repeatBox = document.createElement("input");
        repeatBox.type = "checkbox";
        repeatBox.checked = c.repeat;
        const repeatText = document.createElement("span");
        repeatText.textContent = "每天重复";
        repeatWrap.append(repeatBox, repeatText);
        repeatRow.append(repeatWrap);

        const actRow = document.createElement("div");
        actRow.className = "cr-row";
        const actions = document.createElement("div");
        actions.className = "cr-actions";

        const save = document.createElement("button");
        save.type = "button";
        save.className = "cr-save";
        save.textContent = "保存";
        save.addEventListener("click", () => {
          const text = textInput.value.trim();
          if (!text) {
            textInput.focus();
            return;
          }
          items[i].text = text;
          items[i].time = timeInput.value || "09:00";
          items[i].repeat = repeatBox.checked;
          items[i].enabled = onBox.checked;
          if (newId === c.id) newId = null;
          persist();
          editingId = null;
          render();
        });

        const cancel = document.createElement("button");
        cancel.type = "button";
        cancel.className = "cr-cancel";
        cancel.textContent = "取消";
        cancel.addEventListener("click", () => {
          if (newId === c.id) {
            // Discard the unsaved new reminder; blank drafts are never persisted.
            state.reminders.custom = state.reminders.custom.filter((x) => x.id !== c.id);
            newId = null;
          }
          editingId = null;
          render();
        });

        actions.append(save, cancel);
        actRow.append(actions);

        item.append(onRow, textRow, timeRow, repeatRow, actRow);
      } else {
        // ---- View mode ----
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

        const actRow = document.createElement("div");
        actRow.className = "cr-row";
        const actions = document.createElement("div");
        actions.className = "cr-actions";

        const edit = document.createElement("button");
        edit.type = "button";
        edit.className = "cr-edit";
        edit.textContent = "编辑";
        edit.addEventListener("click", () => {
          editingId = c.id;
          render();
        });

        const del = document.createElement("button");
        del.type = "button";
        del.className = "cr-del";
        del.textContent = "删除";
        del.addEventListener("click", () => {
          state.reminders.custom.splice(i, 1);
          if (editingId === c.id) editingId = null;
          persist();
          render();
        });

        actions.append(edit, del);
        actRow.append(actions);

        item.append(head, textEl, meta, actRow);
      }

      return item;
    }),
  );
}

function bind(): void {
  el<HTMLButtonElement>("custom-add").addEventListener("click", () => {
    // Drop a previous unsaved draft before starting a new one.
    if (newId) {
      state.reminders.custom = state.reminders.custom.filter((x) => x.id !== newId);
      newId = null;
    }
    const now = new Date();
    const reminder: CustomReminder = {
      id: genId(),
      enabled: true,
      text: "",
      time: `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`,
      repeat: true,
    };
    // Keep the new blank reminder local until "保存": persisting it here would
    // emit settings-changed, and normalize() drops empty-text reminders, making
    // the edit form vanish right after it appears.
    state.reminders.custom.push(reminder);
    newId = reminder.id;
    editingId = reminder.id; // open the new item directly in edit mode
    render();
  });
}

async function boot(): Promise<void> {
  state = await loadSettings();
  render();
  bind();

  // Refresh when another window edits the shared state.
  await listen(EVENT_SETTINGS, async () => {
    const next = await loadSettings();
    if (JSON.stringify(next) === JSON.stringify(state)) return;
    // If the item being edited was removed elsewhere, exit edit mode.
    if (editingId && !next.reminders.custom.some((c) => c.id === editingId)) {
      editingId = null;
      newId = null;
    }
    state = next;
    render();
  });
}

void boot();

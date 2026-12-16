const $ = (id) => document.getElementById(id);
const state = { species: "cat", session: null, photo: null, busy: false };

async function api(path, opts) {
  const res = await fetch(path, opts);
  let data = {};
  try { data = await res.json(); } catch { /* 二进制/空响应 */ }
  if (!res.ok || data.error) throw new Error(data.error || `${res.status} ${res.statusText}`);
  return data;
}

let toastTimer;
function toast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 5000);
}

function setBusy(on) {
  state.busy = on;
  ["btn-refimg", "btn-actions", "btn-pack"]
    .forEach((id) => { const el = $(id); if (el && on) el.disabled = true; });
  document.querySelectorAll(".refregen").forEach((button) => {
    button.disabled = on || !state.session;
  });
  if (!on) refresh();
}

/* ---------------------------------------------------------- 物种 */

async function loadSpecies() {
  const list = await api("/api/species");
  const box = $("species-picker");
  box.innerHTML = "";
  for (const s of list) {
    const b = document.createElement("button");
    b.className = "layui-btn";
    b.textContent = s.label;
    b.dataset.id = s.id;
    b.onclick = () => { state.species = s.id; renderSpecies(); refresh(); };
    box.appendChild(b);
  }
  renderSpecies();
}

function renderSpecies() {
  for (const b of $("species-picker").children) b.classList.toggle("on", b.dataset.id === state.species);
}

/* ---------------------------------------------------------- 上传 */

$("photo-trigger").addEventListener("click", () => $("photo").click());

$("photo").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  $("photo-name").textContent = file.name;
  const fd = new FormData();
  fd.append("species", state.species);
  fd.append("photo", file);
  setBusy(true);
  try {
    const d = await api("/api/upload", { method: "POST", body: fd });
    state.session = d.session;
    state.photo = d.photo;
    $("photo-preview").innerHTML = `<img src="${d.photo}?t=${Date.now()}" alt="预览">`;
    toast("照片已上传，可以生成参考图了");
  } catch (err) {
    toast(err.message);
  } finally {
    setBusy(false);
  }
});

/* ---------------------------------------------------------- 任务 */

async function runJob(path, body) {
  setBusy(true);
  try {
    const d = await api(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return await pollJob(d.job);
  } catch (err) {
    toast(err.message);
  } finally {
    setBusy(false);
  }
}

function pollJob(id) {
  return new Promise((resolve) => {
    // 任务开始时展开日志面板
    const panel = $("logpanel");
    panel.classList.remove("collapsed");
    const startedAt = Date.now();
    const tick = async () => {
      let j;
      try { j = await api("/api/job/" + id); } catch { return resolve(null); }
      renderJob(j, startedAt);
      if (j.state === "done" || j.state === "error") {
        if (j.state === "error") toast(j.error || "任务失败");
        await refresh();
        return resolve(j);
      }
      setTimeout(tick, 1500);
    };
    tick();
  });
}

// 日志面板折叠/展开
function toggleLogPanel() {
  const panel = $("logpanel");
  panel.classList.toggle("collapsed");
}
$("log-toggle").addEventListener("click", (e) => { e.stopPropagation(); toggleLogPanel(); });
$("logpanel").querySelector(".loghead").addEventListener("click", toggleLogPanel);

function renderJob(j, startedAt) {
  $("log-title").textContent = j.title;
  const st = $("log-state");
  const elapsed = Math.floor((Date.now() - startedAt) / 1000);
  const duration = elapsed >= 60
    ? `${Math.floor(elapsed / 60)}分${String(elapsed % 60).padStart(2, "0")}秒`
    : `${elapsed}秒`;
  st.textContent = j.state === "running" ? `进行中 · ${duration}`
    : ({ queued: "排队中", done: "完成", error: "失败" }[j.state] || j.state);
  st.className = j.state === "done" ? "ok" : j.state === "error" ? "err" : "";
  $("log-steps").innerHTML = j.steps
    .map((s) => `<li class="${s.state}">${escapeHtml(s.name)}</li>`)
    .join("");
  const lines = $("log-lines");
  lines.textContent = j.logs.join("\n");
  lines.scrollTop = lines.scrollHeight;
}

/* ---------------------------------------------------------- 状态渲染 */

let stamp = Date.now();

async function refresh() {
  let s;
  try { s = await api("/api/status?species=" + state.species); } catch { return; }
  stamp = Date.now();

  const refs = [];
  if (s.master) refs.push({ id: "master", name: "主参考图", url: s.master });
  for (const a of s.actions) {
    if (a.ref) refs.push({ id: a.id, name: a.name, url: a.ref });
  }
  $("ref-grid").innerHTML = refs.length
    ? refs.map((r) => tile(
      r.name,
      `<img src="${escapeHtml(cacheBust(r.url, stamp))}" alt="${escapeHtml(r.name)}">
       <button class="refregen" data-target="${escapeHtml(r.id)}" ${state.session && !state.busy ? "" : "disabled"}>重新生成此图</button>`
    )).join("")
    : `<p class="hint">还没有参考图</p>`;
  $("ref-grid").querySelectorAll(".refregen").forEach((button) => {
    button.onclick = () => regenerateReference(button.dataset.target);
  });

  $("action-grid").innerHTML = s.actions
    .map((a) => tile(
      a.name + (a.video ? "" : "（未生成）"),
      a.preview
        ? `<video src="${escapeHtml(cacheBust(a.preview, stamp))}" autoplay loop muted playsinline></video>`
        : `<p class="hint">未生成</p>`))
    .join("");

  const dlPack = $("dl-pack");
  dlPack.hidden = !s.pack;
  if (s.pack) dlPack.href = s.pack.url;
  const packInfo = $("pack-info");
  if (s.pack) {
    let detail;
    if (s.pack.videoCarrier) {
      const r = s.pack.render || {};
      detail = `视频动作包（schema 2）：${s.pack.actions} 个动作视频，桌面端导入时本机转码为逐帧 WebP（默认 ${r.frameSize || 320}px · q${r.quality || 80}）`;
    } else if (s.pack.frameCarrier) {
      detail = `旧逐帧动作包：${s.pack.frames} 帧 · ${s.pack.frameSize}px（WebGL 预解码渲染）`;
    } else {
      detail = "旧格式动作包，请重新导出";
    }
    packInfo.textContent = `当前动作包：${detail}`;
  } else {
    packInfo.textContent = "";
  }

  state.lastStatus = s;
  updateButtons(s);
}

function updateButtons(s) {
  s = s || state.lastStatus || { actions: [] };
  const hasRefs = !!s.master || s.actions.some((a) => a.ref);
  const hasAll = s.actions.length > 0 && s.actions.every((a) => a.video);

  $("btn-refimg").disabled = !state.session || state.busy;
  $("btn-actions").disabled = !hasRefs || state.busy;
  $("btn-pack").disabled = !hasAll || state.busy;
}

function tile(caption, inner) {
  return `<div class="tile"><div class="cap">${escapeHtml(caption)}</div>${inner}</div>`;
}

function cacheBust(url, value) {
  return `${url}${url.includes("?") ? "&" : "?"}t=${value}`;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

/* ---------------------------------------------------------- 按钮 */

function regenerateReference(target) {
  if (!state.session) return toast("请先上传照片");
  runJob("/api/refimg", {
    species: state.species,
    session: state.session,
    target,
    force: true,
  });
}

$("btn-refimg").onclick = () => {
  if (!state.session) return toast("请先上传照片");
  runJob("/api/refimg", { species: state.species, session: state.session, force: true });
};

$("btn-actions").onclick = () => {
  const minFrames = Number($("min-frames").value) || 90;
  runJob("/api/actions", { species: state.species, minFrames });
};

$("btn-pack").onclick = () => {
  const frameSize = Number($("frame-size").value) || 320;
  const quality = Number($("frame-quality").value) || 80;
  runJob("/api/pack", { species: state.species, frameSize, quality });
};

/* ---------------------------------------------------------- 启动 */

(async () => {
  await loadSpecies();
  await refresh();
})();

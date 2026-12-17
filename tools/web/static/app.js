const $ = (id) => document.getElementById(id);
const state = {
  species: "cat",
  action: null,
  speciesList: [],
  session: null,
  photo: null,
  busy: false,
  lastStatus: null,
};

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
  ["btn-refimg", "btn-video", "btn-pet"].forEach((id) => {
    const el = $(id);
    if (el && on) el.disabled = true;
  });
  if (!on) refresh();
}

/* ---------------------------------------------------------- 物种 / 动作 */

async function loadSpecies() {
  state.speciesList = await api("/api/species");
  const box = $("species-picker");
  box.innerHTML = "";
  for (const s of state.speciesList) {
    const b = document.createElement("button");
    b.className = "layui-btn";
    b.textContent = s.label;
    b.dataset.id = s.id;
    b.onclick = () => {
      state.species = s.id;
      state.action = s.actions[0]?.id ?? null;
      renderSpecies();
      renderActions();
      refresh();
    };
    box.appendChild(b);
  }
  const first = state.speciesList.find((s) => s.id === state.species) || state.speciesList[0];
  if (first) {
    state.species = first.id;
    state.action = first.actions[0]?.id ?? null;
  }
  renderSpecies();
  renderActions();
}

function currentSpecies() {
  return state.speciesList.find((s) => s.id === state.species);
}

function renderSpecies() {
  for (const b of $("species-picker").children) {
    b.classList.toggle("on", b.dataset.id === state.species);
  }
}

function renderActions() {
  const sp = currentSpecies();
  const box = $("action-picker");
  box.innerHTML = "";
  for (const a of sp?.actions || []) {
    const b = document.createElement("button");
    b.className = "layui-btn layui-btn-primary";
    b.textContent = a.name;
    b.dataset.id = a.id;
    b.classList.toggle("on", a.id === state.action);
    b.onclick = () => {
      state.action = a.id;
      renderActions();
      refresh();
    };
    box.appendChild(b);
  }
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

function toggleLogPanel() {
  $("logpanel").classList.toggle("collapsed");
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

function selectedAction() {
  return (state.lastStatus?.actions || []).find((a) => a.id === state.action) || null;
}

async function refresh() {
  let s;
  try { s = await api("/api/status?species=" + state.species); } catch { return; }
  stamp = Date.now();
  state.lastStatus = s;
  const a = selectedAction();
  $("ref-action-label").textContent = a ? `当前动作：${a.name}` : "";

  $("ref-grid").innerHTML = a && a.ref
    ? `<div class="tile"><div class="cap">${escapeHtml(a.name)} · 参考图</div>
         <img src="${escapeHtml(cacheBust(a.ref, stamp))}" alt="${escapeHtml(a.name)}">
       </div>`
    : `<p class="hint">还没有参考图</p>`;

  $("video-grid").innerHTML = a
    ? (a.preview
      ? `<div class="tile"><div class="cap">${escapeHtml(a.name)} · 预览</div>
           <video src="${escapeHtml(cacheBust(a.preview, stamp))}" autoplay loop muted playsinline></video>
         </div>`
      : `<p class="hint">${a.name}（未生成动作视频）</p>`)
    : `<p class="hint">请选择动作</p>`;

  const dl = $("dl-pet");
  const pet = a?.pet;
  if (pet) {
    dl.hidden = false;
    dl.href = pet.url;
    dl.setAttribute("download", `${state.species}_${state.action}.pet`);
    const r = pet.render || {};
    $("pet-info").textContent = `当前 .pet：${pet.name || a.name} · 默认 trigger=${pet.trigger || a.trigger} · ${pet.size ? Math.round(pet.size / 1024) + " KB" : ""} · 转码默认 ${r.frameSize || 480}px · q${r.quality || 80}`;
  } else {
    dl.hidden = true;
    $("pet-info").textContent = "";
  }
  updateButtons(a);
}

function updateButtons(a) {
  $("btn-refimg").disabled = !state.session || !state.action || state.busy;
  $("btn-video").disabled = !a || !a.ref || state.busy;
  $("btn-pet").disabled = !a || !a.video || state.busy;
}

function cacheBust(url, value) {
  return `${url}${url.includes("?") ? "&" : "?"}t=${value}`;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

/* ---------------------------------------------------------- 按钮 */

$("btn-refimg").onclick = () => {
  if (!state.session) return toast("请先上传照片");
  if (!state.action) return toast("请选择动作");
  runJob("/api/refimg", {
    species: state.species,
    session: state.session,
    action: state.action,
    force: true,
  });
};

$("btn-video").onclick = () => {
  if (!state.action) return toast("请选择动作");
  const minFrames = Number($("min-frames").value) || 90;
  runJob("/api/video", { species: state.species, action: state.action, minFrames });
};

$("btn-pet").onclick = () => {
  if (!state.action) return toast("请选择动作");
  const frameSize = Number($("frame-size").value) || 480;
  const quality = Number($("frame-quality").value) || 80;
  runJob("/api/pet", { species: state.species, action: state.action, frameSize, quality });
};

/* ---------------------------------------------------------- 启动 */

(async () => {
  await loadSpecies();
  await refresh();
})();

/* ==========================================================================
   Goethe Study — /bridge/ (Bridge Clinic) JS
   Pure ES6, CSP-safe, NO inline scripts. Shares localStorage key with /.
   ========================================================================== */
"use strict";

/* ---------------- shared localStorage helpers ---------------- */
const STORAGE_KEY = "goethe_study_user";
const MEMORY = {};
const ls = {
  get: (key) => {
    try { const v = localStorage.getItem(key); if (v !== null) return JSON.parse(v); } catch (e) {}
    return MEMORY[key];
  },
  set: (key, val) => {
    try { localStorage.setItem(key, JSON.stringify(val)); return true; } catch (e) {}
    MEMORY[key] = val;
    return false;
  },
};

/* ---------------- state ---------------- */
let state = {
  user: ls.get(STORAGE_KEY) || { done: {}, mistakes: [], journal: [], errorTags: {}, theme: "dark", voiceRate: 1.0, fontSize: 1.0, lastDay: null, lastBackupTs: null, zertivaUrl: "https://zertiva-b1.vercel.app", clinicDone: [], clinicWrong: [] },
  bridges: [],
  clinic: [],
  clinicMode: "all",
  clinicIdx: 0,
  clinicOptions: [],
  clinicAnswered: false,
  tab: "library",
};

/* ---------------- helpers ---------------- */
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));
const esc = (t) => { const d = document.createElement("div"); d.textContent = t; return d.innerHTML; };
const toast = (msg, ms = 2000) => {
  const el = $("#toast");
  if (el) { el.textContent = msg; el.classList.add("show"); setTimeout(() => el.classList.remove("show"), ms); }
};

/* ---------------- theme sync ---------------- */
function applyTheme() {
  document.documentElement.setAttribute("data-theme", state.user.theme || "dark");
}
$("#btnTheme").onclick = () => {
  const n = document.documentElement.getAttribute("data-theme") === "light" ? "dark" : "light";
  document.documentElement.setAttribute("data-theme", n);
  state.user.theme = n;
  saveUser();
};

/* ---------------- fetch ---------------- */
async function fetchJson(p) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10000);
  try {
    const r = await fetch(p, { cache: "no-cache", signal: ctrl.signal });
    if (!r.ok) throw new Error("fetch failed " + p);
    return r.json();
  } finally {
    clearTimeout(timer);
  }
}

function renderErrorFallback(url, err) {
  const wrap = document.getElementById("errorFallback");
  if (!wrap) {
    const el = document.createElement("div");
    el.id = "errorFallback";
    el.className = "card";
    el.style.cssText = "background:var(--danger);color:#fff;padding:12px 14px;border-radius:10px;margin:10px 0;display:flex;flex-direction:column;gap:8px;";
    document.body.insertAdjacentElement("afterbegin", el);
    return el;
  }
  wrap.innerHTML = "";
  return wrap;
}

function showErrorCard(url, err) {
  const wrap = renderErrorFallback(url, err);
  const msg = err instanceof Error ? err.message : String(err);
  wrap.innerHTML = `
    <div style="font-weight:800;">Gagal memuat data</div>
    <div style="font-size:0.85rem;opacity:0.95;">URL: <code style="background:rgba(255,255,255,0.2);padding:1px 4px;border-radius:4px;">${esc(url)}</code></div>
    <div style="font-size:0.85rem;opacity:0.95;word-break:break-all;">${esc(msg)}</div>
    <button class="btn primary small" id="btnClearCacheReload" style="margin-top:6px;align-self:start;">Clear offline cache &amp; reload</button>
  `;
  $("#btnClearCacheReload").onclick = async () => {
    if ("serviceWorker" in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg) await reg.unregister();
    }
    if ("caches" in window) {
      const keys = await caches.keys();
      for (const k of keys) await caches.delete(k);
    }
    localStorage.removeItem("goethe_study_user");
    location.reload();
  };
}

/* ---------------- tabs ---------------- */
function showTab(name) {
  state.tab = name;
  $$(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  $$(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === "tab-" + name));
  if (name === "library") renderLibrary();
  else renderClinic();
}
$$(".tab-btn").forEach((b) => {
  b.onclick = () => showTab(b.dataset.tab);
});

/* ---------------- Tab 1: Bridge Library ---------------- */
function renderLibrary() {
  const level = $("#filterLevel").value;
  const topic = $("#filterTopic").value;
  const q = ($("#searchBridge").value || "").toLowerCase();
  const list = $("#bridgeList");
  list.innerHTML = "";

  const topicSel = $("#filterTopic");
  if (topicSel.children.length <= 1) {
    const topics = new Set();
    state.bridges.forEach((c) => { if (c.topic) topics.add(c.topic); });
    [...topics].sort().forEach((t) => {
      const o = document.createElement("option");
      o.value = t; o.textContent = t;
      topicSel.appendChild(o);
    });
  }

  const filtered = state.bridges.filter((c) => {
    if (level && c.level !== level) return false;
    if (topic && c.topic !== topic) return false;
    const hay = (c.de + " " + c.en + " " + (c.note || "") + " " + (c.topic || "")).toLowerCase();
    return hay.includes(q);
  });

  const empty = $("#bridgeEmpty");
  if (filtered.length === 0) { list.innerHTML = ""; empty.style.display = "block"; return; }
  empty.style.display = "none";
  filtered.forEach((c) => {
    const el = document.createElement("div");
    el.className = "bridge-card";
    const tags = (c.topic ? `<div class="tags"><span class="tag">${esc(c.level)}</span><span class="tag">${esc(c.topic)}</span></div>` : "");
    el.innerHTML = `${tags}<div class="de">${esc(c.de)}</div><div class="en">&rarr; ${esc(c.en)}</div>${c.note ? `<span class="note">${esc(c.note)}</span>` : ""}`;
    list.appendChild(el);
  });
}
$("#filterLevel").onchange = renderLibrary;
$("#filterTopic").onchange = renderLibrary;
$("#searchBridge").oninput = renderLibrary;

/* ---------------- Tab 2: Error Clinic ---------------- */
function clinicDoneSet() {
  return new Set(state.user.clinicDone || []);
}

function clinicWrongSet() {
  return new Set(state.user.clinicWrong || []);
}

function persistClinic(doneSet, wrongSet) {
  state.user.clinicDone = Array.from(doneSet || clinicDoneSet());
  state.user.clinicWrong = Array.from(wrongSet || clinicWrongSet());
  saveUser();
}

function clinicQueue() {
  const done = clinicDoneSet();
  if (state.clinicMode === "wrong") return state.clinic.filter((i) => clinicWrongSet().has(i.id));
  return state.clinic.filter((i) => !done.has(i.id));
}

function currentClinicItem() {
  const queue = clinicQueue();
  if (queue.length === 0) return null;
  return queue[state.clinicIdx % queue.length];
}

function buildClinicOptions(item) {
  const distractors = [];
  const seen = new Set([item.correct]);
  for (const other of state.clinic) {
    if (other.id === item.id) continue;
    const text = other.correct.trim();
    if (seen.has(text)) continue;
    seen.add(text);
    distractors.push(text);
  }
  for (let i = distractors.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [distractors[i], distractors[j]] = [distractors[j], distractors[i]];
  }
  const opts = [item.correct, ...distractors.slice(0, 3)];
  for (let i = opts.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [opts[i], opts[j]] = [opts[j], opts[i]];
  }
  return opts;
}

function renderClinic() {
  const card = $("#clinicCard");
  const result = $("#clinicResult");
  result.style.display = "none";
  card.style.opacity = "1";
  state.clinicAnswered = false;

  const item = currentClinicItem();
  if (!item) {
    const done = clinicDoneSet();
    const msg = state.clinicMode === "wrong"
      ? "No wrong answers left."
      : (state.clinic.length > 0 && state.clinic.every((i) => done.has(i.id))
        ? `All ${state.clinic.length} items cleared!`
        : "Nothing left to review.");
    card.innerHTML = `<div style="text-align:center;padding:24px;">
      <div class="subtle">${msg}</div>
      <div style="margin-top:12px;display:flex;gap:8px;justify-content:center;flex-wrap:wrap;">
        <button class="btn primary small" id="btnRetryWrong">${state.clinicMode === "wrong" ? "Back to All" : "Retry Wrong"}</button>
      </div>
    </div>`;
    $("#btnRetryWrong").onclick = () => {
      if (state.clinicMode === "wrong") { state.clinicMode = "all"; state.clinicIdx = 0; renderClinic(); return; }
      if (clinicWrongSet().size === 0) { toast("No wrong answers yet"); return; }
      state.clinicMode = "wrong";
      state.clinicIdx = 0;
      renderClinic();
    };
    return;
  }

  state.clinicOptions = buildClinicOptions(item);
  const options = state.clinicOptions.map((text) =>
    `<label style="display:flex;align-items:flex-start;gap:8px;width:100%;margin-top:6px;">
      <input type="radio" name="clinicAns" value="${esc(text).replace(/"/g, "&quot;")}" style="margin-top:4px;">
      <span style="flex:1;">${esc(text)}</span>
    </label>`
  ).join("");

  const html = `<div class="card clinic-card">
    <div style="display:flex;gap:6px;margin-bottom:8px;flex-wrap:wrap;">
      <span class="badge" style="padding:2px 8px;border-radius:6px;background:var(--surface-2);color:var(--text-muted);font-size:0.75rem;">${esc(item.level)}</span>
      <span class="badge" style="padding:2px 8px;border-radius:6px;background:var(--surface-2);color:var(--text-muted);font-size:0.75rem;">${esc(item.topic)}</span>
      <span class="badge" style="padding:2px 8px;border-radius:6px;background:var(--surface-2);color:var(--text-muted);font-size:0.75rem;">${clinicDoneSet().size} / ${state.clinic.length} cleared</span>
    </div>
    <div style="font-size:1.05rem;color:var(--danger);font-weight:700;line-height:1.6;">${esc(item.wrong)}</div>
    <div style="margin-top:10px;"><b style="color:var(--text-muted);">Which sentence is grammatically correct?</b></div>
    ${options}
    <div style="margin-top:12px;display:flex;gap:8px;justify-content:center;">
      <button class="btn primary small" id="btnCheckClinic">Check Answer</button>
    </div>
  </div>`;
  card.innerHTML = html;

  $("#btnCheckClinic").onclick = () => checkClinic();
  $("#btnNextMistake").onclick = () => {
    if (state.clinicAnswered) {
      state.clinicIdx++;
      state.clinicAnswered = false;
      renderClinic();
      return;
    }
    toast("Answer the current item first");
  };
  $("#btnRetryWrong").onclick = () => {
    if (state.clinicMode === "wrong") { state.clinicMode = "all"; state.clinicIdx = 0; renderClinic(); return; }
    if (clinicWrongSet().size === 0) { toast("No wrong answers yet"); return; }
    state.clinicMode = "wrong";
    state.clinicIdx = 0;
    renderClinic();
  };
}

function checkClinic() {
  const sel = document.querySelector('input[name="clinicAns"]:checked');
  if (!sel) { toast("Pick an option first"); return; }
  const item = currentClinicItem();
  if (!item) return;

  const chosen = sel.value.trim();
  const ok = chosen === item.correct.trim();
  const done = clinicDoneSet();
  const wrong = clinicWrongSet();
  if (ok) {
    done.add(item.id);
    wrong.delete(item.id);
  } else {
    wrong.add(item.id);
    done.delete(item.id);
  }
  persistClinic(done, wrong);
  state.clinicAnswered = true;

  const rows = state.clinicOptions.map((text) => {
    const isCorrect = text.trim() === item.correct.trim();
    const isChosen = text.trim() === chosen;
    const cls = isCorrect ? "correct" : (isChosen ? "wrong" : "");
    return `<div class="clinic-option ${cls}">${esc(text)}</div>`;
  }).join("");

  const result = $("#clinicResult");
  result.innerHTML = `<div class="verdict ${ok ? "correct" : "wrong"}">${ok ? "&#10004; Correct" : "&#10007; Not quite"}</div>
    <div style="margin-top:8px;"><b>Your choice:</b> ${esc(chosen)}</div>
    <div style="margin-top:6px;"><b>Correct:</b> ${esc(item.correct)}</div>
    <div style="margin-top:6px;"><b>Topic:</b> ${esc(item.topic)}</div>
    <div style="margin-top:6px;"><b>Explanation:</b> ${esc(item.explanation)}</div>
    <div style="margin-top:10px;display:flex;flex-direction:column;gap:4px;">${rows}</div>`;
  result.style.display = "block";
  card.style.opacity = "0.4";
}

function saveUser() {
  ls.set(STORAGE_KEY, state.user);
}

/* ---------------- init ---------------- */
async function init() {
    applyTheme();
    if (!Array.isArray(state.user.clinicDone)) state.user.clinicDone = [];
    if (!Array.isArray(state.user.clinicWrong)) state.user.clinicWrong = [];
    try {
        const bridges = await fetchJson("/data/bridge_library.json");
        state.bridges = bridges.cards || [];
        const clinic = await fetchJson("/data/error_clinic.json");
        state.clinic = clinic.items || [];
        renderLibrary();
    } catch (err) {
        showErrorCard("/data/", err);
    }
}
init();

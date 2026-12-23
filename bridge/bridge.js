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
  user: ls.get(STORAGE_KEY) || { done: {}, mistakes: [], journal: [], errorTags: {}, theme: "dark", voiceRate: 1.0, fontSize: 1.0, lastDay: null, lastBackupTs: null, zertivaUrl: "https://zertiva-b1.vercel.app" },
  bridges: [],
  clinic: [],
  clinicIdx: 0,
  clinicWrong: new Set(),
  clinicDone: new Set(),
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
  const r = await fetch(p, { cache: "no-cache" });
  if (!r.ok) throw new Error("fetch failed " + p);
  return r.json();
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
function currentClinicItem() {
  const unanswered = state.clinic.filter((i) => !state.clinicDone.has(i.id));
  if (unanswered.length === 0) return null;
  return unanswered[state.clinicIdx % unanswered.length];
}

function renderClinic() {
  const card = $("#clinicCard");
  const result = $("#clinicResult");
  result.style.display = "none";
  card.style.opacity = "1";

  const item = currentClinicItem();
  if (!item) {
    card.innerHTML = `<div style="text-align:center;padding:24px;"><div class="subtle">All 24 items answered! Tap Retry Wrong to review mistakes.</div></div>`;
    return;
  }

  const options = [
    { label: "Wrong sentence", value: "wrong" },
    { label: "Corrected sentence", value: "correct" },
    { label: "Grammar category", value: "topic" },
    { label: "IELTS 6.0 explanation", value: "explanation" },
  ];
  let html = `<div class="card clinic-card">
    <div style="display:flex;gap:6px;margin-bottom:8px;">
      <span class="badge" style="padding:2px 8px;border-radius:6px;background:var(--surface-2);color:var(--text-muted);font-size:0.75rem;">${esc(item.level)}</span>
      <span class="badge" style="padding:2px 8px;border-radius:6px;background:var(--surface-2);color:var(--text-muted);font-size:0.75rem;">${esc(item.topic)}</span>
      <span class="badge" style="padding:2px 8px;border-radius:6px;background:var(--surface-2);color:var(--text-muted);font-size:0.75rem;">${state.clinicDone.size + 1} / ${state.clinic.length}</span>
    </div>
    <div style="font-size:1.05rem;color:var(--danger);font-weight:700;line-height:1.6;">${esc(item.wrong)}</div>
    <div style="margin-top:10px;"><b style="color:var(--text-muted);">Which choice identifies the mistake?</b></div>
    ${options.map((o) => `<label style="display:flex;align-items:flex-start;gap:6px;width:100%;margin-top:6px;"><input type="radio" name="clinicAns" value="${o.value}" style="margin-top:2px;"><span style="flex:1;">${esc(o.label)}</span></label>`).join("")}
    <div style="margin-top:12px;display:flex;gap:8px;justify-content:center;">
      <button class="btn primary small" id="btnCheckClinic">Check Answer</button>
    </div>
  </div>`;
  card.innerHTML = html;

  $("#btnNextMistake").onclick = () => { state.clinicIdx++; renderClinic(); };
  $("#btnCheckClinic").onclick = () => checkClinic();
  $("#btnRetryWrong").onclick = () => {
    if (state.clinicWrong.size === 0) { toast("No wrong answers yet"); return; }
    state.clinicWrong = new Set();
    state.clinicDone = new Set();
    state.clinicIdx = 0;
    toast("Retrying wrong items");
    renderClinic();
  };
}

function checkClinic() {
  const sel = document.querySelector('input[name="clinicAns"]:checked');
  if (!sel) { toast("Pick an option first"); return; }
  const chosen = sel.value;
  const item = currentClinicItem();
  if (!item) return;

  // Correct diagnostic choice is "Wrong sentence" — identify that the shown sentence is wrong
  const ok = (chosen === "wrong");
  state.clinicDone.add(item.id);
  if (!ok) state.clinicWrong.add(item.id);
  saveUser();

  const result = $("#clinicResult");
  result.innerHTML = `<div class="verdict ${ok ? "correct" : "wrong"}">${ok ? "&#10004; Correct — this IS the wrong sentence" : "&#10007; Not quite — the wrong sentence is shown above"}</div>
    <div style="margin-top:8px;"><b style="color:var(--success);">Correct:</b> ${esc(item.correct)}</div>
    <div style="margin-top:6px;"><b style="color:var(--text-muted);">Topic:</b> ${esc(item.topic)}</div>
    <div style="margin-top:6px;"><b style="color:var(--accent);">Explanation:</b> ${esc(item.explanation)}</div>`;
  result.style.display = "block";
  card.style.opacity = "0.4";
}

function saveUser() {
  ls.set(STORAGE_KEY, state.user);
}

/* ---------------- init ---------------- */
async function init() {
  applyTheme();
  const bridges = await fetchJson("../data/bridge_library.json");
  state.bridges = bridges.cards || [];
  const clinic = await fetchJson("../data/error_clinic.json");
  state.clinic = clinic.items || [];
  renderLibrary();
}
init();

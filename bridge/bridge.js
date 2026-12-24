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
  user: ls.get(STORAGE_KEY) || { done: {}, mistakes: [], journal: [], errorTags: {}, theme: "light", voiceRate: 1.0, fontSize: 1.0, lastDay: null, lastBackupTs: null, clinicDone: [], clinicWrong: [] },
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
  document.documentElement.setAttribute("data-theme", state.user.theme || "light");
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
    el.className = "card error-fallback";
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
    <div class="err-title">Gagal memuat data</div>
    <div class="err-meta">URL: <code class="err-code">${esc(url)}</code></div>
    <div class="err-meta err-break">${esc(msg)}</div>
    <button class="btn primary small err-action" id="btnClearCacheReload">Retry loading</button>
    <p class="err-meta">Your saved progress will stay on this device.</p>
  `;
  $("#btnClearCacheReload").onclick = () => location.reload();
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
  $("#libraryCount").textContent = Math.min(libraryLimit, filtered.length) + " of " + filtered.length + " phrases";

  const empty = $("#bridgeEmpty");
  if (filtered.length === 0) { list.innerHTML = ""; empty.classList.remove("hidden"); return; }
  empty.classList.add("hidden");
  filtered.slice(0, libraryLimit).forEach((c) => {
    const el = document.createElement("div");
    el.className = "bridge-card";
    const tags = (c.topic ? `<span class="tags"><span class="tag">${esc(c.level)}</span><span class="tag">${esc(c.topic)}</span></span>` : "");
    el.innerHTML = `<details class="phrase-details">
      <summary>${tags}<span class="de">${esc(c.de)}</span><span class="en">&rarr; ${esc(c.en)}</span></summary>
      ${c.note ? `<p class="note">${esc(c.note)}</p>` : ""}
      <label class="phrase-label">Your German sentence
        <textarea class="phrase-input" placeholder="Write a sentence…"></textarea>
      </label>
      <div class="phrase-actions">
        <button class="btn outline small phrase-speak">Play phrase</button>
        <button class="btn primary small phrase-save">Save practice</button>
      </div>
      <p class="phrase-status subtle" role="status"></p>
    </details>`;
    const area = el.querySelector(".phrase-input");
    const status = el.querySelector(".phrase-status");
    area.value = (state.user.bridgeDrafts || {})[c.de] || "";
    area.oninput = () => {
      if (!state.user.bridgeDrafts) state.user.bridgeDrafts = {};
      state.user.bridgeDrafts[c.de] = area.value;
      status.textContent = saveUser() ? "Draft saved." : "Draft is available for this session only.";
    };
    el.querySelector(".phrase-save").onclick = () => {
      const text = area.value.trim();
      if (!text) { status.textContent = "Write a sentence first."; return; }
      if (!state.user.journal) state.user.journal = [];
      if (!state.user.journal.some((entry) => entry.day === "Drill" && entry.text === text)) {
        state.user.journal.push({ day: "Drill", text });
      }
      if (!state.user.practiced) state.user.practiced = [];
      if (!state.user.practiced.includes(c.de)) state.user.practiced.push(c.de);
      if (state.user.bridgeDrafts) delete state.user.bridgeDrafts[c.de];
      area.value = "";
      saveUser();
      status.textContent = "Saved to your journal.";
    };
    el.querySelector(".phrase-speak").onclick = () => {
      if (!("speechSynthesis" in window)) { status.textContent = "Speech synthesis unavailable."; return; }
      try {
        window.speechSynthesis.cancel();
        const speech = new SpeechSynthesisUtterance(c.de);
        speech.lang = "de-DE"; speech.rate = state.user.voiceRate || 1;
        const voices = window.speechSynthesis.getVoices();
        const voice = voices.find((v) => (v.voiceURI || v.name) === state.user.voiceUri)
          || voices.find((v) => v.lang === "de-DE");
        if (voice) speech.voice = voice;
        window.speechSynthesis.speak(speech);
      } catch (err) { status.textContent = "Audio unavailable."; }
    };
    list.appendChild(el);
  });
  if (filtered.length > libraryLimit) {
    const more = document.createElement("button");
    more.className = "btn outline";
    more.textContent = `Show more (${Math.min(libraryLimit, filtered.length)} of ${filtered.length})`;
    more.onclick = () => { libraryLimit += 24; renderLibrary(); };
    list.appendChild(more);
  }
}
let libraryLimit = 24;
const resetLibrary = () => { libraryLimit = 24; renderLibrary(); };
$("#filterLevel").onchange = resetLibrary;
$("#filterTopic").onchange = resetLibrary;
$("#searchBridge").oninput = resetLibrary;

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
  result.classList.add("hidden");
  card.classList.remove("dim");
  state.clinicAnswered = false;

  const item = currentClinicItem();
  if (!item) {
    const done = clinicDoneSet();
    const msg = state.clinicMode === "wrong"
      ? "No wrong answers left."
      : (state.clinic.length > 0 && state.clinic.every((i) => done.has(i.id))
        ? `All ${state.clinic.length} items cleared!`
        : "Nothing left to review.");
    card.innerHTML = `<div class="center-box">
      <div class="subtle">${msg}</div>
      <div class="center-actions">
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
    `<label class="opt-row">
      <input type="radio" name="clinicAns" value="${esc(text).replace(/"/g, "&quot;")}">
      <span>${esc(text)}</span>
    </label>`
  ).join("");

  const html = `<div class="clinic-card">
    <div class="clinic-head">
      <span class="badge">${esc(item.level)}</span>
      <span class="badge">${esc(item.topic)}</span>
      <span class="badge">${clinicDoneSet().size} / ${state.clinic.length} cleared</span>
    </div>
    <div class="clinic-wrong">${esc(item.wrong)}</div>
    <div class="clinic-prompt"><b>Which sentence is grammatically correct?</b></div>
    ${options}
    <div class="clinic-actions">
      <button class="btn primary small" id="btnCheckClinic">Check Answer</button>
    </div>
  </div>`;
  card.innerHTML = html;

  $("#btnCheckClinic").onclick = () => checkClinic();
  $("#btnNextMistake").onclick = () => {
    if (state.clinicAnswered) {
      if (!state.clinicRemoved) state.clinicIdx++;
      else state.clinicIdx = Math.min(state.clinicIdx, Math.max(0, clinicQueue().length - 1));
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
  state.clinicRemoved = ok;

  const rows = state.clinicOptions.map((text) => {
    const isCorrect = text.trim() === item.correct.trim();
    const isChosen = text.trim() === chosen;
    const cls = isCorrect ? "correct" : (isChosen ? "wrong" : "");
    return `<div class="clinic-option ${cls}">${esc(text)}</div>`;
  }).join("");

  const result = $("#clinicResult");
  result.innerHTML = `<div class="verdict ${ok ? "correct" : "wrong"}">${ok ? "&#10004; Correct" : "&#10007; Not quite"}</div>
    <div class="result-row"><b>Your choice:</b> ${esc(chosen)}</div>
    <div class="result-row"><b>Correct:</b> ${esc(item.correct)}</div>
    <div class="result-row"><b>Topic:</b> ${esc(item.topic)}</div>
    <div class="result-row"><b>Explanation:</b> ${esc(item.explanation)}</div>
    <div class="result-rows">${rows}</div>`;
  result.classList.remove("hidden");
  card.classList.add("dim");
}

function saveUser() {
  return ls.set(STORAGE_KEY, state.user);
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
window.addEventListener("storage", (event) => {
  if (event.key !== STORAGE_KEY || !event.newValue) return;
  try {
    state.user = JSON.parse(event.newValue);
    applyTheme();
    if (state.tab === "library") renderLibrary();
  } catch (err) {}
});
init();

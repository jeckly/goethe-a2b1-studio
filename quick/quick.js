/* ==========================================================================
   Goethe Study — /quick/ (5-Minute Quick) JS
   Pure ES6, CSP-safe, NO inline scripts. Shares localStorage key "goethe_study_user" with /.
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

/* ---------------- config ---------------- */
const CONFIG = {
  startDate: "2026-12-21",
};

/* ---------------- state ---------------- */
let state = {
  user: ls.get(STORAGE_KEY) || { done: {}, mistakes: [], journal: [], errorTags: {}, theme: "light", voiceRate: 1.0, fontSize: 1.0, lastDay: null, lastBackupTs: null },
  dayId: null,
  dayPayload: null,
  weekData: null,
  bridgeCards: [],
  bridgeIdx: 0,
};
let quickPlayer = null;

/* ---------------- helpers ---------------- */
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));
const esc = (t) => { const d = document.createElement("div"); d.textContent = t; return d.innerHTML; };
const toast = (msg, ms = 2000) => {
  const el = $("#toast") || $("#quickToast");
  if (el) { el.textContent = msg; el.classList.add("show"); setTimeout(() => el.classList.remove("show"), ms); }
};

async function fetchJson(p) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10000);
  try {
    const r = await fetch(p, { cache: "no-cache", signal: ctrl.signal });
    if (!r.ok) throw new Error("HTTP " + r.status + " " + p);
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

/* ---------------- theme sync ---------------- */
function applyTheme() {
  const t = state.user.theme || "light";
  document.documentElement.setAttribute("data-theme", t);
}
$("#btnTheme").onclick = () => {
  const n = document.documentElement.getAttribute("data-theme") === "light" ? "dark" : "light";
  document.documentElement.setAttribute("data-theme", n);
  state.user.theme = n;
  saveUser();
};

/* ---------------- date -> dayId ---------------- */
function computeDayId(totalDays) {
  const start = new Date(2026, 11, 21);
  start.setHours(0, 0, 0, 0);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const diff = Math.round((today - start) / 86400000);
  let idx = diff + 1;
  if (idx < 1) idx = 1;
  const cap = totalDays;
  if (idx > cap) idx = cap;
  return `D${String(idx).padStart(2, "0")}`;
}

/* ---------------- load data ---------------- */
async function fetchJson(path) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(path, { cache: "no-cache", signal: controller.signal });
    if (!response.ok) throw new Error("HTTP " + response.status + " " + path);
    return await response.json();
  } finally { clearTimeout(timer); }
}
async function loadDaysIndex() {
  return fetchJson("/data/days_index.json");
}
async function loadWeek(w) {
  return fetchJson(`/data/week_${String(w).padStart(2, "0")}.json`);
}
async function loadBridges() {
  return fetchJson("/data/bridge_library.json");
}

/* ---------------- render ---------------- */
function renderHeader() {
  const today = new Date();
  $("#quickDate").textContent = today.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  const day = state.dayId;
  const badge = $("#quickDayBadge");
  const week = state.dayPayload?.week_num;
  badge.textContent = `${day} ${week ? "· Week " + week : ""}`;
  $("#quickModule").textContent = state.dayPayload?.module || "";
}

function renderStep1() {
  const it = (state.dayPayload?.items || [])[0] || {};
  const mod = (state.dayPayload?.module || "").toLowerCase();
  const sol = state.dayPayload?.solution || {};
  let html = "";
  if (mod === "lesen" || mod === "lesen_b1") {
    const text = it.text || "";
    html += `<div class="exam-text">${esc(text.slice(0, 180))}${text.length > 180 ? " …" : ""}</div>`;
    if (it.questions?.length) {
      const q = it.questions[0];
      html += `<div class="options mt-8"><fieldset class="quick-question"><legend>${esc(q.q)}</legend>`;
      q.options.forEach((opt, j) => {
        html += `<label class="opt-row"><input type="radio" name="q0" value="${j}" class="radio-accent"><span>${esc(opt)}</span></label>`;
      });
      html += `</fieldset></div>`;
      state.dayPayload._quickCorrect = GoetheQuiz.answerIndex(q);
      state.dayPayload._quickExplanation = q.explanation;
      state.dayPayload._quickOptions = q.options;
    }
  } else if (mod === "horen" || mod === "hören") {
    html += `<p class="subtle">Listen for the main idea, then answer the first question.</p>
      <div id="quickListeningPlayer"></div>
      <div class="mt-8"><button class="btn outline small" id="quickTranscriptButton"
        aria-expanded="false" aria-controls="quickTranscript">Show transcript</button>
        <div id="quickTranscript" class="listen-transcript hidden" lang="de"></div></div>`;
    if (it.questions?.length) {
      const q = it.questions[0];
      html += `<div class="options mt-8"><fieldset class="quick-question"><legend>${esc(q.q)}</legend>`;
      q.options.forEach((opt, j) => {
        html += `<label class="opt-row"><input type="radio" name="q0" value="${j}" class="radio-accent"><span>${esc(opt)}</span></label>`;
      });
      html += `</fieldset></div>`;
      state.dayPayload._quickCorrect = GoetheQuiz.answerIndex(q);
      state.dayPayload._quickExplanation = q.explanation;
      state.dayPayload._quickOptions = q.options;
    }
  } else if (mod === "schreiben") {
    html += `<div><b>Task:</b> ${esc(it.task || "")}</div>`;
    if (it.leitpunkte?.length) {
      html += `<div class="mt-2"><b>Leitpunkte:</b><ul class="list-plain">`;
      it.leitpunkte.slice(0, 2).forEach((lp) => html += `<li class="li-tight">${esc(lp)}</li>`);
      html += `</ul></div>`;
    }
  } else if (mod === "sprechen") {
    html += `<div><b>Part 1 prompts:</b></div>`;
    if (it.teil1?.length) {
      html += `<ul class="list-plain">`;
      it.teil1.slice(0, 2).forEach((p) => html += `<li class="li-tight">${esc(p)}</li>`);
      html += `</ul>`;
    }
  } else {
    html += `<div class="subtle">Unknown module: ${esc(mod)}</div>`;
  }
  $("#quickItem").innerHTML = html;

  if (quickPlayer) { quickPlayer.dispose(); quickPlayer = null; }
  const playerHost = $("#quickListeningPlayer");
  if (playerHost) {
    const transcript = sol.transcript || [];
    quickPlayer = GoetheListening.mount(playerHost, {
      lines: transcript, rate: state.user.voiceRate || 1, voiceUri: state.user.voiceUri,
      distinctVoices: state.user.listenDistinctVoices,
      onRate: (rate) => { state.user.voiceRate = rate; saveUser(); },
      onDistinct: (value) => { state.user.listenDistinctVoices = value; saveUser(); }
    });
    $("#quickTranscriptButton").onclick = () => {
      const panel = $("#quickTranscript");
      const shown = !panel.classList.toggle("hidden");
      if (shown) panel.innerHTML = transcript.map(t =>
        `<p><b>${esc(t.speaker || "")}:</b> ${esc(t.text)}</p>`).join("");
      $("#quickTranscriptButton").setAttribute("aria-expanded", String(shown));
      $("#quickTranscriptButton").textContent = shown ? "Hide transcript" : "Show transcript";
    };
  }

  // Reveal setup
  const wrap = $("#quickRevealWrap");
  wrap.classList.toggle("hidden", state.dayPayload._quickCorrect === undefined);
  $("#quickItem").onchange = () => {
    $("#quickAnswer").classList.remove("show");
    $("#quickAnswer").innerHTML = "";
  };
}

function showAnswer() {
  const correct = state.dayPayload._quickCorrect;
  const expl = state.dayPayload._quickExplanation;
  const sel = document.querySelector('input[name="q0"]:checked');
  if (!sel) { toast("Choose an answer first."); return; }
  const chosen = sel ? parseInt(sel.value, 10) : -1;
  const ok = chosen === correct;
  const ans = $("#quickAnswer");
  ans.innerHTML = `<div class="${ok ? "ok" : "wrong"}">${ok ? "&#10004; Correct" : "&#10007; Wrong"}</div>
    <div class="ans-expl"><b>Correct answer:</b> ${esc((state.dayPayload._quickOptions || [])[correct] || "")}</div>
    <div class="ans-expl">${esc(expl || "")}</div>`;
  ans.classList.add("show");
}

function renderBridge() {
  if (!state.bridgeCards.length) { $("#quickBridge").innerHTML = '<div class="subtle">No bridge cards loaded.</div>'; return; }
  const c = state.bridgeCards[state.bridgeIdx % state.bridgeCards.length];
  $("#quickSentPrompt").textContent = "Write a sentence using: " + c.de;
  $("#quickBridge").innerHTML = `<div class="de">${esc(c.de)}</div><div class="en">&rarr; ${esc(c.en)}</div>${c.note ? `<span class="note">${esc(c.note)}</span>` : ""}`;
}
$("#btnAnother").onclick = () => {
  state.bridgeIdx++;
  renderBridge();
};

function saveUser() {
  return ls.set(STORAGE_KEY, state.user);
}
function saveQuickSentence() {
  const text = $("#quickSentArea").value.trim();
  if (!text) { toast("Write a sentence first."); return false; }
  if (!state.user.journal) state.user.journal = [];
  if (!state.user.journal.some((e) => e.day === state.dayId && e.text === text)) {
    state.user.journal.push({ day: state.dayId || "Quick", text });
  }
  const saved = saveUser();
  $("#quickSaveStatus").textContent = saved ? "Saved to your journal." : "Available for this session only.";
  return true;
}
$("#btnSaveSentence").onclick = saveQuickSentence;

/* ---------------- mark win done ---------------- */
function showNextQuickDay() {
  const button = $("#btnQuickNext");
  const days = state.daysIndex || [];
  const pos = days.findIndex(day => day.day_id === state.dayId);
  const next = [...days.slice(pos + 1), ...days.slice(0, pos + 1)]
    .find(day => !(state.user.done || {})[day.day_id]);
  button.classList.toggle("hidden", !next);
  if (!next) return;
  button.textContent = "Continue to " + next.day_id;
  button.onclick = () => {
    const url = new URL(location.href);
    url.searchParams.set("day", next.day_id);
    location.href = url.href;
  };
}
$("#btnWinDone").onclick = () => {
  if (!state.dayId) return;
  if (!state.user.done) state.user.done = {};
  if (state.user.done[state.dayId]) { toast("This day is already complete."); return; }
  if ($("#quickSentArea").value.trim()) saveQuickSentence();
  state.user.done[state.dayId] = { mode: "lazy", ts: new Date().toISOString() };
  state.user.lastDay = state.dayId;
  saveUser();
  toast("5-Min Win logged!");
  $("#btnWinDone").disabled = true;
  $("#btnWinDone").textContent = "Done ✓";
  showNextQuickDay();
};

/* ---------------- init ---------------- */
async function init() {
  applyTheme();
  try {
    const idx = await loadDaysIndex();
    state.daysIndex = idx;
    const scheduled = computeDayId(idx.length);
    state.dayId = scheduled;
    const done = state.user.done || {};
    if (done[scheduled]) {
      const pos = idx.findIndex((day) => day.day_id === scheduled);
      const next = [...idx.slice(pos + 1), ...idx.slice(0, pos + 1)].find((day) => !done[day.day_id]);
      if (next) state.dayId = next.day_id;
    }
    const suggested = state.dayId;
    const requested = new URLSearchParams(location.search).get("day");
    if (idx.some(day => day.day_id === requested)) state.dayId = requested;
    const select = $("#quickDaySelect");
    idx.forEach(day => {
      const option = document.createElement("option");
      option.value = day.day_id;
      option.textContent = day.day_id + " · " + day.module + " · " + day.title + (done[day.day_id] ? " · Complete" : "");
      select.appendChild(option);
    });
    select.value = state.dayId;
    select.disabled = false;
    select.onchange = () => {
      const url = new URL(location.href);
      url.searchParams.set("day", select.value);
      location.href = url.href;
    };
    $("#quickStudioLink").href = "/?view=runner&day=" + encodeURIComponent(state.dayId);
    $("#quickScheduleHint").textContent = state.dayId !== suggested
      ? "Selected " + state.dayId + "."
      : state.dayId !== scheduled
      ? scheduled + " is complete. Suggested next session: " + state.dayId + "."
      : done[scheduled] ? "Plan complete. Review your work in Full Studio." : "A short practice session for today.";
    const dayMeta = idx.find((d) => d.day_id === state.dayId);
    if (!dayMeta) { toast("Day not found"); return; }

    const weekNum = dayMeta.week_num;
    state.weekData = await loadWeek(weekNum);
    state.dayPayload = state.weekData.days.find((d) => d.day_id === state.dayId) || null;

    renderHeader();
    renderStep1();
    loadBridges().then(bridges => {
      state.bridgeCards = bridges.cards || [];
      renderBridge();
    }).catch(() => { state.bridgeCards = []; renderBridge(); });
    const area = $("#quickSentArea");
    const status = $("#quickSaveStatus");
    area.value = (state.user.quickDrafts || {})[state.dayId] || "";
    if (area.value) status.textContent = "Saved sentence restored.";
    area.oninput = () => {
      if (!state.user.quickDrafts) state.user.quickDrafts = {};
      state.user.quickDrafts[state.dayId] = area.value;
      status.textContent = saveUser() ? "Sentence saved on this device." : "Sentence is available for this session only.";
    };
    if (state.user.done && state.user.done[state.dayId]) {
      $("#btnWinDone").disabled = true;
      $("#btnWinDone").textContent = "Already complete";
      showNextQuickDay();
    }

    // Keypad for sentence box
    $$(".keypad .btn[data-char]").forEach((b) => {
      b.onclick = () => {
        const area = $("#quickSentArea");
        const pos = area.selectionStart;
        area.value = area.value.slice(0, pos) + b.getAttribute("data-char") + area.value.slice(area.selectionEnd);
        area.selectionStart = area.selectionEnd = pos + 1;
        area.focus();
        area.dispatchEvent(new Event("input", { bubbles: true }));
      };
    });
  } catch (err) {
    showErrorCard("/data/", err);
  }
}

window.addEventListener("storage", (event) => {
  if (event.key !== STORAGE_KEY || !event.newValue) return;
  try { state.user = JSON.parse(event.newValue); applyTheme(); } catch (err) {}
});
init();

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
  user: ls.get(STORAGE_KEY) || { done: {}, mistakes: [], journal: [], errorTags: {}, theme: "dark", voiceRate: 1.0, fontSize: 1.0, lastDay: null, lastBackupTs: null, zertivaUrl: "https://zertiva-b1.vercel.app" },
  dayId: null,
  dayPayload: null,
  weekData: null,
  bridgeCards: [],
  bridgeIdx: 0,
};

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

/* ---------------- theme sync ---------------- */
function applyTheme() {
  const t = state.user.theme || "dark";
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
  const start = new Date(CONFIG.startDate);
  start.setHours(0, 0, 0, 0);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const diff = Math.round((today - start) / 86400000);
  let idx = diff + 1;
  if (idx < 1) idx = 1;
  const cap = totalDays || 49;
  if (idx > cap) idx = cap;
  return `D${String(idx).padStart(2, "0")}`;
}

/* ---------------- load data ---------------- */
async function loadDaysIndex() {
  const r = await fetch("/data/days_index.json", { cache: "no-cache" });
  if (!r.ok) throw new Error("days_index.json fetch failed");
  return r.json();
}
async function loadWeek(w) {
  const r = await fetch(`/data/week_${String(w).padStart(2, "0")}.json`, { cache: "no-cache" });
  if (!r.ok) throw new Error("week fetch failed");
  return r.json();
}
async function loadBridges() {
  const r = await fetch("/data/bridge_library.json", { cache: "no-cache" });
  if (!r.ok) throw new Error("bridge_library.json fetch failed");
  return r.json();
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
      html += `<div class="options" style="margin-top:8px;"><div class="option"><span class="label">${esc(q.q)}</span>`;
      q.options.forEach((opt, j) => {
        html += `<label style="display:flex;align-items:center;gap:8px;margin-top:4px;"><input type="radio" name="q0" value="${j}" style="accent-color:var(--primary);"><span>${esc(opt)}</span></label>`;
      });
      html += `</div></div>`;
      state.dayPayload._quickCorrect = q.answer;
      state.dayPayload._quickExplanation = q.explanation;
    }
  } else if (mod === "horen") {
    const transcript = sol.transcript || [];
    if (transcript.length) {
      const t = transcript[0];
      html += `<div class="exam-text"><b>${esc(t.speaker)}:</b> ${esc(t.text.slice(0, 200))}</div>`;
    } else {
      html += `<div class="exam-text">No transcript available.</div>`;
    }
    if (it.questions?.length) {
      const q = it.questions[0];
      html += `<div class="options" style="margin-top:8px;"><div class="option"><span class="label">${esc(q.q)}</span>`;
      q.options.forEach((opt, j) => {
        html += `<label style="display:flex;align-items:center;gap:8px;margin-top:4px;"><input type="radio" name="q0" value="${j}" style="accent-color:var(--primary);"><span>${esc(opt)}</span></label>`;
      });
      html += `</div></div>`;
      state.dayPayload._quickCorrect = q.answer;
      state.dayPayload._quickExplanation = q.explanation;
    }
    // TTS play button for first line
    if (transcript.length && "speechSynthesis" in window) {
      html += `<div style="margin-top:8px;"><button class="btn outline small" id="btnPlayQuick">&#9654; Play first line</button></div>`;
    }
  } else if (mod === "schreiben") {
    html += `<div><b>Task:</b> ${esc(it.task || "")}</div>`;
    if (it.leitpunkte?.length) {
      html += `<div style="margin-top:6px;"><b>Leitpunkte:</b><ul style="margin:4px 0 0 18px;">`;
      it.leitpunkte.slice(0, 2).forEach((lp) => html += `<li style="margin:3px 0;">${esc(lp)}</li>`);
      html += `</ul></div>`;
    }
  } else if (mod === "sprechen") {
    html += `<div><b>Part 1 prompts:</b></div>`;
    if (it.teil1?.length) {
      html += `<ul style="margin:4px 0 0 18px;">`;
      it.teil1.slice(0, 2).forEach((p) => html += `<li style="margin:3px 0;">${esc(p)}</li>`);
      html += `</ul>`;
    }
  } else {
    html += `<div class="subtle">Unknown module: ${esc(mod)}</div>`;
  }
  $("#quickItem").innerHTML = html;

  // TTS handler for Hörer
  const btnPlay = $("#btnPlayQuick");
  if (btnPlay) {
    const transcript = sol.transcript || [];
    btnPlay.onclick = () => {
      if (transcript.length) {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(transcript[0].text);
        u.lang = "de-DE";
        u.rate = state.user.voiceRate || 1.0;
        const v = window.speechSynthesis.getVoices().find((x) => x.lang === "de-DE");
        if (v) u.voice = v;
        window.speechSynthesis.speak(u);
      }
    };
  }

  // Reveal setup
  const wrap = $("#quickRevealWrap");
  if (state.dayPayload._quickCorrect !== undefined) wrap.style.display = "block";
  else wrap.style.display = "none";
}

function showAnswer() {
  const correct = state.dayPayload._quickCorrect;
  const expl = state.dayPayload._quickExplanation;
  const sel = document.querySelector('input[name="q0"]:checked');
  const chosen = sel ? parseInt(sel.value, 10) : -1;
  const ok = chosen === correct;
  const ans = $("#quickAnswer");
  ans.innerHTML = `<div class="${ok ? "ok" : "wrong"}">${ok ? "&#10004; Correct" : "&#10007; Wrong"}</div>
    <div style="margin-top:4px;color:var(--text);">${esc(expl || "")}</div>`;
  ans.classList.add("show");
}

function renderBridge() {
  if (!state.bridgeCards.length) { $("#quickBridge").innerHTML = '<div class="subtle">No bridge cards loaded.</div>'; return; }
  const c = state.bridgeCards[state.bridgeIdx % state.bridgeCards.length];
  $("#quickBridge").innerHTML = `<div class="de">${esc(c.de)}</div><div class="en">&rarr; ${esc(c.en)}</div>${c.note ? `<span class="note">${esc(c.note)}</span>` : ""}`;
}
$("#btnAnother").onclick = () => {
  state.bridgeIdx++;
  renderBridge();
};

function saveUser() {
  ls.set(STORAGE_KEY, state.user);
}

/* ---------------- mark win done ---------------- */
$("#btnWinDone").onclick = () => {
  if (!state.dayId) return;
  state.user.done[state.dayId] = { mode: "lazy", ts: new Date().toISOString() };
  state.user.lastDay = state.dayId;
  saveUser();
  toast("5-Min Win logged!");
  $("#btnWinDone").disabled = true;
  $("#btnWinDone").textContent = "Done ✓";
};

/* ---------------- init ---------------- */
async function init() {
  applyTheme();
  try {
    const idx = await loadDaysIndex();
    state.dayId = computeDayId(idx.length);
    const dayMeta = idx.find((d) => d.day_id === state.dayId);
    if (!dayMeta) { toast("Day not found"); return; }

    const weekNum = dayMeta.week_num;
    state.weekData = await loadWeek(weekNum);
    state.dayPayload = state.weekData.days.find((d) => d.day_id === state.dayId) || null;

    const bridges = await loadBridges();
    state.bridgeCards = bridges.cards || [];

    renderHeader();
    renderStep1();
    renderBridge();

    // Keypad for sentence box
    $$("#quickSentArea + .keypad .btn[data-char]").forEach((b) => {
      b.onclick = () => {
        const area = $("#quickSentArea");
        const pos = area.selectionStart;
        area.value = area.value.slice(0, pos) + b.getAttribute("data-char") + area.value.slice(pos);
        area.selectionStart = area.selectionEnd = pos + 1;
      };
    });
  } catch (err) {
    showErrorCard("/data/", err);
  }
}

init();

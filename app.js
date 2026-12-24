/* ==========================================================================
   Goethe A2->B1 Study Web App — app.js
   Pure ES6 modules (single file, CSP-safe: no inline JS, no eval).
   ========================================================================== */
"use strict";

/* ---------------- config ---------------- */
const CONFIG = {
  zertivaDefault: "https://zertiva-b1.vercel.app",
  b1Start: "2027-01-11",
  totalDays: null, // set dynamically from days_index.json.length
  lazyPassPerWeek: 1,
};

/* ---------------- state ---------------- */
let state = {
  daysIndex: [],
  weeks: {},           // week_num -> day payloads
  currentDay: null,
  user: {
    done: {},          // day_id -> {mode:'standard'|'lazy'|'weekend', ts}
    mistakes: [],      // [{day, item, q, chosen, correct}]
    journal: [],       // [{day, text, ts}]
    errorTags: {},     // tag -> count
    theme: "light",
    voiceRate: 1.0,
    fontSize: 1.0,
    practiced: [],
    lastDay: null,
    lastBackupTs: null,
    zertivaUrl: CONFIG.zertivaDefault,
  },
  synth: null,
  voices: [],
  swReg: null,
  installPrompt: null,
};

/* ---------------- helpers ---------------- */
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));
const esc = (t) => {
  const d = document.createElement("div");
  d.textContent = t;
  return d.innerHTML;
};
const vibrate = (ms = 15) => { try { if ("vibrate" in navigator) navigator.vibrate(ms); } catch (e) {} };
const toast = (msg, ms = 2200) => {
  const el = $("#toast");
  el.textContent = msg;
  el.classList.add("show");
  setTimeout(() => el.classList.remove("show"), ms);
};
const showView = (id) => {
  $$(".view").forEach((v) => {
    const target = v.id === `view-${id}`;
    v.classList.toggle("hidden", !target);
    v.classList.toggle("active", target);
  });
  $$(".nav-item").forEach((n) => n.classList.toggle("active", n.dataset.view === id));
  window.scrollTo(0, 0);
};

/* ---------------- data load ---------------- */
async function loadData() {
  try {
    const idx = await fetchJson("/data/days_index.json");
    CONFIG.totalDays = idx.length;
    state.daysIndex = idx;
    const byWeek = {};
    for (const d of idx) {
      const w = d.week_num;
      if (!byWeek[w]) byWeek[w] = [];
      byWeek[w].push(d.day_id);
    }
    state.weekCache = {};
    renderToday();
    renderRoadmap();
    renderDrill();
    renderProgress();
    updateInstallBtn();
  } catch (err) {
    renderErrorFallback("/data/days_index.json", err);
  }
}

async function loadWeek(w) {
  if (state.weekCache[w]) return state.weekCache[w];
  try {
    const data = await fetchJson(`/data/week_${String(w).padStart(2, "0")}.json`);
    state.weekCache[w] = data;
    return data;
  } catch (err) {
    renderErrorFallback(`/data/week_${String(w).padStart(2, "0")}.json`, err);
    return null;
  }
}

function getDayPayload(dayId) {
  const wk = state.daysIndex.find((d) => d.day_id === dayId);
  if (!wk) return null;
  const cache = state.weekCache[wk.week_num];
  if (!cache) return null;
  return cache.days.find((d) => d.day_id === dayId) || null;
}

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

function showErrorCard(url, err) {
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

function renderErrorFallback(url, err) {
  const wrap = showErrorCard(url, err);
  const msg = err instanceof Error ? err.message : String(err);
  wrap.innerHTML = `
    <div class="err-title">Gagal memuat data</div>
    <div class="err-meta">URL: <code class="err-code">${esc(url)}</code></div>
    <div class="err-meta err-break">${esc(msg)}</div>
    <button class="btn primary small err-action" id="btnClearCacheReload">Clear offline cache &amp; reload</button>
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

/* ---------------- Today view ---------------- */
/* CSP-safe progress: render N segments, mark `done` of them (no inline width) */
function paintSegs(container, done, total) {
  if (!container) return;
  container.innerHTML = "";
  const n = Math.max(1, total || 1);
  for (let i = 0; i < n; i++) {
    const s = document.createElement("div");
    s.className = "progress-seg" + (i < done ? " done" : "");
    container.appendChild(s);
  }
}

function renderToday() {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const start = new Date(2026, 11, 21); // D01 date
  const lastDay = state.daysIndex[state.daysIndex.length - 1];
  const b1 = new Date(2027, 0, 11);     // B1 start
  const diffDays = Math.round((today - start) / 86400000);
  let dayId = null;
  if (diffDays >= 0 && diffDays < CONFIG.totalDays) {
    dayId = `D${String(diffDays + 1).padStart(2, "0")}`;
  } else if (diffDays < 0) {
    dayId = "D01";
  } else {
    dayId = lastDay ? lastDay.day_id : "D01";
  }
  const day = state.daysIndex.find((d) => d.day_id === dayId);
  const badge = $("#dayBadge");
  const title = $("#missionTitle");
  const module = $("#missionModule");
  const sub = $("#todaySub");
  const dateEl = $("#todayDate");
  dateEl.textContent = today.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });

  if (day) {
    badge.textContent = day.day_id;
    badge.className = "day-badge" + (day.is_weekend ? " weekend" : "");
    title.textContent = day.title;
    module.textContent = `${day.level_badge} \u00b7 ${day.module} \u00b7 ${day.minutes} min`;
    sub.textContent = day.instructions;
  } else {
    badge.textContent = dayId;
    title.textContent = "No scheduled day";
    module.textContent = "";
    sub.textContent = "";
  }
  // momentum strip
  const doneKeys = Object.keys(state.user.done || {});
  $("#streakVal").textContent = computeStreak();
  $("#doneVal").textContent = doneKeys.length;
  $("#doneLabel").textContent = ` / ${CONFIG.totalDays} done`;
  const b1Date = new Date(b1);
  const d = Math.round((b1 - today) / 86400000);
  $("#countdownEl").textContent = d > 0 ? `${d} days to B1 start (11 Jan 2027)` : "B1 phase active";
  // progress bar
  const fill = $("#progressFill");
  if (fill) {
    const pct = CONFIG.totalDays ? Math.round((doneKeys.length / CONFIG.totalDays) * 100) : 0;
    paintSegs(fill, doneKeys.length, CONFIG.totalDays);
  }
  // week strip
  const ws = $("#weekStrip");
  if (ws && state.daysIndex.length) {
    ws.innerHTML = "";
    // show current week days (D01-D07 style)
    const today = new Date(); today.setHours(0,0,0,0);
    const start = new Date(2026,11,21);
    const curW = Math.ceil(((today - start)/86400000 + 1) / 7) || 1;
    const wd = state.daysIndex.filter((d) => d.week_num === curW);
    wd.forEach((d) => {
      const dot = document.createElement("div");
      const num = d.day_number != null ? d.day_number : String(Number(d.day_id.slice(1))).padStart(2, "0");
      dot.className = "week-dot" + (state.user.done[d.day_id] ? " done" : "") + (d.day_id === dayId ? " active" : "");
      dot.textContent = num;
      dot.title = `${d.day_id} \u00b7 ${d.title}`;
      dot.setAttribute("aria-label", `${d.day_id} \u2014 ${d.title}`);
      dot.onclick = () => openDay(d.day_id);
      ws.appendChild(dot);
    });
  }
  // bridge of day
  const bod = $("#bridgeOfDay");
  if (bod) {
    fetchJson("/data/bridge_library.json").then((data) => {
      const cards = (data.cards || []);
      if (cards.length) {
        const pick = cards[Math.floor(Math.random() * cards.length)];
        bod.classList.remove("hidden");
        bod.innerHTML = `<div class="eyebrow">Bridge of the Day</div><div class="de">${esc(pick.de)}</div><div class="en">&rarr; ${esc(pick.en)}</div>${pick.note ? `<div class="note">${esc(pick.note)}</div>` : ""}`;
      }
    }).catch(() => {});
  }
  // mission preview from day payload if available
  const preview = $("#missionPreview");
  if (preview && day) {
    // load week to get german text
    loadWeek(day.week_num || 1).then((bundle) => {
      const dp = bundle ? bundle.days.find((x) => x.day_id === day.day_id) : null;
      if (dp) {
        const it = (dp.items || [])[0] || {};
        const txt = it.text || it.task || (it.teil1 && it.teil1[0]) || "";
        if (txt) {
          preview.classList.remove("hidden");
          preview.textContent = txt.slice(0, 180) + (txt.length > 180 ? " …" : "");
        } else {
          preview.classList.add("hidden");
        }
      }
    }).catch(() => { preview.classList.add("hidden"); });
  }
  // primary CTA (Start/Resume today) + secondary resume of an unfinished last day
  const openBtn = $("#btnOpenToday");
  const actions = $("#resumeActions");
  if (actions) actions.innerHTML = "";
  if (openBtn) {
    if (day && state.user.done[day.day_id]) {
      openBtn.textContent = `\u2713 ${day.day_id} done`;
      openBtn.disabled = true;
    } else if (day && state.user.lastDay === day.day_id) {
      openBtn.textContent = `\u25b6 Resume ${day.day_id}`;
    } else {
      openBtn.textContent = day ? `\u25b6 Start ${day.day_id}` : "\u25b6 Start";
    }
    openBtn.onclick = () => { if (day) openDay(day.day_id); };
  }
  if (actions && day && !state.user.done[day.day_id] && state.user.lastDay
      && state.user.lastDay !== day.day_id && !state.user.done[state.user.lastDay]) {
    const r = document.createElement("button");
    r.className = "btn outline";
    r.textContent = `Resume ${state.user.lastDay}`;
    r.onclick = () => openDay(state.user.lastDay);
    actions.appendChild(r);
  }
  // energy mode buttons open the current day (previously unbound)
  [["btnStandard"], ["btnLazy"], ["btnWeekend"]].forEach(([id]) => {
    const b = $("#" + id);
    if (b) b.onclick = () => { if (day) openDay(day.day_id); };
  });
  // highlight done
  $$("#view-today .day-row").forEach(() => {}); // rendered in roadmap
}

function computeStreak() {
  // simplified: count consecutive done days ending today
  const done = state.user.done || {};
  let streak = 0;
  let d = new Date();
  d.setHours(0, 0, 0, 0);
  const start = new Date(2026, 11, 21);
  let idx = 0;
  while (true) {
    const id = `D${String(idx + 1).padStart(2, "0")}`;
    if (done[id]) { streak++; idx++; } else break;
    if (idx >= CONFIG.totalDays) break;
    const nd = new Date(start);
    nd.setDate(nd.getDate() + idx);
    if (nd > d) break;
  }
  return streak;
}

/* ---------------- Roadmap ---------------- */
async function renderRoadmap() {
  const pills = $("#weekPills");
  const filters = $("#roadmapFilters");
  const list = $("#roadmapList");
  const planLabel = $("#planDaysLabel");
  if (planLabel) planLabel.textContent = `${CONFIG.totalDays}-Day Plan`;
  pills.innerHTML = "";
  filters.innerHTML = "";
  list.innerHTML = "";
  const weeks = [...new Set(state.daysIndex.map((d) => d.week_num))].sort((a, b) => a - b);
  let activeWeek = weeks[0];
  // default to current week
  const today = new Date(); today.setHours(0,0,0,0);
  const start = new Date(2026,11,21);
  const curW = Math.ceil(((today - start)/86400000 + 1) / 7);
  if (weeks.includes(curW)) activeWeek = curW;

  const filterSet = new Set(["All"]);
  state.daysIndex.forEach((d) => {
    if (d.level_badge) filterSet.add(d.level_badge);
    if (d.is_weekend) filterSet.add("Weekends");
  });
  let currentFilter = "All";
  const renderFilter = (f) => {
    const b = document.createElement("div");
    b.className = "filter" + (f === currentFilter ? " active" : "");
    b.textContent = f;
    b.onclick = () => { currentFilter = f; renderWeek(activeWeek); };
    filters.appendChild(b);
  };
  filterSet.forEach(renderFilter);

  weeks.forEach((w) => {
    const p = document.createElement("div");
    p.className = "week-pill" + (w === activeWeek ? " active" : "");
    p.textContent = `W${w}`;
    p.onclick = () => { activeWeek = w; $$(".week-pill").forEach(x=>x.classList.remove("active")); p.classList.add("active"); renderWeek(w); };
    pills.appendChild(p);
  });

  const renderWeek = (w) => {
    list.innerHTML = "";
    const dayIds = state.weekCache ? null : null;
    // need full payloads for titles/modules -> load week
    loadWeek(w).then((bundle) => {
      list.innerHTML = "";
      bundle.days.forEach((d) => {
        const row = document.createElement("div");
        row.className = "day-row";
        row.dataset.dayId = d.day_id;
        const done = !!state.user.done[d.day_id];
        const mode = state.user.done[d.day_id] ? state.user.done[d.day_id].mode : "";
        row.innerHTML = `
          <div class="num">${d.day_number != null ? d.day_number : String(Number(d.day_id.slice(1))).padStart(2, "0")}</div>
          <div class="info">
            <div class="title">${esc(d.title)}</div>
            <div class="meta">${d.level_badge} \u00b7 ${d.module} \u00b7 ${d.minutes} min${d.is_weekend ? " \u00b7 weekend" : ""}</div>
          </div>
          <div class="${done ? 'done' : 'lazy'}">${done ? (mode === "lazy" ? "Lazy" : "Done") : "\u25cf"}</div>
          <div class="chev">&#9654;</div>
        `;
        row.onclick = () => openDay(d.day_id);
        list.appendChild(row);
      });
      $$(".filter").forEach((f) => {
        f.classList.toggle("active", f.textContent === currentFilter);

      });
      // apply filter
      $$(".day-row").forEach((row) => {
        const meta = row.querySelector(".meta").textContent;
        let show = true;
        if (currentFilter === "Weekends") show = meta.includes("weekend");
        else if (currentFilter !== "All") show = meta.startsWith(currentFilter);
        row.classList.toggle("hidden", !show);
      });
    });
  };
  renderWeek(activeWeek);
}

/* ---------------- Drill ---------------- */
async function renderDrill() {
  // mistakes
  const mList = $("#mistakesList");
  mList.innerHTML = "";
  if (!state.user.mistakes || state.user.mistakes.length === 0) {
    mList.innerHTML = '<div class="empty">No mistakes yet. Ace your exams!</div>';
  } else {
    [...state.user.mistakes].reverse().slice(0, 12).forEach((m) => {
      const el = document.createElement("div");
      el.className = "card card-small";
      el.innerHTML = `<div class="mistake-day">${esc(m.day)}</div>
        <div class="mistake-q">${esc(m.q)}</div>
        <div class="mistake-meta">Chose: ${esc(m.chosen)} \u2192 Correct: ${esc(m.correct)}</div>`;
      el.onclick = () => openDay(m.day);
      mList.appendChild(el);
    });
  }
  // bridge search
  const bridgeList = $("#bridgeList");
  const search = $("#drillSearch");
  let bridgeCards = [];
  const data = await fetchJson("/data/bridge_library.json");
  bridgeCards = data.cards;
  const practiced = new Set(state.user.practiced || []);
  const savePracticed = (de) => {
    if (!state.user.practiced) state.user.practiced = [];
    if (!state.user.practiced.includes(de)) state.user.practiced.push(de);
    saveUser();
  };
  function renderJournal() {
    const jList = $("#journalList");
    jList.innerHTML = "";
    if (!state.user.journal || state.user.journal.length === 0) {
      jList.innerHTML = '<div class="empty">No journal entries yet. Write sentences in the day runner!</div>';
      return;
    }
    [...state.user.journal].reverse().slice(0, 12).forEach((e) => {
      const el = document.createElement("div");
      el.className = "journal-entry";
      el.innerHTML = `<div class="day">${esc(e.day)}</div><div class="text">${esc(e.text)}</div>`;
      jList.appendChild(el);
    });
  }
  function renderBridges(filter) {
    bridgeList.innerHTML = "";
    const f = filter.toLowerCase();
    const list = bridgeCards.filter((c) => c.de.toLowerCase().includes(f) || c.en.toLowerCase().includes(f));
    if (list.length === 0) { bridgeList.innerHTML = '<div class="empty">No matches.</div>'; return; }
    list.forEach((c) => {
      const el = document.createElement("div");
      el.className = "bridge-card";
      el.setAttribute("role", "button");
      el.setAttribute("tabindex", "0");
      el.innerHTML = `<div class="bc-main">
          <div class="de">${esc(c.de)}</div>
          <div class="en">${esc(c.en)}</div>
          <div class="note">${esc(c.note)}</div>
          <div class="bc-hint">Click to practice</div>
        </div>
        <div class="bc-detail hidden">
          <p class="subtle"><b>Usage tip:</b> ${esc(c.note || "Practice this phrase in your own sentence.")}</p>
          <p class="subtle"><b>Example:</b> write your own sentence using the German phrase.</p>
          <textarea class="write-area bc-practice" placeholder="Your German sentence..."></textarea>
          <div class="flex-row mt-8">
            <button class="btn outline small" type="button">&#128266; Test de-DE</button>
            <button class="btn primary small" type="button">Save &amp; mark practiced</button>
          </div>
          <div class="bc-practice-status subtle"></div>
        </div>`;
      const detail = el.querySelector(".bc-detail");
      const speakBtn = el.querySelector(".bc-detail button");
      const saveBtn = el.querySelectorAll(".bc-detail button")[1];
      const status = el.querySelector(".bc-practice-status");
      const toggle = () => {
        const open = detail.classList.toggle("hidden");
        el.classList.toggle("expanded", !open);
        if (!open) {
          if (practiced.has(c.de)) { status.textContent = "Marked practiced."; saveBtn.disabled = true; }
          else status.textContent = "Write a sentence, then save & mark practiced.";
        }
      };
      el.onclick = toggle;
      el.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); } };
      speakBtn.onclick = (e) => {
        e.stopPropagation();
        try {
          if (!("speechSynthesis" in window)) { status.textContent = "Speech synthesis not available."; return; }
          window.speechSynthesis.cancel();
          const u = new SpeechSynthesisUtterance(c.de);
          u.lang = "de-DE"; u.rate = state.user.voiceRate || 1.0;
          const v = (state.voices || []).find((x) => x.lang === "de-DE");
          if (v) u.voice = v;
          window.speechSynthesis.speak(u);
          status.textContent = "Playing audio...";
        } catch (err) { status.textContent = "Audio unavailable: " + err.message; }
      };
      saveBtn.onclick = (e) => {
        e.stopPropagation();
        const area = el.querySelector(".bc-practice");
        const text = (area.value || "").trim();
        if (!text) { status.textContent = "Write a sentence first."; return; }
        if (!state.user.journal) state.user.journal = [];
        state.user.journal.push({ day: "Drill", text });
        savePracticed(c.de);
        status.textContent = "Saved & marked practiced.";
        saveBtn.disabled = true;
        renderJournal();
      };
      bridgeList.appendChild(el);
    });
  }
  renderBridges("");
  search.addEventListener("input", (e) => renderBridges(e.target.value));
  // journal
  renderJournal();
}

/* ---------------- Progress ---------------- */
async function renderProgress() {
  const stats = $("#progressStats");
  const chartModules = $("#chartModules");
  const chartErrors = $("#chartErrors");
  const gate = $("#gateCard");
  stats.innerHTML = "";
  chartModules.innerHTML = "";
  chartErrors.innerHTML = "";
  gate.innerHTML = "";

  const mods = { Lesen: 0, Horen: 0, Schreiben: 0, Sprechen: 0 };
  let doneCount = 0;
  state.daysIndex.forEach((d) => {
    if (state.user.done[d.day_id]) { doneCount++; mods[d.module] = (mods[d.module] || 0) + 1; }
  });
  const modOrder = ["Lesen", "Hören", "Schreiben", "Sprechen"];
  modOrder.forEach((m) => {
    const c = document.createElement("div");
    c.className = "stat-card";
    c.innerHTML = `<span class="val">${mods[m] || 0}</span><span class="lab">${m}</span>`;
    stats.appendChild(c);
  });
  const total = state.daysIndex.length;
  const pct = total ? Math.round((doneCount / total) * 100) : 0;
  const c = document.createElement("div");
  c.className = "stat-card";
  c.innerHTML = `<span class="val">${pct}%</span><span class="lab">overall complete</span>`;
  stats.appendChild(c);

  // module bars
  modOrder.forEach((m) => {
    const totalM = state.daysIndex.filter((d) => d.module === m).length;
    const doneM = mods[m] || 0;
    const p = totalM ? Math.round((doneM / totalM) * 100) : 0;
    const wrap = document.createElement("div");
    wrap.className = "bar";
    const segs = document.createElement("div");
    segs.className = "progress-segs";
    paintSegs(segs, doneM, totalM);
    wrap.appendChild(segs);
    const lbl = document.createElement("span");
    lbl.className = "lbl";
    lbl.textContent = m;
    const pctEl = document.createElement("span");
    pctEl.className = "pct";
    pctEl.textContent = p + "%";
    wrap.appendChild(lbl);
    wrap.appendChild(pctEl);
    chartModules.appendChild(wrap);
  });

  // error heatmap
  const tags = Object.entries(state.user.errorTags || {}).sort((a, b) => b[1] - a[1]).slice(0, 6);
  if (tags.length === 0) {
    chartErrors.innerHTML = '<div class="empty">No error tags yet.</div>';
  } else {
    tags.forEach(([tag, count]) => {
      const wrap = document.createElement("div");
      wrap.className = "bar";
      const segs = document.createElement("div");
      segs.className = "progress-segs";
      paintSegs(segs, Math.min(10, count), 10);
      wrap.appendChild(segs);
      const lbl = document.createElement("span");
      lbl.className = "lbl";
      lbl.textContent = esc(tag);
      const pctEl = document.createElement("span");
      pctEl.className = "pct";
      pctEl.textContent = count;
      wrap.appendChild(lbl);
      wrap.appendChild(pctEl);
      chartErrors.appendChild(wrap);
    });
  }

  // gate card (D17-D20 >= 60%) + B1 checkpoint D42
  const gateDays = ["D17", "D18", "D19", "D20"];
  const gateDone = gateDays.every((d) => !!state.user.done[d]);
  const cpDone = !!state.user.done["D42"];
  gate.innerHTML = `
    <h3 class="gate-title">A2 &rarr; B1 Gate</h3>
    <div class="gate-row">
      <div class="gate-box">
        <div class="gate-label">D17\u2013D20 mini-exams</div>
        <div class="gate-val ${gateDone ? "ok" : "pending"}">${gateDone ? "PASSED" : "Pending"}</div>
      </div>
      <div class="gate-box">
        <div class="gate-label">D42 B1 Checkpoint</div>
        <div class="gate-val ${cpDone ? "ok" : "pending"}">${cpDone ? "PASSED" : "Pending"}</div>
      </div>
    </div>
    <p class="subtle gate-note">B1 Studio integration is paused until A2 milestones are complete. No external links are opened.</p>
  `;
}

/* ---------------- Day Runner ---------------- */
let currentRunner = null;
function showRunnerError(err) {
  const body = $("#runnerBody");
  if (!body) return;
  body.innerHTML = `<div class="card error-fallback">
    <div class="err-title">Tidak bisa membuka hari ini</div>
    <div class="err-meta err-break">${esc(err && err.message ? err.message : String(err))}</div>
    <button class="btn primary small err-action" id="btnRunnerBack">Back to Today</button>
  </div>`;
  const b = $("#btnRunnerBack");
  if (b) b.onclick = () => showView("today");
}
function openDay(dayId) {
  loadWeek(getWeekOf(dayId)).then(() => {
    const day = getDayPayload(dayId);
    if (!day) { toast("Day not found"); showView("today"); return; }
    state.user.lastDay = dayId;
    saveUser();
    currentRunner = { day, answers: {}, checked: false };
    showView("runner");
    try { renderRunner(); }
    catch (err) { console.error(err); showRunnerError(err); }
  }).catch((err) => {
    console.error(err);
    showView("runner");
    showRunnerError(err);
  });
}
function getWeekOf(dayId) {
  const d = state.daysIndex.find((x) => x.day_id === dayId);
  return d ? d.week_num : 1;
}
function renderRunner() {
  const d = currentRunner.day;
  $("#runnerTitle").textContent = d.title;
  $("#runnerMeta").textContent = `${d.day_id} \u00b7 ${d.level_badge} \u00b7 ${d.module} \u00b7 ${d.teil} \u00b7 ${d.minutes} min${d.is_weekend ? " \u00b7 weekend" : ""}`;
  const body = $("#runnerBody");
  body.innerHTML = "";
  const t = d.module.toLowerCase();
  if (t === "lesen" || t === "lesen_b1") renderLesen(body, d);
  else if (t === "horen" || t === "hören") renderHoren(body, d);
  else if (t === "schreiben") renderSchreiben(body, d);
  else if (t === "sprechen") renderSprechen(body, d);
  else body.innerHTML = `<p class="empty">Unknown module: ${esc(d.module)}</p>`;
  // theory toggle
  const theory = $("#runnerTheory");
  const tb = $("#runnerTheoryBody");
  tb.innerHTML = "";
  if (d.level_badge === "A2" || d.level_badge === "A2+") {
    theory.classList.remove("hidden");
    buildTheory(tb, d);
  } else {
    theory.classList.add("hidden");
  }
}

function buildTheory(el, d) {
  const sol = d.solution || {};
  const html = [];
  html.push(`<p class="theory-intro">Study the patterns behind today's task before you check answers.</p>`);
  html.push(`<h4 class="theory-h4 tight">Core Grammar</h4>`);
  (sol.grammar_breakdown || []).forEach((g) => {
    html.push(`<div class="theory-box"><div class="theory-pattern">${esc(g.pattern)}</div>
      <p class="theory-explanation">${esc(g.explanation || g.id || "")}</p>
      <p><span class="theory-correct">&#10004;</span> ${esc(g.correct)}</p>
      ${g.incorrect ? `<p><span class="theory-incorrect">&#10007;</span> ${esc(g.incorrect)}</p>` : ""}</div>`);
  });
  html.push(`<h4 class="theory-h4">Bridge Phrases</h4>`);
  (sol.bridge || []).forEach((b) => {
    html.push(`<div class="theory-box"><div class="theory-pattern">${esc(b.de)}</div>
      <span class="theory-bridge"> \u2192 ${esc(b.en)}</span>
      ${b.note ? `<p class="theory-note">${esc(b.note)}</p>` : ""}</div>`);
  });
  html.push(`<h4 class="theory-h4">Exam Traps</h4>`);
  (sol.exam_pitfalls || []).forEach((p) => {
    html.push(`<div class="theory-box"><p><b>Trap:</b> ${esc(p.pitfall)}</p><p><b>Avoid:</b> ${esc(p.tip)}</p></div>`);
  });
  el.innerHTML = html.join("");
}

/* ---------- Lesen ---------- */
function renderLesen(body, d) {
  const it = d.items[0] || {};
  let html = [`<div class="exam-text">${esc(it.text || "")}</div>`];
  html.push(`<div class="font-ctrl"><button class="btn outline" id="btnFontSmall">A\u200b\u2011</button><button class="btn outline" id="btnFontBig">A+</button></div>`);
  html.push(`<div class="options" id="lesenOptions"></div>`);
  html.push(`<div class="check-wrap"><button class="btn primary" id="btnCheckLesen">Check Answers</button></div>`);
  html.push(`<div id="lesenFeedback"></div>`);
  body.innerHTML = html;
  (it.questions || []).forEach((q, i) => {
    const o = document.createElement("div");
    o.className = "option";
    o.innerHTML = `<span class="label">${esc(q.q)}</span>`;
    q.options.forEach((opt, j) => {
      const lab = document.createElement("label");
      lab.className = "opt-label";
      lab.innerHTML = `<input type="radio" name="q${i}" value="${j}"><span>${esc(opt)}</span>`;
      o.appendChild(lab);
    });
    $("#lesenOptions").appendChild(o);
  });
  // font controls (persistent across days)
  let size = state.user.fontSize || 1.05;
  const applyFont = (s) => {
    size = s; state.user.fontSize = size; saveUser();
    const fs = s <= 0.95 ? "font-sm" : s <= 1.15 ? "font-md" : "font-lg";
    $$(".exam-text").forEach((el) => { el.classList.remove("font-sm", "font-md", "font-lg"); el.classList.add(fs); });
  };
  applyFont(size);
  $("#btnFontSmall").onclick = () => applyFont(Math.max(0.85, size - 0.1));
  $("#btnFontBig").onclick = () => applyFont(Math.min(1.5, size + 0.1));
  $("#btnCheckLesen").onclick = () => checkLesen(it);
}

/* ---------- Hörer ---------- */
function renderHoren(body, d) {
  const it = d.items[0] || {};
  const sol = d.solution || {};
  const transcript = sol.transcript || [];
  let html = `<div class="audio-player"><h4>H\u00f6ren \u2014 Dialogue (speaker A/B)</h4>
    <div class="audio-ctrls">
      <button class="btn primary" id="btnPlay">\u25b6 Play</button>
      <button class="btn outline" id="btnPause">\u2758\u2758 Pause</button>
      <button class="btn outline" id="btnStop">\u25a0 Stop</button>
      <button class="btn outline" id="btnPrev">\u23ee Prev</button>
      <button class="btn outline" id="btnNext">\u23ed Next</button>
    </div>
    <div class="speed-pill"><span>Speed:</span> <span id="rateVal">1.0x</span></div>
    <p class="no-voice hidden" id="noVoiceHint">No German voice detected &mdash; open on Android Chrome/Edge or use Read Transcript after attempting.</p>
  </div>
  <div class="options" id="horenOptions"></div>
  <div class="check-wrap"><button class="btn primary" id="btnCheckHoren">Check Answers</button></div>
  <div class="transcript-wrap"><button class="btn outline" id="btnShowTrans">Show Transcript (after answering)</button>
    <div class="transcript" id="horenTranscript"></div></div>
  <div id="horenFeedback"></div>`;
  body.innerHTML = html;
  // audio
  let utterance = null;
  let playing = false;
  let lineIdx = 0;
  const rateVal = $("#rateVal");
  let rate = 1.0;
  const setRate = (r) => { rate = r; rateVal.textContent = r + "x"; if (utterance) utterance.rate = r; };
  $("#rateMinus").onclick = () => setRate(0.75);
  $("#rateOne").onclick = () => setRate(1.0);
  $("#ratePlus").onclick = () => setRate(0.85);
  const speak = (text) => {
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
      utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = "de-DE";
      utterance.rate = rate;
      const v = state.voices.find((x) => x.lang === "de-DE") || state.voices[0];
      if (v) utterance.voice = v;
      window.speechSynthesis.speak(utterance);
    }
  };
  const stop = () => { if ("speechSynthesis" in window) window.speechSynthesis.cancel(); playing = false; $("#btnPlay").textContent = "\u25b6 Play"; };
  $("#btnPlay").onclick = () => {
    if (!transcript.length) { toast("No transcript available"); return; }
    if (!playing) { speak(transcript[lineIdx].text); playing = true; $("#btnPlay").textContent = "\u2758\u2758 Pause"; }
    else { stop(); }
  };
  $("#btnPause").onclick = stop;
  $("#btnStop").onclick = () => { stop(); lineIdx = 0; };
  $("#btnPrev").onclick = () => { lineIdx = Math.max(0, lineIdx - 1); speak(transcript[lineIdx].text); };
  $("#btnNext").onclick = () => { lineIdx = Math.min(transcript.length - 1, lineIdx + 1); speak(transcript[lineIdx].text); };
  if ("speechSynthesis" in window) {
    window.speechSynthesis.onvoiceschanged = () => {
      state.voices = window.speechSynthesis.getVoices();
      fillVoices();
    };
    window.speechSynthesis.getVoices();
  }
  (it.questions || []).forEach((q, i) => {
    const o = document.createElement("div");
    o.className = "option";
    o.innerHTML = `<span class="label">${esc(q.q)}</span>`;
    q.options.forEach((opt, j) => {
      const lab = document.createElement("label");
      lab.className = "opt-label";
      lab.innerHTML = `<input type="radio" name="q${i}" value="${j}"><span>${esc(opt)}</span>`;
      o.appendChild(lab);
    });
    $("#horenOptions").appendChild(o);
  });
  $("#btnShowTrans").onclick = () => {
    const tr = $("#horenTranscript");
    if (!tr.classList.contains("show")) {
      tr.innerHTML = transcript.map((t) => `<div class="line"><span class="spk">${esc(t.speaker)}:</span> ${esc(t.text)}</div>`).join("");
      tr.classList.add("show");
    } else {
      tr.classList.remove("show");
    }
  };
  $("#btnCheckHoren").onclick = () => checkHoren(it);
}
function fillVoices() {
  const sel = $("#voiceSelect");
  if (!sel) return;
  sel.innerHTML = "";
  (state.voices || []).forEach((v) => {
    const o = document.createElement("option");
    o.value = v.voiceURI || v.name;
    o.textContent = `${v.name} (${v.lang})`;
    sel.appendChild(o);
  });
  const de = state.voices.find((x) => x.lang === "de-DE");
  if (de) sel.value = de.voiceURI || de.name;
  $("#btnTestVoice").onclick = () => {
    try {
      if (!("speechSynthesis" in window)) { toast("Speech synthesis not available"); return; }
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance("Guten Tag. Dies ist ein Test auf Deutsch.");
      u.lang = "de-DE"; u.rate = state.user.voiceRate || 1.0;
      const v = state.voices.find((x) => x.lang === "de-DE") || state.voices[0];
      if (v) u.voice = v;
      window.speechSynthesis.speak(u);
    } catch (err) { toast("Audio unavailable: " + err.message); }
  };
  const hint = $("#noVoiceHint");
  if (hint) {
    const hasDe = state.voices && state.voices.some((x) => x.lang === "de-DE");
    hint.classList.toggle("hidden", hasDe);
  }
}

/* ---------- Schreiben ---------- */
function renderSchreiben(body, d) {
  const it = d.items[0] || {};
  const sol = d.solution || {};
  const band = it.word_band || sol.word_band || "";
  const target = it.word_target || sol.word_target || 0;
  let html = `<div class="task-line"><b>Task:</b> ${esc(it.task)}</div>`;
  if (it.leitpunkte && it.leitpunkte.length) {
    html += `<div class="leit-block"><b>Leitpunkte:</b><ul class="list-plain">`;
    it.leitpunkte.forEach((lp) => html += `<li class="li-tight">${esc(lp)}</li>`);
    html += `</ul></div>`;
  }
  if (target) html += `<div class="word-counter" id="wcCounter">Target: about ${target} words (band ${band}) <span class="off" id="wcStatus">0 words</span></div>`;
  html += `<textarea id="writeArea" class="write-area" placeholder="Write your answer here&hellip;"></textarea>`;
  html += `<div class="keypad">`;
  ["\u00e4", "\u00f6", "\u00fc", "\u00df", "\u00c4", "\u00d6", "\u00dc", "\u201e", "\u201c"].forEach((ch) => {
    html += `<button class="btn" data-char="${esc(ch)}">${ch}</button>`;
  });
  html += `</div>`;
  html += `<div class="model-wrap"><button class="btn outline" id="btnShowModel">Show Model Answer</button>
    <div class="model-text" id="modelText">${esc((sol.answer_key && sol.answer_key[0] && sol.answer_key[0].answer) || "")}</div></div>`;
  if (sol.rubric && sol.rubric.length) {
    html += `<div class="rubric"><table><thead><tr><th>Criterion</th><th>Pts</th><th>Description</th></tr></thead><tbody>`;
    sol.rubric.forEach((r) => html += `<tr><td>${esc(r.criterion)}</td><td>${r.points}</td><td>${esc(r.desc)}</td></tr>`);
    html += `</tbody></table></div>`;
  }
  html += `<div class="mt-10"><button class="btn outline" id="btnCopyPrompt">Copy AI Correction Prompt</button></div>`;
  body.innerHTML = html;
  $$(".keypad .btn[data-char]").forEach((b) => {
    b.onclick = () => window.insertChar(b.getAttribute("data-char"));
  });
  const area = $("#writeArea");
  const counter = $("#wcCounter");
  const status = $("#wcStatus");
  const updateWc = () => {
    const text = area.value;
    const words = text.trim() ? text.trim().split(/\s+/).filter((w) => w.length > 0).length : 0;
    status.textContent = `${words} words`;
    if (target) {
      const lo = parseInt(String(band).match(/(\d+)/)?.[1] || "0", 10) || 0;
      const hi = parseInt(String(band).match(/,?\s*(\d+)\s*$/)?.[1] || String(lo + 15), 10) || (lo + 15);
      if (words < lo) { status.className = "status off"; }
      else if (words > hi) { status.className = "status warn"; }
      else { status.className = "status on"; }
    }
  };
  area.addEventListener("input", updateWc);
  updateWc();
  $("#btnShowModel").onclick = () => {
    const mt = $("#modelText");
    mt.classList.toggle("show");
    $("#btnShowModel").textContent = mt.classList.contains("show") ? "Hide Model Answer" : "Show Model Answer";
  };
  $("#btnCopyPrompt").onclick = () => {
    const prompt = `Please correct my German writing for Goethe A2/B1 level. Criteria: (1) address all bullet points, (2) meet the word target (~${target} words, band ${band}), (3) correct grammar (case, verb position, conjugation), (4) appropriate register (du/Sie).\n\nMy draft:\n${area.value}\n\nPlease explain corrections in clear English at IELTS Band 6.0 level.`;
    navigator.clipboard.writeText(prompt).then(() => toast("Prompt copied"));
  };
  window.insertChar = (ch) => {
    area.focus();
    const pos = area.selectionStart;
    area.value = area.value.slice(0, pos) + ch + area.value.slice(pos);
    area.selectionStart = area.selectionEnd = pos + 1;
    updateWc();
  };
}

/* ---------- Sprechen ---------- */
function renderSprechen(body, d) {
  const it = d.items[0] || {};
  let html = `<div class="speak-cards">`;
  html += `<div class="speak-card"><div class="part">Part 1 \u2014 Introduce &amp; ask</div>`;
  (it.teil1 || []).forEach((t) => html += `<p>\u25b6 ${esc(t)}</p>`);
  html += `</div>`;
  html += `<div class="speak-card"><div class="part">Part 2 \u2014 Speak about a topic</div>`;
  (it.teil2 || []).forEach((t) => html += `<p>\u25b6 ${esc(t)}</p>`);
  html += `</div></div>`;
  html += `<div class="timer-wrap"><div class="timer-display" id="timerDisplay">00:00</div>
    <div class="timer-ctrls">
      <button class="btn outline" id="btnT1">60s</button>
      <button class="btn outline" id="btnT2">120s</button>
      <button class="btn outline" id="btnT3">180s</button>
      <button class="btn outline" id="btnT4">240s</button>
    </div></div>`;
  html += `<div class="redemittel"><h4>Redemittel (useful phrases)</h4>`;
  (it.redemittel || []).forEach((r) => {
    html += `<span class="red-chip" data-de="${esc(r[0])}" data-en="${esc(r[1])}">${esc(r[0])}</span>`;
  });
  html += `</div>`;
  html += `<div class="mt-10"><div class="model-wrap"><button class="btn outline" id="btnShowSample">Show Sample Answer</button>
    <div class="model-text" id="modelText">${esc((sol_answer(d) || ""))}</div></div></div>`;
  body.innerHTML = html;
  // timer
  let seconds = 180, tId = null, running = false;
  const td = $("#timerDisplay");
  const renderT = () => { td.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")};`; };
  const startT = (s) => { stopT(); seconds = s; running = true; tId = setInterval(() => { seconds--; if (seconds <= 0) { stopT(); renderT(); toast("Time up!"); } else renderT(); }, 1000); };
  const stopT = () => { if (tId) clearInterval(tId); tId = null; running = false; };
  const resetT = () => { stopT(); seconds = 180; renderT(); };
  ["btnT1","btnT2","btnT3","btnT4"].forEach((id, i) => { $("#"+id).onclick = () => startT([60,120,180,240][i]); });
  renderT();
  // redemittel copy
  $$(".red-chip").forEach((chip) => {
    chip.onclick = () => {
      const de = chip.getAttribute("data-de");
      navigator.clipboard.writeText(de).then(() => { chip.classList.add("used"); setTimeout(() => chip.classList.remove("used"), 1200); toast("Copied: " + de); });
    };
  });
  $("#btnShowSample").onclick = () => {
    const mt = $("#modelText");
    mt.classList.toggle("show");
    $("#btnShowSample").textContent = mt.classList.contains("show") ? "Hide Sample" : "Show Sample";
  };
}
function sol_answer(d) {
  const ak = (d.solution && d.solution.answer_key) || [];
  return ak[0] ? ak[0].answer : "";
}

/* ---------- check answers (generic) ---------- */
function checkLesen(it) {
  const qs = it.questions || [];
  let correct = 0;
  qs.forEach((q, i) => {
    const sel = document.querySelector(`input[name="q${i}"]:checked`);
    const chosen = sel ? parseInt(sel.value, 10) : -1;
    const ok = chosen === q.answer;
    if (ok) correct++;
    const opts = qs[i].options;
    const labels = document.querySelectorAll(`input[name="q${i}"]`);
    labels.forEach((lab, j) => {
      const parent = lab.closest(".option");
      if (!parent) return;
      parent.classList.remove("correct", "wrong");
      if (j === q.answer) parent.classList.add("correct");
      else if (j === chosen && chosen !== q.answer) parent.classList.add("wrong");
    });
  });
  const fb = $("#lesenFeedback");
  fb.innerHTML = `<div class="why show"><p><b>Score: ${correct} / ${qs.length}</b></p><p class="mt-6">${qs.map((q, i) => `<b>${q.item ?? i + 1}:</b> ${esc(q.explanation)}`).join(" ")}</p></div>`;
  if (correct < qs.length) {
    const err = document.createElement("div");
    err.className = "errorlog-chip";
    err.textContent = "\u26a0 Log mistakes to retry queue";
    err.onclick = () => {
      qs.forEach((q, i) => {
        const sel = document.querySelector(`input[name="q${i}"]:checked`);
        const chosen = sel ? parseInt(sel.value, 10) : -1;
        if (chosen !== q.answer) {
          state.user.mistakes = state.user.mistakes.filter((m) => !(m.day === currentRunner.day.day_id && m.item === (q.item ?? i)));
          state.user.mistakes.push({ day: currentRunner.day.day_id, item: q.item ?? i, q: q.q, chosen: q.options[chosen] || "?", correct: q.options[q.answer] });
          state.user.errorTags["Synonym Trap"] = (state.user.errorTags["Synonym Trap"] || 0) + 1;
        }
      });
      saveUser();
      renderDrill();
      toast("Mistakes logged");
    };
    fb.appendChild(err);
  }
  currentRunner.checked = true;
  saveUser();
  renderProgress();
  renderToday();
}

function checkHoren(it) {
  const qs = it.questions || [];
  let correct = 0;
  qs.forEach((q, i) => {
    const sel = document.querySelector(`input[name="q${i}"]:checked`);
    const chosen = sel ? parseInt(sel.value, 10) : -1;
    const ok = chosen === q.answer;
    if (ok) correct++;
    const labels = document.querySelectorAll(`input[name="q${i}"]`);
    labels.forEach((lab, j) => {
      const parent = lab.closest(".option");
      if (!parent) return;
      parent.classList.remove("correct", "wrong");
      if (j === q.answer) parent.classList.add("correct");
      else if (j === chosen && chosen !== q.answer) parent.classList.add("wrong");
    });
  });
  const fb = $("#horenFeedback");
  fb.innerHTML = `<div class="why show"><p><b>Score: ${correct} / ${qs.length}</b></p></div>`;
  if (correct < qs.length) {
    const err = document.createElement("div");
    err.className = "errorlog-chip";
    err.textContent = "\u26a0 Log mistakes to retry queue";
    err.onclick = () => {
      qs.forEach((q, i) => {
        const sel = document.querySelector(`input[name="q${i}"]:checked`);
        const chosen = sel ? parseInt(sel.value, 10) : -1;
        if (chosen !== q.answer) {
          state.user.mistakes = state.user.mistakes.filter((m) => !(m.day === currentRunner.day.day_id && m.item === (q.item ?? i)));
          state.user.mistakes.push({ day: currentRunner.day.day_id, item: q.item ?? i, q: q.q, chosen: q.options[chosen] || "?", correct: q.options[q.answer] });
          state.user.errorTags["H\u00f6ren detail"] = (state.user.errorTags["H\u00f6ren detail"] || 0) + 1;
        }
      });
      saveUser();
      renderDrill();
      toast("Mistakes logged");
    };
    fb.appendChild(err);
  }
  currentRunner.checked = true;
  saveUser();
  renderProgress();
  renderToday();
}

/* ---------------- day done / lazy ---------------- */
function markDone(mode) {
  if (!currentRunner) return;
  const day = currentRunner.day;
  const area = $("#writeArea");
  if (area && area.value.trim()) {
    if (!state.user.journal) state.user.journal = [];
    const text = area.value.trim();
    if (!state.user.journal.some((e) => e.day === day.day_id && e.text === text)) {
      state.user.journal.push({ day: day.day_id, text });
    }
  }
  state.user.done[day.day_id] = { mode, ts: new Date().toISOString() };
  saveUser();
  renderToday();
  renderRoadmap();
  renderProgress();
  renderDrill();
  showView("today");
  toast(`Day ${day.day_id} marked ${mode}`);
}
$("#btnMarkDone").onclick = () => markDone("standard");
$("#btnMarkLazy").onclick = () => markDone("lazy");
$("#btnBack").onclick = () => { showView("today"); };

/* ---------------- persistence (safe localStorage wrapper) ---------------- */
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
const lsAvailable = ls.set("__ls_probe__", 1);
ls.set("__ls_probe__", undefined);
delete MEMORY["__ls_probe__"];
let lsBannerShown = false;
function showLsBanner() {
  if (lsBannerShown || lsAvailable) return;
  lsBannerShown = true;
  const b = document.createElement("div");
  b.className = "card banner warn";
  b.innerHTML = "<b>Private browsing / storage limited:</b> progress is kept in memory only and clears when the tab closes. Export JSON to back up.";
  const hub = $("#view-hub");
  if (hub) hub.insertBefore(b, hub.firstChild);
}
function checkBackupReminder() {
  const done = Object.keys(state.user.done || {}).length;
  const items = done + (state.user.mistakes || []).length + (state.user.journal || []).length;
  if (items < 5) return;
  const last = state.user.lastBackupTs;
  let stale = true;
  if (last) {
    const d = new Date(last).getTime();
    stale = Date.now() - d > 7 * 86400000;
  }
  if (!stale) return;
  const hub = $("#view-hub");
  if (!hub || $("#backupReminder")) return;
  const b = document.createElement("div");
  b.id = "backupReminder";
  b.className = "card banner accent";
  b.innerHTML = "<b class=\"flex-1\">Consider backing up your progress</b><button class=\"btn small\" id=" + '"' + "btnDoBackup" + '"' + ">Export JSON</button>";
  hub.insertBefore(b, hub.firstChild);
  $("#btnDoBackup").onclick = $("#btnExportJson").onclick;
}
function saveUser() {
  ls.set("goethe_study_user", state.user);
}
try {
  const raw = ls.get("goethe_study_user");
  if (raw) state.user = { ...state.user, ...JSON.parse(JSON.stringify(raw)) };
} catch (e) {}
showLsBanner();

/* ---------------- theme ---------------- */
const themeSwitch = $("#themeSwitch");
const btnTheme = $("#btnTheme");
const SUN_SVG = '<svg viewBox="0 0 24 24" width="18" height="18"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>';
const MOON_SVG = '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
const syncThemeUI = () => {
  const t = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
  document.documentElement.setAttribute("data-theme", t);
  state.user.theme = t;
  if (themeSwitch) {
    themeSwitch.setAttribute("aria-checked", t === "dark" ? "true" : "false");
    themeSwitch.classList.toggle("on", t === "dark");
  }
  if (btnTheme) {
    btnTheme.innerHTML = t === "dark" ? MOON_SVG : SUN_SVG;
    btnTheme.setAttribute("title", t === "dark" ? "Switch to light mode" : "Switch to dark mode");
  }
  saveUser();
};
const setTheme = (t) => {
  document.documentElement.setAttribute("data-theme", t === "dark" ? "dark" : "light");
  syncThemeUI();
};
const toggleTheme = () => setTheme(document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark");
if (themeSwitch) themeSwitch.onclick = toggleTheme;
if (btnTheme) btnTheme.onclick = toggleTheme;
if (themeSwitch) themeSwitch.onkeydown = (e) => { if (e.key === " " || e.key === "Enter") { e.preventDefault(); toggleTheme(); } };
const initialTheme = state.user.theme === "dark" ? "dark" : "light";
document.documentElement.setAttribute("data-theme", initialTheme);
syncThemeUI();

// Hub TTS speed: strictly ascending, active state reflected in UI
const rateMap = [["rateMinus", 0.75], ["ratePlus", 0.85], ["rateOne", 1.0]];
const syncHubRate = () => {
  const r = state.user.voiceRate || 1.0;
  rateMap.forEach(([id, v]) => { const b = $("#" + id); if (b) b.classList.toggle("active", Math.abs(v - r) < 0.001); });
  const lab = $("#rateValHub");
  if (lab) lab.textContent = r + "x";
};
rateMap.forEach(([id, v]) => {
  const b = $("#" + id);
  if (b) b.onclick = () => { state.user.voiceRate = v; saveUser(); syncHubRate(); };
});
syncHubRate();

/* ---------------- install PWA ---------------- */
const btnInstall = $("#btnInstall");
const btnInstallApp = $("#btnInstallApp");
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  state.installPrompt = e;
  btnInstall.classList.remove("hidden");
  btnInstallApp.classList.remove("hidden");
});
const doInstall = async () => {
  if (!state.installPrompt) return;
  state.installPrompt.prompt();
  const { outcome } = await state.installPrompt.userChoice;
  state.installPrompt = null;
  btnInstall.classList.add("hidden");
  btnInstallApp.classList.add("hidden");
  toast(outcome === "accepted" ? "Installed!" : "Install declined");
};
btnInstall.onclick = doInstall;
btnInstallApp.onclick = doInstall;
function updateInstallBtn() {
  if (window.matchMedia("(display-mode: standalone)").matches) {
    btnInstall.classList.add("hidden");
    btnInstallApp.classList.add("hidden");
  }
}

/* ---------------- Hub: zertiva, backup, reset ---------------- */
$("#btnOpenZertiva").onclick = () => {
  const u = $("#zertivaUrl").value.trim() || CONFIG.zertivaDefault;
  state.user.zertivaUrl = u;
  saveUser();
  window.open(u, "_blank");
};
$("#btnDownloadPack").onclick = () => {
  fetchJson("/data/zertiva_b1_pack.json").then((pack) => {
    const blob = new Blob([JSON.stringify(pack, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = "zertiva_b1_pack.json"; a.click();
    URL.revokeObjectURL(url);
    toast("Pack downloaded");
  });
};
$("#btnExportJson").onclick = () => {
  const blob = new Blob([JSON.stringify(state.user, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = "goethe_study_backup.json"; a.click();
  URL.revokeObjectURL(url);
  toast("JSON exported");
  state.user.lastBackupTs = new Date().toISOString();
  saveUser();
};
$("#btnShareJson").onclick = async () => {
  const json = JSON.stringify(state.user, null, 2);
  const blob = new Blob([json], { type: "application/json" });
  const file = new File([blob], "goethe_study_backup.json", { type: "application/json" });
  if (navigator.share && navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: "Goethe Study Backup", text: "My Goethe A2→B1 study progress backup" });
      toast("Backup shared");
      state.user.lastBackupTs = new Date().toISOString(); saveUser();
      return;
    } catch (e) {}
  }
  // fallback: download
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = "goethe_study_backup.json"; a.click();
  URL.revokeObjectURL(url);
  toast("Backup downloaded (share not supported)");
  state.user.lastBackupTs = new Date().toISOString(); saveUser();
};
$("#btnExportCsv").onclick = () => {
  const rows = ["day_id,mode,ts"];
  for (const [day, v] of Object.entries(state.user.done || {})) {
    rows.push(`${day},${v.mode},${v.ts}`);
  }
  const blob = new Blob(["\ufeff" + rows.join("\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = "goethe_study_progress.csv"; a.click();
  URL.revokeObjectURL(url);
  toast("CSV exported");
};
$("#btnImportJson").onclick = () => $("#fileImport").click();
$("#fileImport").onchange = (e) => {
  const f = e.target.files[0];
  if (!f) return;
  const reader = new FileReader();
  reader.onload = (ev) => {
    try {
      const imp = JSON.parse(ev.target.result);
      mergeImport(imp);
      toast("Imported");
      renderToday(); renderRoadmap(); renderProgress(); renderDrill();
    } catch (err) { toast("Invalid JSON"); }
  };
  reader.readAsText(f);
};
function mergeImport(imp) {
  if (imp.done) Object.assign(state.user.done, imp.done);
  if (imp.mistakes) state.user.mistakes = [...(state.user.mistakes || []), ...imp.mistakes];
  if (imp.journal) state.user.journal = [...(state.user.journal || []), ...imp.journal];
  if (imp.errorTags) Object.assign(state.user.errorTags, imp.errorTags);
  if (imp.theme) setTheme(imp.theme);
  if (imp.zertivaUrl) state.user.zertivaUrl = imp.zertivaUrl;
  saveUser();
}
$("#btnRefreshSw").onclick = async () => {
  if (state.swReg) {
    await state.swReg.update();
    toast("Service worker updated");
  }
};
$("#btnReset").onclick = () => {
  const box = $("#resetConfirm");
  box.classList.toggle("hidden");
};
$("#btnConfirmReset").onclick = () => {
  if ($("#resetInput").value.trim() === "RESET") {
    state.user = { done: {}, mistakes: [], journal: [], errorTags: {}, practiced: [], theme: "light", voiceRate: 1.0, zertivaUrl: CONFIG.zertivaDefault };
    saveUser();
    $("#resetConfirm").classList.add("hidden");
    renderToday(); renderRoadmap(); renderProgress(); renderDrill();
    toast("Reset");
  } else {
    toast("Type RESET exactly");
  }
};

/* ---------------- service worker register + non-destructive update banner ---------------- */
let swUpdateReady = false;
function showSwUpdateBanner() {
  if (swUpdateReady) return;
  swUpdateReady = true;
  const b = document.createElement("div");
  b.className = "card banner accent";
  b.innerHTML = "<b class=\"flex-1\">Update available</b><button class=\"btn small\" id=\"btnSwRefresh\">Tap to refresh</button>";
  const hub = $("#view-hub");
  const target = hub || document.body;
  target.insertBefore(b, target.firstChild);
  $("#btnSwRefresh").onclick = () => {
    if (state.swReg && state.swReg.waiting) {
      state.swReg.waiting.postMessage({ type: "SKIP_WAITING" });
    }
    window.location.reload();
  };
}
function registerSw() {
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
    navigator.serviceWorker.register("/sw.js").then((reg) => {
      state.swReg = reg;
      console.log("SW registered", reg.scope);
      reg.addEventListener("updatefound", () => {
        const inst = reg.installing;
        if (!inst) return;
        inst.addEventListener("statechange", () => {
          if (inst.state === "waiting" && reg.waiting) {
            showSwUpdateBanner();
          }
        });
      });
      // If a waiting worker already exists (reload scenario), offer refresh.
      if (reg.waiting) showSwUpdateBanner();
    }).catch((err) => console.log("SW error", err));
  }
}

/* ---------------- voice init ---------------- */
if ("speechSynthesis" in window) {
  window.speechSynthesis.onvoiceschanged = () => {
    state.voices = window.speechSynthesis.getVoices();
    fillVoices();
  };
}

/* ---------------- boot ---------------- */
const isInputEl = (e) => e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA" || e.target.isContentEditable);
function navigateDay(delta) {
  if (!state.daysIndex || state.daysIndex.length === 0) return;
  const cur = currentRunner ? currentRunner.day.day_id : null;
  let idx = state.daysIndex.findIndex((d) => d.day_id === cur);
  if (idx < 0) idx = 0;
  idx = Math.max(0, Math.min(state.daysIndex.length - 1, idx + delta));
  openDay(state.daysIndex[idx].day_id);
  vibrate();
}
document.addEventListener("keydown", (e) => {
  if (isInputEl(e)) return;
  if (e.key === "Escape") {
    const m = $(".modal.show");
    if (m) m.classList.remove("show");
  } else if (e.key === "?") {
    toast("Shortcuts: [ ] prev/next day · Esc close modal · ? help");
  } else if (e.key === "[") { navigateDay(-1); }
  else if (e.key === "]") { navigateDay(1); }
});
document.addEventListener("DOMContentLoaded", () => {
  loadData();
  registerSw();
  checkBackupReminder();
  // bottom nav (mobile) + sidebar (desktop) click handlers
  $$(".nav-item").forEach((item) => {
    item.onclick = () => {
      const view = item.getAttribute("data-view");
      if (view) showView(view);
    };
  });
});


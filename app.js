/* ==========================================================================
   Goethe A2->B1 Study Web App — app.js
   Pure ES6 modules (single file, CSP-safe: no inline JS, no eval).
   ========================================================================== */
"use strict";

/* ---------------- config ---------------- */
const CONFIG = {
  zertivaDefault: "",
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
    drafts: {},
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
async function copyText(text, host = $("#runnerBody")) {
  try {
    if (!navigator.clipboard) throw new Error("Clipboard unavailable");
    await navigator.clipboard.writeText(text);
    toast("Copied.");
  } catch (err) {
    let field = host.querySelector(".copy-fallback");
    if (!field) {
      const label = document.createElement("label");
      label.className = "field-label";
      label.textContent = "Select and copy this text";
      field = document.createElement("textarea");
      field.className = "write-area copy-fallback";
      field.readOnly = true;
      label.appendChild(field);
      host.appendChild(label);
    }
    field.value = text;
    field.focus();
    field.select();
    toast("Copy is unavailable. Select the text to copy it.");
  }
}
let runnerReturnView = "today";
let lastReviewKey = null;
let lastOpenedDay = null;
let openRequest = 0;
let stopRunnerActivity = () => {};
let routeReady = false;
const studioViews = ["today", "roadmap", "drill", "progress", "hub", "listening"];
function readStudioRoute() {
  const params = new URLSearchParams(location.search);
  const view = params.get("view") || "today";
  const day = params.get("day");
  return view === "runner" && /^D\d{2}$/.test(day || "") ? { view, day }
    : { view: studioViews.includes(view) ? view : "today", day: null };
}
function writeStudioRoute(view, day, options = {}) {
  if (!routeReady) return;
  const url = new URL(location.href);
  url.searchParams.delete("view"); url.searchParams.delete("day"); url.hash = "";
  if (view !== "today") url.searchParams.set("view", view);
  if (view === "runner" && day) url.searchParams.set("day", day);
  const route = { view, day: day || null, previousView: options.previousView || null,
    returnView: view === "runner" ? runnerReturnView : null };
  const data = { ...(history.state || {}), goetheStudio: route };
  if (url.href === location.href && !options.replace) return;
  try { history[options.replace ? "replaceState" : "pushState"](data, "", url); }
  catch (err) { /* The view remains usable if history is unavailable. */ }
}
function restoreStudioRoute() {
  const route = readStudioRoute();
  if (route.view === "runner") {
    if (!state.daysIndex.some(day => day.day_id === route.day)) {
      showView("roadmap", { replace: true });
      return;
    }
    const origin = history.state?.goetheStudio?.returnView;
    openDay(route.day, undefined, { route: false, returnView: studioViews.includes(origin) ? origin : "roadmap" });
  } else showView(route.view, { route: false });
}
const showView = (id, options = {}) => {
  const previous = $(".view.active")?.id;
  if (previous === "view-runner" && id !== "runner") {
    stopRunnerActivity();
    stopRunnerActivity = () => {};
  }
  if (previous !== `view-${id}`) openRequest++;
  $$(".view").forEach((v) => {
    const target = v.id === `view-${id}`;
    v.classList.toggle("hidden", !target);
    v.classList.toggle("active", target);
  });
  $$(".nav-item").forEach((n) => {
    const active = n.dataset.view === id;
    n.classList.toggle("active", active);
    if (active) n.setAttribute("aria-current", "page");
    else n.removeAttribute("aria-current");
  });
  window.scrollTo(0, 0);
  if (id === "today" && state.daysIndex.length) renderToday();
  if (id === "roadmap" && state.daysIndex.length) renderRoadmap();
  if (id === "drill" && state.daysIndex.length) renderDrill();
  if (id === "progress" && state.daysIndex.length) renderProgress();
  if (id === "listening") renderListeningPractice();
  if (options.route !== false && id !== "runner" && previous !== `view-${id}`) {
    writeStudioRoute(id, null, { replace: options.replace, previousView: previous?.replace("view-", "") });
  }
  if (previous !== `view-${id}`) {
    const heading = $(`#view-${id} h2`);
    if (heading) {
      heading.setAttribute("tabindex", "-1");
      heading.focus({ preventScroll: true });
    }
    if (previous === "view-runner" && ["roadmap", "listening"].includes(id) && lastOpenedDay) {
      const row = $(`#view-${id} [data-day-id="${lastOpenedDay}"]`);
      if (row) row.focus();
    }
    if (previous === "view-runner" && id === "drill" && lastReviewKey) {
      const card = $$("#mistakesList [data-review-key]").find(el => el.dataset.reviewKey === lastReviewKey);
      (card?.querySelector("button") || $("#reviewHeading"))?.focus();
      lastReviewKey = null;
    }
  }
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
    $("#btnListeningPractice").disabled = false;
    $("#btnDrillListening").disabled = false;
    $$("#energyBar button").forEach(button => { button.disabled = false; });
    if ($("#view-listening").classList.contains("active")) renderListeningPractice();
    renderToday();
    renderRoadmap();
    renderDrill();
    renderProgress();
    updateInstallBtn();
  } catch (err) {
    renderErrorFallback("/data/days_index.json", err);
  }
}

const weekRequests = new Map();
async function loadWeek(w) {
  if (state.weekCache[w]) return state.weekCache[w];
  if (weekRequests.has(w)) return weekRequests.get(w);
  const request = fetchJson(`/data/week_${String(w).padStart(2, "0")}.json`).then(data => {
    state.weekCache[w] = data;
    return data;
  }).finally(() => weekRequests.delete(w));
  weekRequests.set(w, request);
  return request;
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
    return await r.json();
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
    <button class="btn primary small err-action" id="btnClearCacheReload">Retry loading</button>
    <p class="err-meta">Your saved progress will stay on this device.</p>
  `;
  $("#btnClearCacheReload").onclick = () => location.reload();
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

let bridgeLibraryRequest = null;
function getBridgeLibrary() {
  if (!bridgeLibraryRequest) {
    bridgeLibraryRequest = fetchJson("/data/bridge_library.json").catch(err => {
      bridgeLibraryRequest = null;
      throw err;
    });
  }
  return bridgeLibraryRequest;
}
function renderToday() {
  renderReviewSummary();
  const recoveryDays = state.daysIndex.filter(day => state.user.draftRecovery?.[day.day_id]?.draft);
  $("#todayDraftRecovery").classList.toggle("hidden", !recoveryDays.length);
  const recoveryList = $("#todayDraftRecoveryDays");
  recoveryList.replaceChildren();
  recoveryDays.forEach(day => {
    const button = document.createElement("button");
    button.className = "btn outline small";
    button.textContent = day.day_id + " · " + day.title;
    button.onclick = () => openDay(day.day_id);
    recoveryList.appendChild(button);
  });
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
  const scheduledId = dayId;
  const scheduledIndex = state.daysIndex.findIndex((d) => d.day_id === scheduledId);
  const done = state.user.done || {};
  if (done[dayId]) {
    const ordered = [...state.daysIndex.slice(scheduledIndex + 1), ...state.daysIndex.slice(0, scheduledIndex + 1)];
    const next = ordered.find((d) => !done[d.day_id]);
    if (next) dayId = next.day_id;
  }
  const day = state.daysIndex.find((d) => d.day_id === dayId);
  const hint = $("#missionHint");
  if (hint) {
    hint.textContent = dayId !== scheduledId
      ? `Scheduled ${scheduledId} is complete. Continue with ${dayId}.`
      : day && done[dayId] ? "Plan complete. Review any day in Roadmap."
      : "Your suggested session. You can choose any day in Roadmap.";
  }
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
  $("#countdownEl").classList.remove("hidden");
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
    const curW = day?.week_num || Math.max(1, Math.ceil(((today - start)/86400000 + 1) / 7));
    const wd = state.daysIndex.filter((d) => d.week_num === curW);
    wd.forEach((d) => {
      const dot = document.createElement("button");
      dot.type = "button";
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
    getBridgeLibrary().then((data) => {
      const cards = (data.cards || []);
      if (cards.length) {
        const dateKey = [today.getFullYear(), today.getMonth() + 1, today.getDate()].join("-");
        const hash = Array.from(dateKey).reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) >>> 0, 0);
        const pick = cards[hash % cards.length];
        bod.classList.remove("hidden");
        bod.innerHTML = `<div class="eyebrow">Bridge of the Day</div><div class="de">${esc(pick.de)}</div><div class="en">&rarr; ${esc(pick.en)}</div>${pick.note ? `<div class="note">${esc(pick.note)}</div>` : ""}`;
      }
    }).catch(() => {});
  }
  // mission preview from day payload if available
  const preview = $("#missionPreview");
  if (preview && day) {
    preview.classList.add("hidden");
    // load week to get german text
    loadWeek(day.week_num || 1).then((bundle) => {
      if ($("#dayBadge").textContent !== day.day_id) return;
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
    }).catch(() => { if ($("#dayBadge").textContent === day.day_id) preview.classList.add("hidden"); });
  }
  // primary CTA (Start/Resume today) + secondary resume of an unfinished last day
  const openBtn = $("#btnOpenToday");
  const actions = $("#resumeActions");
  if (actions) actions.innerHTML = "";
  if (openBtn) {
    openBtn.disabled = false;
    if (day && state.user.done[day.day_id]) {
      openBtn.textContent = `\u2713 ${day.day_id} done`;
      openBtn.textContent = "Review Roadmap";
    } else if (day && state.user.lastDay === day.day_id) {
      openBtn.textContent = `\u25b6 Resume ${day.day_id}`;
    } else {
      openBtn.textContent = day ? `\u25b6 Start ${day.day_id}` : "\u25b6 Start";
    }
    openBtn.onclick = () => {
      if (day && done[day.day_id]) showView("roadmap");
      else if (day) openDay(day.day_id);
    };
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
  [["btnStandard", "standard"], ["btnLazy", "lazy"], ["btnWeekend", "weekend"]].forEach(([id, mode]) => {
    const b = $("#" + id);
    if (b) b.onclick = () => { if (day) openDay(day.day_id, mode); };
  });
  // highlight done
  $$("#view-today .day-row").forEach(() => {}); // rendered in roadmap
}

function computeStreak() {
  const dateKey = (date) => [date.getFullYear(), date.getMonth() + 1, date.getDate()].join("-");
  const days = new Set(Object.values(state.user.done || {}).map((entry) => {
    const date = new Date(entry.ts);
    return Number.isNaN(date.getTime()) ? "" : dateKey(date);
  }));
  const cursor = new Date();
  if (!days.has(dateKey(cursor))) cursor.setDate(cursor.getDate() - 1);
  let count = 0;
  while (days.has(dateKey(cursor))) {
    count++;
    cursor.setDate(cursor.getDate() - 1);
  }
  return count;
}

/* ---------------- Roadmap ---------------- */
const roadmapSelection = { week: null, level: "All", status: "All", query: "" };
function lessonStatus(day) {
  if (state.user.done[day.day_id]) return "Complete";
  if ((state.user.sessionModes || {})[day.day_id] || (state.user.drafts || {})[day.day_id]) return "In progress";
  return "To do";
}

let listeningFilter = "All";
function renderListeningPractice() {
  const lessons = state.daysIndex.filter(day => /^(hören|horen)$/i.test(day.module || ""));
  const suggested = lessons.find(day => lessonStatus(day) === "In progress")
    || lessons.find(day => lessonStatus(day) !== "Complete");
  const start = $("#btnStartListening");
  start.disabled = !suggested;
  start.textContent = suggested ? "Start suggested lesson" : "Plan complete";
  $("#listeningSuggestion").textContent = suggested
    ? suggested.day_id + " · " + suggested.title + " · " + suggested.minutes + " min"
    : lessons.length ? "All listening lessons are complete. Choose any lesson to review." : "No listening lessons available.";
  start.onclick = () => { if (suggested) openDay(suggested.day_id); };
  const filtered = lessons.filter(day => listeningFilter === "All"
    || (listeningFilter === "Complete" ? lessonStatus(day) === "Complete" : lessonStatus(day) !== "Complete"));
  $("#listeningCount").textContent = filtered.length + " of " + lessons.length + " listening lessons";
  const list = $("#listeningLessons");
  list.innerHTML = "";
  if (!filtered.length) {
    const empty = document.createElement("p");
    empty.className = "empty"; empty.textContent = "No lessons match this filter.";
    list.appendChild(empty);
  }
  filtered.forEach(day => {
    const button = document.createElement("button");
    button.type = "button"; button.className = "day-row";
    button.dataset.dayId = day.day_id;
    const status = lessonStatus(day);
    button.innerHTML = `<span class="num">${esc(day.day_id)}</span>
      <span class="info"><span class="title">${esc(day.title)}</span>
      <span class="meta">Week ${day.week_num} · ${esc(day.level_badge)} · ${day.minutes} min</span></span>
      <span class="${status === "Complete" ? "done" : "lazy"}">${status}</span>`;
    button.onclick = () => openDay(day.day_id);
    list.appendChild(button);
  });
  $$("[data-listen-filter]").forEach(button => {
    const active = button.dataset.listenFilter === listeningFilter;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
}
function renderRoadmap() {
  const pills = $("#weekPills");
  const levels = $("#roadmapFilters");
  const statuses = $("#roadmapStatusFilters");
  const list = $("#roadmapList");
  const search = $("#roadmapSearch");
  const days = state.daysIndex;
  $("#planDaysLabel").textContent = CONFIG.totalDays + "-Day Plan";
  const weeks = [...new Set(days.map((d) => d.week_num))].sort((a, b) => a - b);
  if (!weeks.includes(roadmapSelection.week)) {
    const now = new Date(); now.setHours(0, 0, 0, 0);
    const start = new Date(2026, 11, 21);
    const current = Math.ceil(((now - start) / 86400000 + 1) / 7);
    roadmapSelection.week = weeks.includes(current) ? current : weeks[0];
  }
  const levelNames = ["All", ...new Set(days.map((d) => d.level_badge).filter(Boolean))];
  if (days.some((d) => d.is_weekend)) levelNames.push("Weekends");
  const statusNames = ["All", "To do", "In progress", "Complete"];
  const normalize = (text) => String(text || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const syncControls = () => {
    pills.querySelectorAll("button").forEach((button) => {
      const active = Number(button.dataset.week) === roadmapSelection.week;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    });
    levels.querySelectorAll("button").forEach((button) => {
      const active = button.textContent === roadmapSelection.level;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    });
    statuses.querySelectorAll("button").forEach((button) => {
      const active = button.textContent === roadmapSelection.status;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    });
  };
  const renderRows = () => {
    const query = normalize(roadmapSelection.query.trim());
    const matching = days.filter((day) => {
      if (!query && day.week_num !== roadmapSelection.week) return false;
      if (roadmapSelection.level === "Weekends" && !day.is_weekend) return false;
      if (!["All", "Weekends"].includes(roadmapSelection.level) && day.level_badge !== roadmapSelection.level) return false;
      if (roadmapSelection.status !== "All" && lessonStatus(day) !== roadmapSelection.status) return false;
      return !query || normalize([day.day_id, day.title, day.module, day.teil, day.theme].join(" ")).includes(query);
    });
    list.innerHTML = "";
    $("#roadmapResultCount").textContent = matching.length + " lessons" +
      (query ? " across all weeks" : " in week " + roadmapSelection.week);
    if (!matching.length) {
      const empty = document.createElement("p");
      empty.className = "empty";
      empty.textContent = "No lessons match. Change the search or filters.";
      list.appendChild(empty);
    }
    matching.forEach((day) => {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "day-row";
      row.dataset.dayId = day.day_id;
      const status = lessonStatus(day);
      row.innerHTML = '<span class="num">' + esc(day.day_id) + '</span>' +
        '<span class="info"><span class="title">' + esc(day.title) + '</span>' +
        '<span class="meta">Week ' + day.week_num + ' · ' + esc(day.level_badge) +
        ' · ' + esc(day.module) + ' · ' + day.minutes + ' min</span></span>' +
        '<span class="' + (status === "Complete" ? "done" : "lazy") + '">' + status + '</span>' +
        '<span class="chev" aria-hidden="true">&#9654;</span>';
      row.onclick = () => openDay(day.day_id);
      list.appendChild(row);
    });
    syncControls();
  };
  pills.innerHTML = ""; levels.innerHTML = ""; statuses.innerHTML = "";
  weeks.forEach((week) => {
    const button = document.createElement("button");
    button.type = "button"; button.className = "week-pill";
    button.dataset.week = week; button.textContent = "W" + week;
    button.onclick = () => {
      roadmapSelection.week = week;
      roadmapSelection.query = ""; search.value = "";
      renderRows();
    };
    pills.appendChild(button);
  });
  levelNames.forEach((level) => {
    const button = document.createElement("button");
    button.type = "button"; button.className = "filter"; button.textContent = level;
    button.onclick = () => { roadmapSelection.level = level; renderRows(); };
    levels.appendChild(button);
  });
  statusNames.forEach((status) => {
    const button = document.createElement("button");
    button.type = "button"; button.className = "filter status-filter"; button.textContent = status;
    button.onclick = () => { roadmapSelection.status = status; renderRows(); };
    statuses.appendChild(button);
  });
  search.value = roadmapSelection.query;
  search.oninput = () => { roadmapSelection.query = search.value; renderRows(); };
  renderRows();
}

/* ---------------- Drill ---------------- */
let drillRenderId = 0;
let reviewFilter = "due";
let reviewTimer = null;
function reviewDue(mistake, now = Date.now()) {
  const due = Date.parse(mistake.review?.dueAt || "");
  return !Number.isFinite(due) || due <= now;
}
function renderReviewSummary() {
  if (reviewTimer !== null) clearTimeout(reviewTimer);
  reviewTimer = null;
  const mistakes = state.user.mistakes || [];
  const now = Date.now();
  const due = mistakes.filter(m => reviewDue(m, now)).length;
  const card = $("#todayReviewCard");
  if (!card) return;
  card.classList.toggle("hidden", !mistakes.length);
  $("#todayReviewSummary").textContent = `${due} due now · ${mistakes.length - due} scheduled`;
  $("#btnTodayReview").textContent = due ? "Review due mistakes" : "View scheduled reviews";
  const next = Math.min(...mistakes.map(m => Date.parse(m.review?.dueAt || "")).filter(t => t > now));
  if (Number.isFinite(next)) {
    reviewTimer = setTimeout(() => {
      renderReviewSummary();
      if ($("#view-drill").classList.contains("active")) renderDrill();
    }, Math.min(next - now + 50, 2147483000));
  }
}
function openReview(filter = "due") {
  reviewFilter = filter;
  $("#drillSearch").value = "";
  showView("drill");
  $("#reviewHeading").focus();
}
function scheduleReview(mistake, remembered, now = Date.now()) {
  const intervals = [1, 3, 7, 14, 30];
  const previous = Number(mistake.review?.intervalDays) || 0;
  const intervalDays = remembered ? (intervals.find(days => days > previous) || 30) : 0;
  mistake.review = {
    intervalDays,
    reviewedAt: new Date(now).toISOString(),
    dueAt: new Date(now + (remembered ? intervalDays * 86400000 : 600000)).toISOString(),
  };
}
function dueAfterMistake() {
  const now = new Date().toISOString();
  return { intervalDays: 0, reviewedAt: now, dueAt: now };
}
async function renderDrill() {
  const renderId = ++drillRenderId;
  const search = $("#drillSearch");
  const normalize = (value) => String(value || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  const matches = (values) => {
    const query = normalize(search.value.trim());
    return !query || normalize(values.join(" ")).includes(query);
  };
  function renderMistakes() {
    const list = $("#mistakesList");
    list.innerHTML = "";
    const all = state.user.mistakes || [];
    const now = Date.now();
    const dueCount = all.filter(m => reviewDue(m, now)).length;
    const filtered = [...all].reverse().filter((m) => matches([m.day, m.q, m.chosen, m.correct])
      && (reviewFilter === "all" || (reviewFilter === "due" ? reviewDue(m, now) : !reviewDue(m, now))));
    $("#reviewCount").textContent = `${dueCount} due now · ${all.length - dueCount} scheduled`;
    $$("#reviewFilters [data-review-filter]").forEach(button => {
      const active = button.dataset.reviewFilter === reviewFilter;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
      button.onclick = () => { reviewFilter = button.dataset.reviewFilter; renderMistakes(); };
    });
    if (!filtered.length) {
      list.innerHTML = '<div class="empty">' + (!all.length ? "No mistakes yet."
        : reviewFilter === "due" && !search.value.trim() ? "No reviews due. Check Scheduled to see upcoming reviews."
        : "No matching mistakes.") + '</div>';
      return;
    }
    const append = (m) => {
      const el = document.createElement("div");
      el.className = "card card-small";
      el.dataset.reviewKey = JSON.stringify([m.day, m.item, m.q]);
      el.innerHTML = '<div class="mistake-day">' + esc(m.day) + '</div>' +
        '<div class="mistake-q">' + esc(m.q) + '</div>' +
        (reviewDue(m) ? "" : '<p class="subtle">Next review: ' + esc(new Date(m.review.dueAt).toLocaleString()) + '</p>') +
        '<details class="mt-8"><summary>Show answer</summary><div class="mistake-meta">Chose: ' + esc(m.chosen) + ' → Correct: ' + esc(m.correct) + '</div></details>';
      const actions = document.createElement("div");
      actions.className = "flex-row mt-8";
      const open = document.createElement("button");
      open.className = "btn outline small"; open.textContent = "Open question";
      open.onclick = () => {
        lastReviewKey = el.dataset.reviewKey;
        openDay(m.day, undefined, { focusItem: m.item });
      };
      actions.appendChild(open);
      [ ["Again soon", false], ["Remembered", true] ].forEach(([label, remembered]) => {
        const button = document.createElement("button");
        button.className = "btn outline small"; button.textContent = label;
        button.onclick = () => {
          scheduleReview(m, remembered);
          saveUser(); renderMistakes(); renderReviewSummary(); renderProgress();
          ($("#mistakesList details summary") || $("#reviewFilters .active"))?.focus();
          toast(remembered ? "Review scheduled." : "Review again in 10 minutes.");
        };
        actions.appendChild(button);
      });
      el.appendChild(actions); list.appendChild(el);
    };
    filtered.slice(0, 20).forEach(append);
    if (filtered.length > 20) {
      const more = document.createElement("button");
      more.className = "btn outline"; more.textContent = "Show remaining mistakes";
      more.onclick = () => { more.remove(); filtered.slice(20).forEach(append); };
      list.appendChild(more);
    }
  }
  renderMistakes();
  renderJournal();
  search.oninput = () => { renderMistakes(); renderJournal(); };
  // bridge search
  const bridgeList = $("#bridgeList");
  bridgeList.textContent = "Loading phrases…";
  let bridgeCards = [], loadFailed = false;
  try {
    const data = await getBridgeLibrary();
    bridgeCards = data.cards || [];
  } catch (err) {
    loadFailed = true;
  }
  if (renderId !== drillRenderId) return;
  let bridgeLimit = 24;
  const practiced = new Set(state.user.practiced || []);
  const savePracticed = (de) => {
    if (!state.user.practiced) state.user.practiced = [];
    if (!state.user.practiced.includes(de)) state.user.practiced.push(de);
    practiced.add(de);
    saveUser();
  };
  function renderJournal() {
    const jList = $("#journalList");
    jList.innerHTML = "";
    if (!state.user.journal || state.user.journal.length === 0) {
      jList.innerHTML = '<div class="empty">No journal entries yet. Write sentences in the day runner!</div>';
      return;
    }
    const entries = [...state.user.journal].reverse().filter((e) => matches([e.day, e.text]));
    if (!entries.length) { jList.innerHTML = '<div class="empty">No matching journal entries.</div>'; return; }
    entries.forEach((e) => {
      const el = document.createElement("div");
      el.className = "journal-entry";
      el.innerHTML = `<div class="day">${esc(e.day)}</div><div class="text">${esc(e.text)}</div>`;
      jList.appendChild(el);
    });
  }
  function renderBridges(filter) {
    bridgeList.innerHTML = "";
    if (loadFailed) {
      const message = document.createElement("p");
      message.textContent = "Could not load phrases. Your mistakes and journal are still available.";
      const retry = document.createElement("button");
      retry.className = "btn outline small";
      retry.textContent = "Retry phrases";
      retry.onclick = () => renderDrill();
      bridgeList.append(message, retry);
      $("#bridgeResultsCount").textContent = "";
      return;
    }
    const list = bridgeCards.filter((c) => matches([c.de, c.en, c.note || ""]));
    $("#bridgeResultsCount").textContent = `${Math.min(bridgeLimit, list.length)} of ${list.length} phrases`;
    if (list.length === 0) { bridgeList.innerHTML = '<div class="empty">No matches.</div>'; return; }
    list.slice(0, bridgeLimit).forEach((c, index) => {
      const el = document.createElement("div");
      el.className = "bridge-card";
      el.innerHTML = `<button class="bc-main bc-toggle" type="button" aria-expanded="false" aria-controls="bridgeDetail${index}">
          <span class="de">${esc(c.de)}</span>
          <span class="en">${esc(c.en)}</span>
          <span class="note">${esc(c.note)}</span>
          <span class="bc-hint">Practice phrase</span>
        </button>
        <div class="bc-detail hidden" id="bridgeDetail${index}">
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
      const toggleBtn = el.querySelector(".bc-toggle");
      const speakBtn = el.querySelector(".bc-detail button");
      const saveBtn = el.querySelectorAll(".bc-detail button")[1];
      const practice = el.querySelector(".bc-practice");
      const status = el.querySelector(".bc-practice-status");
      practice.value = (state.user.bridgeDrafts || {})[c.de] || "";
      practice.oninput = () => {
        if (!state.user.bridgeDrafts) state.user.bridgeDrafts = {};
        state.user.bridgeDrafts[c.de] = practice.value;
        status.textContent = saveUser() ? "Draft saved." : "Draft is available for this session only.";
      };
      const toggle = () => {
        const open = detail.classList.toggle("hidden");
        toggleBtn.setAttribute("aria-expanded", String(!open));
        el.classList.toggle("expanded", !open);
        if (!open) {
          if (practiced.has(c.de)) { status.textContent = "Previously practiced. You can write another sentence."; }
          else status.textContent = "Write a sentence, then save & mark practiced.";
        }
      };
      el.onclick = (e) => {
        if (e.target.closest(".bc-detail")) return;
        toggle();
      };
      speakBtn.onclick = (e) => {
        e.stopPropagation();
        try {
          if (!("speechSynthesis" in window)) { status.textContent = "Speech synthesis not available."; return; }
          window.speechSynthesis.cancel();
          const u = new SpeechSynthesisUtterance(c.de);
          u.lang = "de-DE"; u.rate = state.user.voiceRate || 1.0;
          const v = preferredVoice();
          if (v) u.voice = v;
          window.speechSynthesis.speak(u);
          status.textContent = "Playing audio...";
        } catch (err) { status.textContent = "Audio unavailable: " + err.message; }
      };
      saveBtn.onclick = (e) => {
        e.stopPropagation();
        const text = (practice.value || "").trim();
        if (!text) { status.textContent = "Write a sentence first."; return; }
        if (!state.user.journal) state.user.journal = [];
        if (!state.user.journal.some((e) => e.day === "Drill" && e.text === text)) {
          state.user.journal.push({ day: "Drill", text });
        }
        if (state.user.bridgeDrafts) delete state.user.bridgeDrafts[c.de];
        practice.value = "";
        savePracticed(c.de);
        status.textContent = "Saved & marked practiced.";
        renderJournal();
      };
      bridgeList.appendChild(el);
    });
    if (list.length > bridgeLimit) {
      const more = document.createElement("button");
      more.className = "btn outline";
      more.textContent = "Show more phrases";
      more.onclick = () => { bridgeLimit += 24; renderBridges(search.value); };
      bridgeList.appendChild(more);
    }
  }
  renderBridges(search.value);
  search.oninput = (e) => {
    bridgeLimit = 24; renderBridges(e.target.value); renderMistakes(); renderJournal();
  };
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
  const summary = $("#progressSummary");
  if (summary) {
    const minutes = state.daysIndex.reduce((sum, day) => {
      const entry = state.user.done[day.day_id];
      return sum + (entry ? entry.mode === "lazy" ? 5 : Number(day.minutes) || 0 : 0);
    }, 0);
    summary.textContent = `${doneCount} of ${total} days complete · ${minutes} planned study minutes · ${computeStreak()} day streak`;
  }
  const scores = Object.values(state.user.assessments || {}).map((a) => a.best).filter(Boolean);
  const scoredQuestions = scores.reduce((sum, a) => sum + a.total, 0);
  const correctQuestions = scores.reduce((sum, a) => sum + a.correct, 0);
  const assessment = $("#assessmentSummary");
  assessment.innerHTML = `<h3>Quiz results</h3>
    <p class="subtle">${scoredQuestions
      ? `${scores.length} fully answered quizzes · ${Math.round(correctQuestions / scoredQuestions * 100)}% across best scores`
      : "Complete all questions in a reading or listening quiz to record a score."}</p>
    <button class="btn outline small mt-8" id="btnReviewMistakes">Review mistakes</button>`;
  $("#btnReviewMistakes").onclick = () => openReview("due");
  renderQuizFocus();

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
  const cpScore = (state.user.assessments || {}).D42?.best;
  const cpPercent = cpScore ? Math.round(cpScore.correct / cpScore.total * 100) : null;
  const cpLabel = cpPercent === null ? "Not scored" : cpPercent >= 60 ? "Target met · " + cpPercent + "%" : "Review · " + cpPercent + "%";
  gate.innerHTML = `
    <h3 class="gate-title">A2 &rarr; B1 Gate</h3>
    <div class="gate-row">
      <div class="gate-box">
        <div class="gate-label">D17\u2013D20 mini-exams</div>
        <div class="gate-val ${gateDone ? "ok" : "pending"}">${gateDone ? "Complete" : "Pending"}</div>
      </div>
      <div class="gate-box">
        <div class="gate-label">D42 checkpoint quiz · target 60%</div>
        <div class="gate-val ${cpPercent !== null && cpPercent >= 60 ? "ok" : "pending"}">${cpLabel}</div>
      </div>
    </div>
    <p class="subtle gate-note">B1 Studio integration is paused until A2 milestones are complete. No external links are opened.</p>
  `;
}
function renderQuizFocus() {
  const host = $("#quizFocus");
  if (!host) return;
  host.replaceChildren();
  const heading = document.createElement("h3");
  heading.textContent = "Quiz practice focus";
  host.appendChild(heading);
  const scored = state.daysIndex.flatMap(day => {
    if (!["Lesen", "Hören"].includes(day.module)) return [];
    const entry = state.user.assessments?.[day.day_id];
    const score = entry?.last && entry.last.total > 0 && entry.last.answered === entry.last.total ? entry.last : entry?.best;
    if (!score || !Number.isFinite(score.total) || score.total <= 0 ||
        !Number.isFinite(score.correct) || score.correct < 0 || score.correct > score.total) return [];
    return [{ day, score, ratio: score.correct / score.total }];
  });
  const summary = document.createElement("p");
  summary.className = "subtle";
  summary.textContent = scored.length
    ? "Based on the latest complete quiz per lesson, using the best saved score when no latest complete score is available."
    : "Complete a reading or listening quiz to see suggested practice here.";
  host.appendChild(summary);
  if (!scored.length) return;
  ["Lesen", "Hören"].forEach(module => {
    const group = scored.filter(item => item.day.module === module);
    if (!group.length) return;
    const correct = group.reduce((n, item) => n + item.score.correct, 0);
    const total = group.reduce((n, item) => n + item.score.total, 0);
    const row = document.createElement("p");
    row.className = "subtle";
    row.textContent = module + " · " + correct + "/" + total + " answers · " + group.length + " quizzes";
    host.appendChild(row);
  });
  const weak = scored.filter(item => item.ratio < 1)
    .sort((a, b) => a.ratio - b.ratio || String(b.score.ts || "").localeCompare(String(a.score.ts || "")));
  if (!weak.length) {
    const note = document.createElement("p");
    note.className = "subtle"; note.textContent = "No missed answers in the saved complete scores.";
    host.appendChild(note);
    return;
  }
  const label = document.createElement("p");
  label.className = "subtle"; label.textContent = "Suggested lessons to revisit";
  host.appendChild(label);
  const actions = document.createElement("div");
  actions.className = "flex-row";
  weak.slice(0, 3).forEach(({ day, score }) => {
    const button = document.createElement("button");
    button.className = "btn outline small";
    button.textContent = day.day_id + " · " + day.module + " · " + score.correct + "/" + score.total;
    button.onclick = () => openDay(day.day_id);
    actions.appendChild(button);
  });
  host.appendChild(actions);
}

/* ---------------- Day Runner ---------------- */
let currentRunner = null;
let runnerDraftSnapshot = null;
let runnerDraftConflict = false;
const cloneDraft = draft => draft ? JSON.parse(JSON.stringify(draft)) : null;
function showDraftRecovery() {
  if (!currentRunner) return;
  const id = currentRunner.day.day_id;
  const recovery = state.user.draftRecovery?.[id];
  runnerDraftConflict = runnerDraftConflict || !!recovery;
  const panel = $("#draftRecoveryPanel");
  panel.classList.toggle("hidden", !runnerDraftConflict);
  if (!runnerDraftConflict) return;
  const preview = draft => {
    if (!draft) return "No saved draft";
    const parts = [draft.text || "", ...Object.entries(draft.fields || {}).map(([key, value]) => key + ": " + value),
      ...Object.entries(draft.choices || {}).map(([key, value]) => key + ": " + value),
      ...Object.entries(draft.checks || {}).filter(([, checked]) => checked).map(([key]) => key + ": checked")];
    return parts.filter(Boolean).join("\n") || "Empty draft";
  };
  $("#latestDraftPreview").textContent = preview(state.user.drafts?.[id]);
  $("#previousDraftPreview").textContent = preview(recovery?.draft);
  $("#btnRestoreDraft").disabled = !recovery?.draft;
  $$("#writeArea, #speakNotes, #runnerBody input[type=radio], #view-runner [data-draft-field], #view-runner [data-draft-check], #runnerBody .keypad button").forEach(field => {
    if (field.tagName === "TEXTAREA") field.readOnly = true;
    else field.disabled = true;
  });
  $("#btnMarkDone").disabled = true;
  $("#btnMarkLazy").disabled = true;
  $$("#btnCheckHoren, #btnCheckLesen").forEach(button => { button.disabled = true; });
}
function resolveDraftRecovery(restore) {
  if (!currentRunner) return;
  const id = currentRunner.day.day_id, mode = currentRunner.mode;
  const recovery = state.user.draftRecovery?.[id];
  if (restore && !recovery?.draft) return;
  if (restore) {
    if (!state.user.drafts) state.user.drafts = {};
    state.user.drafts[id] = { ...cloneDraft(recovery.draft), updatedAt: new Date().toISOString() };
  }
  if (state.user.draftRecovery) delete state.user.draftRecovery[id];
  saveUser();
  openDay(id, mode, { route: false });
}
$("#btnUseLatestDraft").onclick = () => resolveDraftRecovery(false);
$("#btnRestoreDraft").onclick = () => resolveDraftRecovery(true);
function showRunnerError(err, dayId, mode) {
  $("#runnerActions").classList.add("hidden");
  $("#runnerTheory").classList.add("hidden");
  $("#weekendPanel").classList.add("hidden");
  $("#runnerInstructions").textContent = "";
  $("#productionPanel").classList.add("hidden");
  $("#productionPanel").open = false;
  const body = $("#runnerBody");
  if (!body) return;
  body.innerHTML = `<div class="card error-fallback">
    <div class="err-title">Tidak bisa membuka hari ini</div>
    <div class="err-meta err-break">${esc(err && err.message ? err.message : String(err))}</div>
    <div class="flex-row"><button class="btn primary small err-action" id="btnRunnerRetry">Try again</button>
    <button class="btn outline small err-action" id="btnRunnerBack">Back to previous view</button></div>
  </div>`;
  const retry = $("#btnRunnerRetry");
  if (retry) retry.onclick = () => openDay(dayId, mode, { replace: true });
  const b = $("#btnRunnerBack");
  if (b) b.onclick = () => showView(runnerReturnView);
}
function openDay(dayId, requestedMode, navigation = {}) {
  if (navigation.focusItem === undefined) lastReviewKey = null;
  runnerDraftConflict = false;
  runnerDraftSnapshot = null;
  $("#draftRecoveryPanel").classList.add("hidden");
  $("#btnMarkDone").disabled = false;
  $("#btnMarkLazy").disabled = false;
  lastOpenedDay = /^D\d{2}$/.test(dayId || "") ? dayId : null;
  const active = $(".view.active")?.id?.replace("view-", "");
  if (navigation.returnView) runnerReturnView = navigation.returnView;
  else if (active && active !== "runner") runnerReturnView = active;
  stopRunnerActivity();
  stopRunnerActivity = () => {};
  currentRunner = null;
  showView("runner");
  if (navigation.route !== false) {
    writeStudioRoute("runner", dayId, { replace: navigation.replace, previousView: active });
  }
  const request = ++openRequest;
  $("#runnerBody").textContent = "Loading day…";
  $("#runnerActions").classList.add("hidden");
  $("#runnerTheory").classList.add("hidden");
  $("#weekendPanel").classList.add("hidden");
  $("#runnerInstructions").textContent = "";
  $("#productionPanel").classList.add("hidden");
  $("#productionPanel").open = false;
  $("#runnerSaveStatus").textContent = "";
  loadWeek(getWeekOf(dayId)).then(() => {
    if (request !== openRequest) return;
    const day = getDayPayload(dayId);
    if (!day) { showRunnerError("Day could not be loaded. Please try again.", dayId, requestedMode); return; }
    state.user.lastDay = dayId;
    saveUser();
    const savedMode = state.user.done[dayId]?.mode || (state.user.sessionModes || {})[dayId];
    const mode = state.user.done[dayId] && ["lazy", "standard", "weekend"].includes(savedMode) ? savedMode
      : ["lazy", "standard", "weekend"].includes(requestedMode) ? requestedMode
      : ["lazy", "standard", "weekend"].includes(savedMode) ? savedMode : "standard";
    currentRunner = { day, mode, answers: {}, checked: false };
    saveSessionMode(mode);
    try {
      renderRunner();
      bindRunnerDraft(dayId);
      renderCompletionControls();
      $("#runnerActions").classList.remove("hidden");
      if (navigation.focusItem !== undefined && navigation.focusItem !== null) {
        const question = $$("#runnerBody [data-question-item]").find(el => el.dataset.questionItem === String(navigation.focusItem));
        if (question) {
          question.scrollIntoView({ block: "center" });
          question.querySelector("input")?.focus({ preventScroll: true });
        }
      }
    }
    catch (err) { console.error(err); showRunnerError(err, dayId, requestedMode); }
  }).catch((err) => {
    if (request !== openRequest) return;
    console.error(err);
    showView("runner", { route: false });
    showRunnerError(err, dayId, requestedMode);
  });
}
function saveSessionMode(mode) {
  if (!currentRunner) return;
  currentRunner.mode = mode;
  const completed = !!state.user.done[currentRunner.day.day_id];
  if (!completed) {
    if (!state.user.sessionModes) state.user.sessionModes = {};
    state.user.sessionModes[currentRunner.day.day_id] = mode;
    saveUser();
  }
  $$("#view-runner [data-session-mode]").forEach((button) => {
    const selected = button.dataset.sessionMode === mode;
    button.classList.toggle("active", selected);
    button.setAttribute("aria-pressed", String(selected));
    button.disabled = completed;
  });
  const hints = {
    lazy: "Focus on one question or sentence. Mark this as a 5-minute session when finished.",
    standard: "Work through the task and review your answers at your own pace.",
    weekend: "Allow extra time for the weekend practice and active production.",
  };
  $("#sessionModeHint").textContent = hints[mode];
  $("#btnMarkDone").textContent = mode === "lazy" ? "Mark 5-Min Done"
    : mode === "weekend" ? "Mark Weekend Done" : "Mark Day Done";
}
$$("[data-session-mode]").forEach((button) => {
  button.onclick = () => saveSessionMode(button.dataset.sessionMode);
});

function bindRunnerDraft(dayId) {
  const body = $("#runnerBody");
  const runner = $("#view-runner");
  const status = $("#runnerSaveStatus");
  const draft = (state.user.drafts || {})[dayId] || {};
  runnerDraftSnapshot = cloneDraft((state.user.drafts || {})[dayId]);
  const area = body.querySelector("#writeArea, #speakNotes");
  if (area) {
    area.value = draft.text || "";
    area.dispatchEvent(new Event("input", { bubbles: true }));
  }
  runner.querySelectorAll("[data-draft-field]").forEach((field) => {
    field.value = (draft.fields || {})[field.dataset.draftField] || "";
  });
  runner.querySelectorAll("[data-draft-check]").forEach((check) => {
    check.checked = !!(draft.checks || {})[check.dataset.draftCheck];
  });
  body.querySelectorAll('input[type="radio"]').forEach((input) => {
    if (draft.choices && draft.choices[input.name] === input.value) input.checked = true;
  });
  const persist = () => {
    if (runnerDraftConflict) return;
    if (!state.user.drafts) state.user.drafts = {};
    const choices = {};
    body.querySelectorAll('input[type="radio"]:checked').forEach((input) => {
      choices[input.name] = input.value;
    });
    const fields = {}, checks = {};
    runner.querySelectorAll("[data-draft-field]").forEach((field) => {
      fields[field.dataset.draftField] = field.value;
    });
    runner.querySelectorAll("[data-draft-check]").forEach((check) => {
      checks[check.dataset.draftCheck] = check.checked;
    });
    state.user.drafts[dayId] = { text: area ? area.value : "", choices, fields, checks, updatedAt: new Date().toISOString() };
    runnerDraftSnapshot = cloneDraft(state.user.drafts[dayId]);
    status.textContent = saveUser() ? "Draft saved on this device." : "Draft is available for this session only.";
  };
  if (area) area.addEventListener("input", persist);
  runner.querySelectorAll("[data-draft-field]").forEach((field) => field.addEventListener("input", persist));
  runner.querySelectorAll("[data-draft-check]").forEach((check) => check.addEventListener("change", persist));
  runner.querySelectorAll("[data-self-check]").forEach(check => check.addEventListener("change", syncSelfCheck));
  syncSelfCheck();
  body.querySelectorAll('input[type="radio"]').forEach((input) => input.addEventListener("change", persist));
  if (draft.updatedAt) status.textContent = "Saved draft restored.";
  showDraftRecovery();
}
function selfCheckMarkup(prefix, items) {
  return `<details class="card mt-12 self-check">
    <summary>Self-check before finishing</summary>
    <p class="subtle">Use these checks to review your own work. Your selections are saved with this day.</p>
    ${items.map((item, i) => `<label class="checklist-row">
      <input type="checkbox" data-draft-check="${prefix}${i}" data-self-check><span>${esc(item)}</span>
    </label>`).join("")}
    <p class="subtle" data-self-check-status role="status"></p>
  </details>`;
}
function syncSelfCheck() {
  $$("#view-runner .self-check").forEach(panel => {
    const checks = [...panel.querySelectorAll("[data-self-check]")];
    panel.querySelector("[data-self-check-status]").textContent =
      checks.filter(check => check.checked).length + " of " + checks.length + " checks complete";
  });
}
function getWeekOf(dayId) {
  const d = state.daysIndex.find((x) => x.day_id === dayId);
  return d ? d.week_num : 1;
}
function renderSupplementaryItems(body, day) {
  (day.items || []).forEach((item, index) => {
    if (item.type === "checklist") {
      const section = document.createElement("section");
      section.className = "card mt-12";
      section.innerHTML = `<h3>Readiness checklist</h3>
        ${(item.checklist || []).map((text, i) => `<label class="checklist-row">
          <input type="checkbox" data-draft-check="check${index}_${i}"><span>${esc(text)}</span></label>`).join("")}
        <label class="field-label" for="gateReflection">${esc(item.reflection || "Reflection")}</label>
        <textarea class="write-area" id="gateReflection" data-draft-field="reflection" placeholder="Write your reflection…"></textarea>
        <p class="subtle mt-8"><b>Next steps</b> ${esc(item.next_steps || "")}</p>`;
      body.appendChild(section);
    } else if (item.type === "error_spotting") {
      const section = document.createElement("section");
      section.className = "card mt-12";
      section.innerHTML = `<h3>Error spotting</h3>
        <p class="subtle">${esc(item.instructions || "")}</p>
        <p class="exam-text">${esc(item.paragraph || "")}</p>
        <label class="field-label" for="errorNotes">Your corrections</label>
        <textarea class="write-area" id="errorNotes" data-draft-field="corrections"></textarea>
        <details class="mt-8"><summary>Review corrections</summary>
          ${(item.mistakes || []).map((m) => `<p class="theory-box"><b>${esc(m.correction)}</b><br>${esc(m.why)}</p>`).join("")}
        </details>`;
      body.appendChild(section);
    } else if (index > 0 && item.type === "schreiben") {
      const section = document.createElement("section");
      section.className = "card mt-12";
      const model = Object.entries(item).find(([key]) => key.startsWith("muster"))?.[1] || "";
      section.innerHTML = `<h3>Writing practice</h3><p>${esc(item.task || "")}</p>
        <ul class="list-plain">${(item.leitpunkte || []).map((p) => `<li>${esc(p)}</li>`).join("")}</ul>
        <label class="field-label" for="extraWriting">Your reply</label>
        <textarea class="write-area" id="extraWriting" data-draft-field="extraWriting"></textarea>
        <details class="mt-8"><summary>Model answer</summary><p class="model-copy">${esc(model)}</p></details>`;
      body.appendChild(section);
    }
  });
}
function renderRunner() {
  const d = currentRunner.day;
  $("#runnerInstructions").textContent = d.instructions || "";
  const weekend = $("#weekendPanel");
  const tasks = Array.isArray(d.weekend_bonus) ? d.weekend_bonus : [];
  weekend.classList.toggle("hidden", !tasks.length);
  weekend.open = false;
  $("#weekendTasks").innerHTML = tasks.map((task) => `<li>${esc(task)}</li>`).join("");
  $("#runnerTitle").textContent = d.title;
  $("#runnerMeta").textContent = `${d.day_id} \u00b7 ${d.level_badge} \u00b7 ${d.module} \u00b7 ${d.teil} \u00b7 ${d.minutes} min${d.is_weekend ? " \u00b7 weekend" : ""}`;
  const body = $("#runnerBody");
  body.innerHTML = "";
  const t = d.module.toLowerCase();
  if (t === "lesen" || t === "lesen_b1") renderLesen(body, d);
  else if (t === "horen" || t === "hören") renderHoren(body, d);
  else if (t === "schreiben") renderSchreiben(body, d);
  else if (t === "sprechen") renderSprechen(body, d);
  else if (t === "gate") {
    if (d.items[0]?.type === "lesen_b1") renderLesen(body, d);
  }
  else body.innerHTML = `<p class="empty">Unknown module: ${esc(d.module)}</p>`;
  renderSupplementaryItems(body, d);
  const prompt = d.solution?.active_production_prompt;
  $("#productionPanel").classList.toggle("hidden", !prompt);
  $("#productionPrompt").textContent = prompt || "";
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
  html.push(`<div class="font-ctrl"><button class="btn outline" id="btnFontSmall" aria-label="Decrease reading text size">A−</button><button class="btn outline" id="btnFontBig" aria-label="Increase reading text size">A+</button></div>`);
  html.push(`<div class="options" id="lesenOptions"></div>`);
  html.push(`<div class="check-wrap"><button class="btn primary" id="btnCheckLesen">Check Answers</button></div>`);
  html.push(`<div id="lesenFeedback" role="status"></div>`);
  body.innerHTML = html.join("");
  (it.questions || []).forEach((q, i) => {
    const o = document.createElement("fieldset");
    o.className = "listen-question";
    o.dataset.questionItem = String(q.item ?? i);
    o.innerHTML = `<legend class="label">${i + 1}. ${esc(q.q)}</legend>`;
    q.options.forEach((opt, j) => {
      const lab = document.createElement("label");
      lab.className = "opt-label";
      lab.innerHTML = `<input type="radio" name="q${i}" value="${j}"><span>${esc(opt)}</span>`;
      o.appendChild(lab);
    });
    $("#lesenOptions").appendChild(o);
  });
  $("#lesenOptions").addEventListener("change", () => {
    $("#lesenFeedback").innerHTML = "";
    $$("#lesenOptions .opt-label").forEach(label => label.classList.remove("correct", "wrong"));
  });
  // font controls (persistent across days)
  let size = state.user.fontSize || 1.05;
  const applyFont = (s) => {
    size = Math.round(s * 100) / 100; state.user.fontSize = size; saveUser();
    const fs = size <= 0.95 ? "font-sm" : size <= 1.15 ? "font-md" : "font-lg";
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
  const transcript = (d.solution || {}).transcript || [];
  body.innerHTML = `<div class="audio-player">
    <h4>H&ouml;ren &mdash; Listening practice</h4>
    <ol class="listen-guide">
      <li>Listen once for the main idea.</li>
      <li>Listen again for details. Repeat or move between lines if needed.</li>
      <li>Answer the questions, then open the transcript to review.</li>
    </ol>
    <div id="listeningPlayer"></div>
  </div>
  <details class="card mt-12" id="dictationPanel">
    <summary>Optional dictation practice</summary>
    <p class="subtle">Choose a line, listen, and type what you hear. Compare when you are ready.</p>
    <label class="field-label" for="dictationLine">Dialogue line</label>
    <select id="dictationLine"></select>
    <div class="flex-row mt-8">
      <button class="btn outline small" id="dictationPrev">Previous line</button>
      <button class="btn outline small" id="dictationNext">Next line</button>
    </div>
    <p class="subtle" id="dictationProgress" role="status"></p>
    <button class="btn outline mt-8" id="dictationPlay">Play selected line</button>
    <label class="field-label" for="dictationText">What you heard</label>
    <textarea class="write-area" id="dictationText" maxlength="2000" lang="de"></textarea>
    <p class="subtle" id="dictationSave" role="status"></p>
    <button class="btn primary mt-8" id="dictationCompare">Compare words</button>
    <div id="dictationResult" role="status"></div>
  </details>
  <div class="options" id="horenOptions"></div>
  <div class="check-wrap"><button class="btn primary" id="btnCheckHoren">Check Answers</button></div>
  <div id="horenFeedback" role="status"></div>
  <div class="transcript-wrap"><button class="btn outline" id="btnShowTrans" aria-expanded="false" aria-controls="horenTranscript">Show Transcript</button>
    <div class="transcript listen-transcript" id="horenTranscript" lang="de"></div></div>`;
  const player = GoetheListening.mount($("#listeningPlayer"), {
    lines: transcript, rate: state.user.voiceRate || 1, voiceUri: state.user.voiceUri,
    distinctVoices: state.user.listenDistinctVoices,
    onRate: (rate) => { state.user.voiceRate = rate; saveUser(); syncHubRate(); },
    onDistinct: (value) => { state.user.listenDistinctVoices = value; saveUser(); }
  });
  stopRunnerActivity = player.dispose;
  mountDictation(transcript, player, d.day_id);
  (it.questions || []).forEach((q, i) => {
    const o = document.createElement("fieldset");
    o.className = "listen-question";
    o.dataset.questionItem = String(q.item ?? i);
    o.innerHTML = `<legend class="label">${i + 1}. ${esc(q.q)}</legend>`;
    (q.options || []).forEach((opt, j) => {
      const lab = document.createElement("label");
      lab.className = "opt-label";
      lab.innerHTML = `<input type="radio" name="q${i}" value="${j}"><span>${esc(opt)}</span>`;
      o.appendChild(lab);
    });
    $("#horenOptions").appendChild(o);
  });
  $("#horenOptions").addEventListener("change", () => {
    $("#horenFeedback").innerHTML = "";
    $$("#horenOptions .opt-label").forEach(label => label.classList.remove("correct", "wrong"));
  });
  $("#btnShowTrans").onclick = () => {
    const tr = $("#horenTranscript");
    const shown = tr.classList.toggle("show");
    if (shown) tr.innerHTML = transcript.map(t =>
      `<div class="line"><span class="spk">${esc(t.speaker || "")}:</span> ${esc(t.text)}</div>`).join("");
    $("#btnShowTrans").setAttribute("aria-expanded", String(shown));
    $("#btnShowTrans").textContent = shown ? "Hide Transcript" : "Show Transcript";
  };
  $("#btnCheckHoren").onclick = () => checkHoren(it);
}

function compareDictation(expected, actual) {
  const words = text => (text.normalize("NFC").match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu) || []);
  const target = words(expected), entered = words(actual);
  if (target.length > 300 || entered.length > 300) return null;
  const a = target.map(w => w.toLocaleLowerCase("de")), b = entered.map(w => w.toLocaleLowerCase("de"));
  const table = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i][j] = a[i] === b[j] ? 1 + table[i + 1][j + 1] : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const matched = new Set(), enteredMatched = new Set();
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) { matched.add(i); enteredMatched.add(j); i++; j++; }
    else if (table[i + 1][j] >= table[i][j + 1]) i++;
    else j++;
  }
  return { target, entered, matched, enteredMatched, extra: b.length - matched.size };
}

function mountDictation(transcript, player, dayId) {
  const lines = transcript.filter(line => line && typeof line.text === "string" && line.text.trim());
  const select = $("#dictationLine"), area = $("#dictationText"), result = $("#dictationResult");
  const compare = $("#dictationCompare"), saveStatus = $("#dictationSave");
  lines.forEach((line, index) => {
    const option = document.createElement("option");
    option.value = index; option.textContent = "Line " + (index + 1) + (line.speaker ? " · " + line.speaker : "");
    select.appendChild(option);
  });
  const savedLine = state.user.listenDictationPosition?.[dayId]?.line;
  if (Number.isInteger(savedLine) && savedLine >= 0 && savedLine < lines.length) select.value = String(savedLine);
  const draft = () => (state.user.listenDictation || {})[dayId] || {};
  const progress = () => {
    const drafted = lines.filter((line, index) => (draft()[index]?.text || "").trim()).length;
    $("#dictationProgress").textContent = drafted + " of " + lines.length + " lines drafted";
    $("#dictationPrev").disabled = Number(select.value) <= 0;
    $("#dictationNext").disabled = Number(select.value) >= lines.length - 1;
  };
  const restore = () => {
    area.value = (draft()[select.value] || {}).text || "";
    result.innerHTML = ""; saveStatus.textContent = area.value ? "Saved draft restored." : "";
    compare.disabled = !area.value.trim();
    progress();
  };
  $("#dictationPlay").disabled = !lines.length || !("speechSynthesis" in window);
  $("#dictationPlay").onclick = () => player.playLine(Number(select.value));
  select.onchange = () => {
    player.stop();
    if (!state.user.listenDictationPosition) state.user.listenDictationPosition = {};
    state.user.listenDictationPosition[dayId] = { line: Number(select.value), updatedAt: new Date().toISOString() };
    saveUser();
    restore();
  };
  const move = (offset) => {
    const next = Number(select.value) + offset;
    if (next < 0 || next >= lines.length) return;
    select.value = String(next);
    select.dispatchEvent(new Event("change"));
    area.focus();
  };
  $("#dictationPrev").onclick = () => move(-1);
  $("#dictationNext").onclick = () => move(1);
  area.oninput = () => {
    if (!state.user.listenDictation) state.user.listenDictation = {};
    if (!state.user.listenDictation[dayId]) state.user.listenDictation[dayId] = {};
    state.user.listenDictation[dayId][select.value] = { text: area.value, updatedAt: new Date().toISOString() };
    saveStatus.textContent = saveUser() ? "Draft saved on this device." : "Draft is available for this session only.";
    result.innerHTML = ""; compare.disabled = !area.value.trim();
    progress();
  };
  compare.onclick = () => {
    const line = lines[Number(select.value)];
    if (!line || !area.value.trim()) return;
    player.stop();
    const comparison = compareDictation(line.text, area.value);
    if (!comparison) { result.textContent = "Please compare a shorter passage."; return; }
    result.innerHTML = `<p class="subtle">Word match: ${comparison.matched.size} of ${comparison.target.length} target words.
      ${comparison.extra} extra words. Case and punctuation are ignored.</p>
      <p class="dictation-target" lang="de">${comparison.target.map((word, i) =>
        `<span class="${comparison.matched.has(i) ? "word-match" : "word-missing"}">${esc(word)}</span>`).join(" ")}</p>
      <p class="subtle">Your words · underlined words differ or appear out of order.</p>
      <p class="dictation-target" lang="de">${comparison.entered.map((word, i) =>
        `<span class="${comparison.enteredMatched.has(i) ? "word-match" : "word-extra"}">${esc(word)}</span>`).join(" ")}</p>
      <p class="listen-transcript" lang="de">${esc(line.text)}</p>`;
  };
  if (!lines.length) { select.disabled = area.disabled = compare.disabled = true; }
  restore();
}
function preferredVoice() {
  const voices = state.voices.filter((v) => /^de(?:-|_|$)/i.test(v.lang || ""));
  return voices.find((v) => (v.voiceURI || v.name) === state.user.voiceUri)
    || voices.find((v) => /^de-DE$/i.test(v.lang)) || voices[0];
}
function fillVoices() {
  const sel = $("#voiceSelect");
  if (!sel) return;
  sel.innerHTML = "";
  const german = (state.voices || []).filter((v) => /^de(?:-|_|$)/i.test(v.lang || ""));
  sel.disabled = !german.length;
  if (!german.length) {
    const option = document.createElement("option");
    option.textContent = "No German voice detected";
    sel.appendChild(option);
  }
  german.forEach((v) => {
    const o = document.createElement("option");
    o.value = v.voiceURI || v.name;
    o.textContent = `${v.name} (${v.lang})`;
    sel.appendChild(o);
  });
  const de = preferredVoice();
  if (de) sel.value = de.voiceURI || de.name;
  sel.onchange = () => { state.user.voiceUri = sel.value; saveUser(); };
  $("#btnTestVoice").onclick = () => {
    try {
      if (!("speechSynthesis" in window)) { toast("Speech synthesis not available"); return; }
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance("Guten Tag. Dies ist ein Test auf Deutsch.");
      u.lang = "de-DE"; u.rate = state.user.voiceRate || 1.0;
      const v = preferredVoice();
      if (!v) { toast("No German voice detected. Check device speech settings."); return; }
      u.voice = v;
      window.speechSynthesis.speak(u);
    } catch (err) { toast("Audio unavailable: " + err.message); }
  };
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
  if (Array.isArray(it.connectors) && it.connectors.length) {
    html += `<div class="redemittel"><h4>Useful connectors</h4>
      <p>${it.connectors.map((c) => esc(c)).join(" · ")}</p></div>`;
  }
  if (target) html += `<div class="word-counter" id="wcCounter">Target: about ${target} words · <span class="status off" id="wcStatus">0 words</span></div>`;
  html += `<textarea id="writeArea" class="write-area" aria-label="Your writing answer" placeholder="Write your answer here&hellip;"></textarea>`;
  html += `<div class="keypad">`;
  ["\u00e4", "\u00f6", "\u00fc", "\u00df", "\u00c4", "\u00d6", "\u00dc", "\u201e", "\u201c"].forEach((ch) => {
    html += `<button class="btn" data-char="${esc(ch)}">${ch}</button>`;
  });
  html += `</div>`;
  html += selfCheckMarkup("writingReview", [
    ...(it.leitpunkte || []).map(point => "I addressed this point: " + point),
    "I checked verb position and sentence endings.",
    "I checked the register and greeting for the recipient.",
    "I reread my answer for spelling and punctuation.",
  ]);
  const answers = Array.isArray(sol.answer_key) ? sol.answer_key : [];
  const model = answers.find((a) => /model answer/i.test(a.item || ""))
    || answers.find((a) => !/weak/i.test(a.item || ""));
  const weak = answers.find((a) => /weak/i.test(a.item || ""));
  html += `<div class="model-wrap"><button class="btn outline" id="btnShowModel" aria-expanded="false" aria-controls="modelText">Show Model Answer</button>
    <div class="model-text" id="modelText">${esc(model?.answer || it.model_answer || "")}
      ${it.model_note ? `<p class="subtle">${esc(it.model_note)}</p>` : ""}</div></div>`;
  if (weak || it.weak_draft) {
    html += `<details class="mt-10"><summary>Review weak draft</summary>
      <p class="model-copy">${esc(weak?.answer || it.weak_draft)}</p>
      <p class="subtle">${esc(it.weak_note || weak?.explanation || "")}</p></details>`;
  }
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
    if (status) status.textContent = `${words} words`;
    if (target && status) {
      const margin = Math.max(5, Math.round(target * 0.1));
      const lo = Math.max(1, target - margin);
      const hi = target + margin;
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
    $("#btnShowModel").setAttribute("aria-expanded", String(mt.classList.contains("show")));
    $("#btnShowModel").textContent = mt.classList.contains("show") ? "Hide Model Answer" : "Show Model Answer";
  };
  $("#btnCopyPrompt").onclick = () => {
    const prompt = `Please correct my German writing for Goethe A2/B1 level. Criteria: (1) address all bullet points, (2) meet the word target (~${target} words, band ${band}), (3) correct grammar (case, verb position, conjugation), (4) appropriate register (du/Sie).\n\nMy draft:\n${area.value}\n\nPlease explain corrections in clear English at IELTS Band 6.0 level.`;
    copyText(prompt);
  };
  window.insertChar = (ch) => {
    area.focus();
    const pos = area.selectionStart;
    area.value = area.value.slice(0, pos) + ch + area.value.slice(area.selectionEnd);
    area.selectionStart = area.selectionEnd = pos + 1;
    area.dispatchEvent(new Event("input", { bubbles: true }));
  };
}

/* ---------- Sprechen ---------- */
function renderSprechen(body, d) {
  const it = d.items[0] || {};
  let html = `<div class="speak-cards">`;
  html += `<div class="speak-card"><div class="part">Part 1 \u2014 Introduce &amp; ask</div>`;
  (it.teil1 || []).forEach((t) => html += `<p>\u25b6 ${esc(t)}</p>`);
  if (it.role_card_a || it.role_card_b) {
    html += `<details class="mt-8"><summary>Role cards</summary>
      ${it.role_card_a ? `<p><b>Role A</b> ${esc(it.role_card_a)}</p>` : ""}
      ${it.role_card_b ? `<p><b>Role B</b> ${esc(it.role_card_b)}</p>` : ""}</details>`;
  }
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
      <button class="btn outline" id="btnTimerPause">Pause</button>
      <button class="btn outline" id="btnTimerReset">Reset</button>
    </div></div>`;
  html += `<label class="field-label" for="speakNotes">Speaking notes (optional)</label>
    <textarea class="write-area" id="speakNotes" placeholder="Write keywords or a short reflection…"></textarea>`;
  html += selfCheckMarkup("speakingReview", [
    "I answered the prompts in my own words.",
    "I used complete sentences and linked my ideas.",
    "I checked my timing and noted one thing to improve.",
  ]);
  html += `<div class="redemittel"><h4>Redemittel (useful phrases)</h4>`;
  (it.redemittel || []).forEach((r, i) => {
    html += `<button class="red-chip" data-phrase-index="${i}">${esc(r[0])}</button>`;
  });
  html += `</div>`;
  html += `<div class="mt-10"><div class="model-wrap"><button class="btn outline" id="btnShowSample" aria-expanded="false" aria-controls="modelText">Show Sample Answer</button>
    <div class="model-text" id="modelText">${esc((sol_answer(d) || it.sample || it.sample_dialogue || ""))}
      ${it.sample_note ? `<p class="subtle">${esc(it.sample_note)}</p>` : ""}</div></div></div>`;
  body.innerHTML = html;
  // timer
  let seconds = 180, duration = 180, tId = null, deadline = 0;
  const td = $("#timerDisplay");
  const pauseBtn = $("#btnTimerPause");
  const renderT = () => { td.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`; };
  const stopT = () => {
    if (tId !== null) clearInterval(tId);
    tId = null;
    pauseBtn.textContent = "Resume";
  };
  const resumeT = () => {
    if (seconds <= 0) seconds = duration;
    deadline = Date.now() + seconds * 1000;
    pauseBtn.textContent = "Pause";
    tId = setInterval(() => {
      seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      renderT();
      if (!seconds) { stopT(); toast("Time up!"); }
    }, 200);
  };
  const startT = (s) => { stopT(); duration = seconds = s; renderT(); resumeT(); };
  pauseBtn.textContent = "Start";
  pauseBtn.onclick = () => {
    if (tId !== null) {
      seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      stopT(); renderT();
    } else resumeT();
  };
  $("#btnTimerReset").onclick = () => {
    stopT(); seconds = duration; renderT(); pauseBtn.textContent = "Start";
  };
  stopRunnerActivity = stopT;
  ["btnT1","btnT2","btnT3","btnT4"].forEach((id, i) => { $("#"+id).onclick = () => startT([60,120,180,240][i]); });
  renderT();
  // redemittel copy
  $$(".red-chip").forEach((chip) => {
    chip.title = it.redemittel[Number(chip.dataset.phraseIndex)][1] || "Copy phrase";
    chip.onclick = () => {
      const de = it.redemittel[Number(chip.dataset.phraseIndex)][0];
      copyText(de);
    };
  });
  $("#btnShowSample").onclick = () => {
    const mt = $("#modelText");
    mt.classList.toggle("show");
    $("#btnShowSample").setAttribute("aria-expanded", String(mt.classList.contains("show")));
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
  const missing = qs.findIndex((q, i) => !document.querySelector(`#lesenOptions input[name="q${i}"]:checked`));
  if (missing !== -1) {
    $("#lesenFeedback").textContent = "Answer every question before checking.";
    $(`#lesenOptions input[name="q${missing}"]`)?.focus();
    return;
  }
  let correct = 0;
  qs.forEach((q, i) => {
    const sel = document.querySelector(`input[name="q${i}"]:checked`);
    const chosen = sel ? parseInt(sel.value, 10) : -1;
    const ok = chosen === GoetheQuiz.answerIndex(q);
    if (ok) correct++;
    const opts = qs[i].options;
    const labels = document.querySelectorAll(`input[name="q${i}"]`);
    labels.forEach((lab, j) => {
      const parent = lab.closest(".opt-label");
      if (!parent) return;
      parent.classList.remove("correct", "wrong");
      if (j === GoetheQuiz.answerIndex(q)) parent.classList.add("correct");
      else if (j === chosen && chosen !== GoetheQuiz.answerIndex(q)) parent.classList.add("wrong");
    });
  });
  recordAssessment(correct, qs.length);
  const fb = $("#lesenFeedback");
  fb.innerHTML = `<div class="why show"><p><b>Score: ${correct} / ${qs.length}</b></p><p class="mt-6">${qs.map((q, i) => `<b>${q.item ?? i + 1}:</b> ${esc(q.explanation)}`).join(" ")}</p></div>`;
  if (correct < qs.length) {
    const err = document.createElement("button");
    err.type = "button";
    err.className = "errorlog-chip";
    err.textContent = "\u26a0 Log mistakes to retry queue";
    err.onclick = () => {
      qs.forEach((q, i) => {
        const sel = document.querySelector(`input[name="q${i}"]:checked`);
        const chosen = sel ? parseInt(sel.value, 10) : -1;
        if (chosen !== GoetheQuiz.answerIndex(q)) {
          const alreadyLogged = state.user.mistakes.some((m) => m.day === currentRunner.day.day_id && m.item === (q.item ?? i));
          state.user.mistakes = state.user.mistakes.filter((m) => !(m.day === currentRunner.day.day_id && m.item === (q.item ?? i)));
          state.user.mistakes.push({ day: currentRunner.day.day_id, item: q.item ?? i, q: q.q, chosen: q.options[chosen] || "?", correct: q.options[GoetheQuiz.answerIndex(q)], ...(alreadyLogged ? { review: dueAfterMistake() } : {}) });
          if (!alreadyLogged) state.user.errorTags["Synonym Trap"] = (state.user.errorTags["Synonym Trap"] || 0) + 1;
        }
      });
      saveUser();
      renderReviewSummary();
      renderDrill();
      err.disabled = true;
      err.textContent = "Mistakes logged";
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
  const missing = qs.findIndex((q, i) => !document.querySelector(`#horenOptions input[name="q${i}"]:checked`));
  if (missing !== -1) {
    $("#horenFeedback").textContent = "Answer every question before checking.";
    $(`#horenOptions input[name="q${missing}"]`)?.focus();
    return;
  }
  let correct = 0;
  qs.forEach((q, i) => {
    const sel = document.querySelector(`input[name="q${i}"]:checked`);
    const chosen = sel ? parseInt(sel.value, 10) : -1;
    const ok = chosen === GoetheQuiz.answerIndex(q);
    if (ok) correct++;
    const labels = document.querySelectorAll(`input[name="q${i}"]`);
    labels.forEach((lab, j) => {
      const parent = lab.closest(".opt-label");
      if (!parent) return;
      parent.classList.remove("correct", "wrong");
      if (j === GoetheQuiz.answerIndex(q)) parent.classList.add("correct");
      else if (j === chosen && chosen !== GoetheQuiz.answerIndex(q)) parent.classList.add("wrong");
    });
  });
  recordAssessment(correct, qs.length);
  const fb = $("#horenFeedback");
  fb.innerHTML = `<div class="why show"><p><b>Score: ${correct} / ${qs.length}</b></p>
    <ol class="listen-guide">${qs.map(q => `<li><b>Answer:</b> ${esc(q.options[GoetheQuiz.answerIndex(q)] || "")}
      <p>${esc(q.explanation || "")}</p></li>`).join("")}</ol></div>`;
  if (correct < qs.length) {
    const err = document.createElement("button");
    err.type = "button";
    err.className = "errorlog-chip";
    err.textContent = "\u26a0 Log mistakes to retry queue";
    err.onclick = () => {
      qs.forEach((q, i) => {
        const sel = document.querySelector(`input[name="q${i}"]:checked`);
        const chosen = sel ? parseInt(sel.value, 10) : -1;
        if (chosen !== GoetheQuiz.answerIndex(q)) {
          const alreadyLogged = state.user.mistakes.some((m) => m.day === currentRunner.day.day_id && m.item === (q.item ?? i));
          state.user.mistakes = state.user.mistakes.filter((m) => !(m.day === currentRunner.day.day_id && m.item === (q.item ?? i)));
          state.user.mistakes.push({ day: currentRunner.day.day_id, item: q.item ?? i, q: q.q, chosen: q.options[chosen] || "?", correct: q.options[GoetheQuiz.answerIndex(q)], ...(alreadyLogged ? { review: dueAfterMistake() } : {}) });
          if (!alreadyLogged) state.user.errorTags["H\u00f6ren detail"] = (state.user.errorTags["H\u00f6ren detail"] || 0) + 1;
        }
      });
      saveUser();
      renderReviewSummary();
      renderDrill();
      err.disabled = true;
      err.textContent = "Mistakes logged";
      toast("Mistakes logged");
    };
    fb.appendChild(err);
  }
  currentRunner.checked = true;
  saveUser();
  renderProgress();
  renderToday();
}

function recordAssessment(correct, total) {
  if (!currentRunner || !total) return;
  const selected = $$("#runnerBody input[type=radio]:checked").map((input) => input.name + ":" + input.value);
  const signature = selected.join("|");
  if (signature === currentRunner.lastCheckSignature) return;
  currentRunner.lastCheckSignature = signature;
  if (!state.user.assessments) state.user.assessments = {};
  const id = currentRunner.day.day_id;
  const old = state.user.assessments[id] || {};
  if (old.last?.signature === signature) return;
  const attempt = {
    correct, total, answered: selected.length,
    threshold: currentRunner.day.solution?.pass_threshold || null,
    signature,
    ts: new Date().toISOString(),
  };
  let best = old.best || null;
  if (attempt.answered === total && (!best || correct / total > best.correct / best.total)) best = attempt;
  state.user.assessments[id] = { attempts: (old.attempts || 0) + 1, last: attempt, best };
  saveUser();
}

/* ---------------- day done / lazy ---------------- */
function renderCompletionControls() {
  if (!currentRunner) return;
  const entry = state.user.done[currentRunner.day.day_id];
  $("#completionActions").classList.toggle("hidden", !!entry);
  $("#reopenActions").classList.toggle("hidden", !entry);
  if (entry) {
    const date = new Date(entry.ts);
    const when = Number.isNaN(date.getTime()) ? "" : " on " + date.toLocaleDateString();
    $("#completionStatus").textContent = "Completed" + when + " · " + (entry.mode || "standard") + " session.";
  }
}
function reopenDay() {
  if (!currentRunner) return;
  const id = currentRunner.day.day_id, entry = state.user.done[id];
  if (!entry) return;
  delete state.user.done[id];
  saveSessionMode(["lazy", "standard", "weekend"].includes(entry.mode) ? entry.mode : "standard");
  renderCompletionControls();
  renderToday(); renderRoadmap(); renderProgress();
  toast("Day reopened. Your drafts and journal are kept.");
}
function markDone(mode) {
  if (!currentRunner || runnerDraftConflict) return;
  const day = currentRunner.day;
  if (state.user.done[day.day_id]) return;
  const area = $("#writeArea, #speakNotes");
  const texts = [area?.value || "", ...$$("#view-runner [data-draft-field]").map((field) => field.value)];
  if (!state.user.journal) state.user.journal = [];
  texts.forEach((value) => {
    const text = value.trim();
    if (!text) return;
    if (!state.user.journal.some((e) => e.day === day.day_id && e.text === text)) {
      state.user.journal.push({ day: day.day_id, text });
    }
  });
  state.user.done[day.day_id] = { mode, ts: new Date().toISOString() };
  saveUser();
  renderToday();
  renderRoadmap();
  renderProgress();
  renderDrill();
  showView(runnerReturnView === "listening" ? "listening" : "today", { replace: true });
  toast(`Day ${day.day_id} marked ${mode}`);
}
$("#btnMarkDone").onclick = () => markDone(currentRunner?.mode || "standard");
$("#btnMarkLazy").onclick = () => markDone("lazy");
$("#btnReopenDay").onclick = reopenDay;
$("#btnBack").onclick = () => {
  const route = history.state?.goetheStudio;
  if (route?.view === "runner" && route.previousView === runnerReturnView && history.length > 1) history.back();
  else showView(runnerReturnView, { replace: true });
};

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
function showLsBanner() {
  $("#storageWarning")?.classList.remove("hidden");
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
  const saved = ls.set("goethe_study_user", state.user);
  if (!saved) showLsBanner();
  return saved;
}
try {
  const raw = ls.get("goethe_study_user");
  if (raw) state.user = { ...state.user, ...JSON.parse(JSON.stringify(raw)) };
} catch (e) {}
if (!lsAvailable) showLsBanner();
$("#btnStorageHub").onclick = () => showView("hub");

/* ---------------- theme ---------------- */
const themeSwitch = $("#themeSwitch");
const btnTheme = $("#btnTheme");
const SUN_SVG = '<svg viewBox="0 0 24 24" width="18" height="18"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>';
const MOON_SVG = '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
const syncThemeUI = (persist = true) => {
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
  if (persist) saveUser();
};
const setTheme = (t) => {
  document.documentElement.setAttribute("data-theme", t === "dark" ? "dark" : "light");
  syncThemeUI();
};
const toggleTheme = () => setTheme(document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark");
if (themeSwitch) themeSwitch.onclick = toggleTheme;
if (btnTheme) btnTheme.onclick = toggleTheme;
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
  if (!state.installPrompt) {
    toast("Use your browser menu to install or add this app to your home screen.");
    return;
  }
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
$("#btnDownloadPack").onclick = () => {
  fetchJson("/data/zertiva_b1_pack.json").then((pack) => {
    const blob = new Blob([JSON.stringify(pack, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = "zertiva_b1_pack.json"; a.click();
    URL.revokeObjectURL(url);
    toast("Pack downloaded");
  }).catch(() => toast("Pack unavailable. Try again when connected."));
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
  e.target.value = "";
};
function mergeImport(imp) {
  if (!imp || typeof imp !== "object" || Array.isArray(imp)) throw new Error("Invalid backup");
  if (imp.done && typeof imp.done === "object") {
    Object.entries(imp.done).forEach(([day, value]) => {
      const old = state.user.done[day];
      if (value && (!old || (value.ts || "") > (old.ts || ""))) state.user.done[day] = value;
    });
  }
  const mergeList = (key, identity) => {
    if (!Array.isArray(imp[key])) return;
    const items = [...(state.user[key] || [])];
    const seen = new Set(items.map(identity));
    imp[key].forEach((item) => {
      if (!item || typeof item !== "object") return;
      const id = identity(item);
      if (!seen.has(id)) { seen.add(id); items.push(item); }
    });
    state.user[key] = items;
  };
  mergeList("journal", (e) => JSON.stringify([e.day, e.text]));
  mergeList("mistakes", (e) => JSON.stringify([e.day, e.item, e.q]));
  if (Array.isArray(imp.mistakes)) {
    const incoming = new Map(imp.mistakes.filter(e => e && typeof e === "object")
      .map(e => [JSON.stringify([e.day, e.item, e.q]), e]));
    state.user.mistakes = (state.user.mistakes || []).map(e => {
      const other = incoming.get(JSON.stringify([e.day, e.item, e.q]));
      return other?.review?.reviewedAt && other.review.reviewedAt > (e.review?.reviewedAt || "")
        ? { ...e, review: other.review } : e;
    });
  }
  ["practiced", "clinicDone", "clinicWrong"].forEach((key) => {
    if (Array.isArray(imp[key])) state.user[key] = [...new Set([...(state.user[key] || []), ...imp[key]])];
  });
  if (imp.errorTags && typeof imp.errorTags === "object") {
    Object.entries(imp.errorTags).forEach(([tag, count]) => {
      state.user.errorTags[tag] = Math.max(state.user.errorTags[tag] || 0, Number(count) || 0);
    });
  }
  if (imp.drafts && typeof imp.drafts === "object") {
    if (!state.user.drafts) state.user.drafts = {};
    Object.entries(imp.drafts).forEach(([day, draft]) => {
      const old = state.user.drafts[day];
      if (draft && (!old || (draft.updatedAt || "") > (old.updatedAt || ""))) state.user.drafts[day] = draft;
    });
  }
  if (imp.draftRecovery && typeof imp.draftRecovery === "object") {
    if (!state.user.draftRecovery) state.user.draftRecovery = {};
    Object.entries(imp.draftRecovery).forEach(([day, recovery]) => {
      const old = state.user.draftRecovery[day];
      if (recovery?.draft && (!old || (recovery.updatedAt || "") > (old.updatedAt || ""))) {
        state.user.draftRecovery[day] = recovery;
      }
    });
  }
  if (imp.quickDrafts && typeof imp.quickDrafts === "object") {
    if (!state.user.quickDrafts) state.user.quickDrafts = {};
    Object.entries(imp.quickDrafts).forEach(([day, text]) => {
      if (typeof text === "string" && !(day in state.user.quickDrafts)) state.user.quickDrafts[day] = text;
    });
  }
  if (imp.bridgeDrafts && typeof imp.bridgeDrafts === "object") {
    if (!state.user.bridgeDrafts) state.user.bridgeDrafts = {};
    Object.entries(imp.bridgeDrafts).forEach(([phrase, text]) => {
      if (typeof text === "string" && !(phrase in state.user.bridgeDrafts)) state.user.bridgeDrafts[phrase] = text;
    });
  }
  if (imp.listenDictation && typeof imp.listenDictation === "object") {
    if (!state.user.listenDictation) state.user.listenDictation = {};
    Object.entries(imp.listenDictation).forEach(([day, lines]) => {
      if (!lines || typeof lines !== "object") return;
      if (!state.user.listenDictation[day]) state.user.listenDictation[day] = {};
      Object.entries(lines).forEach(([line, draft]) => {
        if (!draft || typeof draft.text !== "string") return;
        const old = state.user.listenDictation[day][line];
        if (!old || (draft.updatedAt || "") > (old.updatedAt || "")) state.user.listenDictation[day][line] = draft;
      });
    });
  }
  if (imp.listenDictationPosition && typeof imp.listenDictationPosition === "object") {
    if (!state.user.listenDictationPosition) state.user.listenDictationPosition = {};
    Object.entries(imp.listenDictationPosition).forEach(([day, position]) => {
      const old = state.user.listenDictationPosition[day];
      if (position && Number.isInteger(position.line) && position.line >= 0 &&
          (!old || (position.updatedAt || "") > (old.updatedAt || ""))) state.user.listenDictationPosition[day] = position;
    });
  }
  if (imp.sessionModes && typeof imp.sessionModes === "object") {
    if (!state.user.sessionModes) state.user.sessionModes = {};
    Object.entries(imp.sessionModes).forEach(([day, mode]) => {
      if (!(day in state.user.sessionModes) && ["lazy", "standard", "weekend"].includes(mode)) {
        state.user.sessionModes[day] = mode;
      }
    });
  }
  if (imp.assessments && typeof imp.assessments === "object") {
    if (!state.user.assessments) state.user.assessments = {};
    Object.entries(imp.assessments).forEach(([day, entry]) => {
      if (!entry || typeof entry !== "object") return;
      const old = state.user.assessments[day];
      if (!old) { state.user.assessments[day] = entry; return; }
      const next = { ...old, attempts: Math.max(old.attempts || 0, entry.attempts || 0) };
      if (entry.last && (!old.last || entry.last.ts > old.last.ts)) next.last = entry.last;
      if (entry.best?.total && (!old.best?.total || entry.best.correct / entry.best.total > old.best.correct / old.best.total)) {
        next.best = entry.best;
      }
      state.user.assessments[day] = next;
    });
  }
  if (["light", "dark"].includes(imp.theme)) setTheme(imp.theme);
  if (typeof imp.listenDistinctVoices === "boolean" && typeof state.user.listenDistinctVoices !== "boolean") {
    state.user.listenDistinctVoices = imp.listenDistinctVoices;
  }
  if ([0.75, 0.85, 1].includes(imp.voiceRate)) state.user.voiceRate = imp.voiceRate;
  if (typeof imp.voiceUri === "string") state.user.voiceUri = imp.voiceUri;
  if (typeof imp.lastDay === "string") state.user.lastDay = imp.lastDay;
  saveUser();
  syncHubRate();
  fillVoices();
}
$("#btnRefreshSw").onclick = async () => {
  if (state.swReg) {
    try {
      await state.swReg.update();
      toast("Update check complete.");
    } catch (err) { toast("Could not check for updates. Try again when connected."); }
  } else toast("Offline worker is unavailable in this browser.");
};
async function offlinePlanRequest(type) {
  const button = $("#btnDownloadOffline");
  const status = $("#offlinePlanStatus");
  if (!("serviceWorker" in navigator)) {
    status.textContent = "Offline storage is unavailable in this browser.";
    return;
  }
  if (type === "CACHE_PLAN") button.disabled = true;
  try {
    const registration = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((_, reject) => setTimeout(() => reject(new Error("Offline worker is not ready.")), 8000)),
    ]);
    const worker = registration.active;
    if (!worker) throw new Error("Offline worker is not ready.");
    await new Promise((resolve, reject) => {
      const channel = new MessageChannel();
      const timeout = setTimeout(() => { channel.port1.close(); reject(new Error("Offline check timed out.")); }, 90000);
      channel.port1.onmessage = ({ data }) => {
        if (data.error) {
          clearTimeout(timeout); channel.port1.close(); reject(new Error(data.error)); return;
        }
        status.textContent = `${data.available} of ${data.total} weeks available offline.`;
        if (data.done) {
          clearTimeout(timeout); channel.port1.close();
          if (data.failed?.length) status.textContent += " Some weeks could not be downloaded. Try again.";
          resolve();
        }
      };
      worker.postMessage({ type }, [channel.port2]);
    });
  } catch (err) {
    status.textContent = err.message + " Try again when connected.";
  } finally {
    button.disabled = false;
  }
}
$("#btnDownloadOffline").onclick = () => offlinePlanRequest("CACHE_PLAN");
$("#btnReset").onclick = () => {
  const box = $("#resetConfirm");
  box.classList.toggle("hidden");
};
$("#btnConfirmReset").onclick = () => {
  if ($("#resetInput").value.trim() === "RESET") {
    state.user = { done: {}, mistakes: [], journal: [], errorTags: {}, practiced: [], drafts: {}, clinicDone: [], clinicWrong: [], theme: "light", voiceRate: 1.0, zertivaUrl: CONFIG.zertivaDefault };
    saveUser();
    setTheme("light");
    syncHubRate();
    $("#resetInput").value = "";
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
      navigator.serviceWorker.ready.then(() => offlinePlanRequest("PLAN_STATUS"));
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
  state.voices = window.speechSynthesis.getVoices();
  fillVoices();
} else {
  $("#btnTestVoice").onclick = () => toast("Speech synthesis not available.");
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
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === "Escape") {
    const m = $(".modal.show");
    if (m) m.classList.remove("show");
  } else if (e.key === "?") {
    toast("Shortcuts: [ ] prev/next day · Esc close modal · ? help");
  } else if ($("#view-runner").classList.contains("active") && currentRunner && (e.key === "[" || e.key === "]")) {
    e.preventDefault();
    navigateDay(e.key === "[" ? -1 : 1);
  }
});
document.addEventListener("DOMContentLoaded", () => {
  $("#btnTodayReview").onclick = () => openReview((state.user.mistakes || []).some(m => reviewDue(m)) ? "due" : "scheduled");
  $$("#energyBar button").forEach(button => { button.disabled = true; });
  const route = readStudioRoute();
  routeReady = true;
  if (!history.state?.goetheStudio) {
    if (route.view === "runner") runnerReturnView = "roadmap";
    writeStudioRoute(route.view, route.day, { replace: true });
  }
  const initialUrl = location.href;
  loadData().then(() => {
    if (location.href === initialUrl && state.daysIndex.length) restoreStudioRoute();
  });
  registerSw();
  checkBackupReminder();
  $("#btnListeningPractice").onclick = () => showView("listening");
  $("#btnDrillListening").onclick = () => showView("listening");
  $("#btnListeningBack").onclick = () => showView("today");
  $("#btnListeningSettings").onclick = () => showView("hub");
  $$("[data-listen-filter]").forEach(button => {
    button.onclick = () => { listeningFilter = button.dataset.listenFilter; renderListeningPractice(); };
  });
  // bottom nav (mobile) + sidebar (desktop) click handlers
  $$(".nav-item").forEach((item) => {
    if (item.dataset.view === "today") item.setAttribute("aria-current", "page");
    item.onclick = () => {
      const view = item.getAttribute("data-view");
      if (view) showView(view);
    };
  });
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    renderReviewSummary();
    if ($("#view-drill").classList.contains("active")) renderDrill();
  }
});
window.addEventListener("popstate", () => {
  if (routeReady && state.daysIndex.length) restoreStudioRoute();
});
window.addEventListener("storage", (event) => {
  if (event.key !== "goethe_study_user" || !event.newValue) return;
  try {
    const incoming = JSON.parse(event.newValue);
    if (!incoming || typeof incoming !== "object") return;
    const activeDay = $("#view-runner").classList.contains("active") ? currentRunner?.day.day_id : null;
    const changedDraft = activeDay && !runnerDraftConflict &&
      JSON.stringify(runnerDraftSnapshot) !== JSON.stringify(incoming.drafts?.[activeDay] || null);
    state.user = {
      done: {}, mistakes: [], journal: [], errorTags: {}, practiced: [], drafts: {},
      theme: "light", voiceRate: 1, fontSize: 1, lastDay: null, ...incoming,
    };
    if (changedDraft) {
      runnerDraftConflict = true;
      if (runnerDraftSnapshot && !state.user.draftRecovery?.[activeDay]) {
        if (!state.user.draftRecovery) state.user.draftRecovery = {};
        state.user.draftRecovery[activeDay] = {
          draft: cloneDraft(runnerDraftSnapshot), updatedAt: new Date().toISOString(),
        };
        saveUser();
      }
    }
    if (activeDay && (runnerDraftConflict || state.user.draftRecovery?.[activeDay])) showDraftRecovery();
    document.documentElement.setAttribute("data-theme", state.user.theme === "dark" ? "dark" : "light");
    syncThemeUI(false);
    syncHubRate();
    renderReviewSummary();
    const view = $(".view.active")?.id;
    if (view === "view-today") renderToday();
    if (view === "view-roadmap") renderRoadmap();
    if (view === "view-listening") renderListeningPractice();
    if (view === "view-drill") renderDrill();
    if (view === "view-progress") renderProgress();
  } catch (err) {}
});


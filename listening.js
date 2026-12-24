/* Shared controls for the existing browser speech playback. */
(function () {
  "use strict";
  function mount(host, options) {
    const lines = (options.lines || []).filter(line => line && typeof line.text === "string" && line.text.trim());
    const synth = window.speechSynthesis;
    let index = 0, phase = "idle", generation = 0, watchdog = null, disposed = false, finished = false, singleLine = false, lineDone = false;
    let endedWhilePaused = false, restartOnResume = false;
    let rate = [0.75, 0.85, 1].includes(Number(options.rate)) ? Number(options.rate) : 1;
    let distinct = options.distinctVoices !== false;
    host.innerHTML = `<div class="listen-controls">
      <div class="listen-buttons" role="group" aria-label="Playback controls">
        <button type="button" class="btn primary" id="btnPlay">Play dialogue</button>
        <button type="button" class="btn outline" id="btnStop">Stop</button>
        <button type="button" class="btn outline" id="btnReplay">Repeat line</button>
        <button type="button" class="btn outline" id="btnPrev">Previous line</button>
        <button type="button" class="btn outline" id="btnNext">Next line</button>
      </div>
      <p class="subtle listen-position" id="audioPosition" role="status"></p>
      <div class="listen-buttons" role="group" aria-label="Playback speed">
        <span class="subtle">Speed</span>
        <button type="button" class="btn outline small runner-rate" data-rate="0.75">0.75x</button>
        <button type="button" class="btn outline small runner-rate" data-rate="0.85">0.85x</button>
        <button type="button" class="btn outline small runner-rate" data-rate="1">1.0x</button>
      </div>
      <label class="listen-step"><input type="checkbox" class="listen-step-mode"> Pause after each line</label>
      <label class="listen-step listen-distinct-label"><input type="checkbox" class="listen-distinct"> Use different voices for speakers when available</label>
      <p class="subtle listen-notice" role="status"></p>
    </div>`;
    const find = selector => host.querySelector(selector);
    const notice = find(".listen-notice");
    const supported = !!synth && typeof window.SpeechSynthesisUtterance === "function";
    const germanVoices = () => supported
      ? synth.getVoices().filter(v => /^de(?:-|_|$)/i.test(v.lang || ""))
        .sort((a, b) => Number(/^de-DE$/i.test(b.lang)) - Number(/^de-DE$/i.test(a.lang))) : [];
    const primaryVoice = () => {
      const voices = germanVoices();
      return voices.find(v => (v.voiceURI || v.name) === options.voiceUri)
        || voices.find(v => /^de-DE$/i.test(v.lang)) || voices[0] || null;
    };
    const speakers = [...new Set(lines.map(line => String(line.speaker || "")))];
    function lineVoice() {
      const primary = primaryVoice(), voices = germanVoices();
      if (!primary || speakers.length < 2) return primary;
      const alternatives = voices.filter(voice => (voice.voiceURI || voice.name) !== (primary.voiceURI || primary.name));
      const speakerIndex = speakers.indexOf(String(lines[index]?.speaker || ""));
      return distinct && speakerIndex > 0 && alternatives.length
        ? alternatives[(speakerIndex - 1) % alternatives.length] : primary;
    }
    function voiceNotice() {
      if (!supported) notice.textContent = "Speech playback is unavailable in this browser. Use the transcript or try a supported device.";
      else if (!primaryVoice()) notice.textContent = "A German voice has not been detected. Playback may depend on your device settings.";
      else notice.textContent = "German voice: " + primaryVoice().name +
        (distinct && germanVoices().length > 1 && speakers.length > 1 ? ". Other speakers use another available German voice." : "");
    }
    function paint() {
      find("#btnPlay").textContent = phase === "playing" ? "Pause" : phase === "paused" ? "Resume"
        : phase === "waiting" ? "Continue" : lineDone ? (index + 1 < lines.length ? "Continue dialogue" : "Replay dialogue")
        : finished ? "Replay dialogue"
        : index > 0 ? "Play from line " + (index + 1) : !primaryVoice() ? "Try device voice" : "Play dialogue";
      find("#btnPlay").disabled = !supported || !lines.length;
      find("#btnStop").disabled = phase === "idle" && index === 0;
      find("#btnReplay").disabled = !supported || !lines.length;
      find("#btnPrev").disabled = index <= 0;
      find("#btnNext").disabled = index >= lines.length - 1;
      find("#audioPosition").textContent = lines.length
        ? "Line " + (index + 1) + " of " + lines.length +
          (lines[index].speaker ? " · " + lines[index].speaker : "") + " · " + phase
        : "No dialogue available";
      host.querySelectorAll("[data-rate]").forEach(button => {
        const active = Number(button.dataset.rate) === rate;
        button.classList.toggle("active", active);
        button.setAttribute("aria-pressed", String(active));
      });
    }
    function clearWatchdog() { if (watchdog !== null) clearTimeout(watchdog); watchdog = null; }
    function cancel() {
      generation++;
      clearWatchdog();
      if (supported) { try { synth.cancel(); } catch (err) {} }
      phase = "idle";
      endedWhilePaused = false;
      restartOnResume = false;
      finished = false;
      singleLine = false;
      lineDone = false;
    }
    function fail() {
      cancel(); paint();
      notice.textContent = "Playback could not start or was interrupted. Check your German voice settings, then retry or open the transcript.";
    }
    function speak() {
      if (disposed || !supported || !lines[index]) return;
      finished = false;
      lineDone = false;
      const generationId = ++generation;
      let utterance;
      try { utterance = new window.SpeechSynthesisUtterance(lines[index].text); }
      catch (err) { fail(); return; }
      utterance.lang = "de-DE"; utterance.rate = rate;
      const voice = lineVoice();
      if (voice) utterance.voice = voice;
      phase = "playing"; paint(); voiceNotice();
      utterance.onstart = () => {
        if (generationId !== generation) return;
        clearWatchdog();
        watchdog = setTimeout(() => { if (generationId === generation) fail(); },
          Math.max(30000, Math.min(180000, lines[index].text.length * 400 / rate)));
      };
      function finishLine() {
        if (singleLine) {
          phase = "idle"; singleLine = false; lineDone = true; paint();
          notice.textContent = "Line finished. Repeat it or continue with the dialogue.";
          return;
        }
        if (index + 1 < lines.length) {
          if (find(".listen-step-mode").checked) { phase = "waiting"; paint(); }
          else { index++; speak(); }
        } else { phase = "idle"; index = 0; finished = true; paint(); notice.textContent = "Dialogue finished. Play again or answer the questions."; }
      }
      utterance.onend = () => {
        if (generationId !== generation || disposed) return;
        clearWatchdog();
        if (phase === "paused") { endedWhilePaused = true; return; }
        finishLine();
      };
      utterance.onerror = () => { if (generationId === generation && !disposed) fail(); };
      watchdog = setTimeout(() => { if (generationId === generation) fail(); }, 8000);
      try { if (synth.paused) synth.resume(); synth.speak(utterance); } catch (err) { fail(); }
    }
    function jump(target, replay) {
      const wasPlaying = phase === "playing" || phase === "waiting";
      cancel();
      index = Math.max(0, Math.min(lines.length - 1, target));
      singleLine = replay;
      paint();
      if (wasPlaying || replay) speak();
    }
    find("#btnPlay").onclick = () => {
      if (phase === "playing") {
        clearWatchdog(); phase = "paused";
        try { synth.pause(); paint(); } catch (err) { fail(); }
      } else if (phase === "paused") {
        phase = "playing";
        if (restartOnResume) {
          restartOnResume = false;
          speak();
        } else if (endedWhilePaused) {
          endedWhilePaused = false;
          if (singleLine) { singleLine = false; lineDone = true; phase = "idle"; }
          else if (index + 1 < lines.length) {
            if (find(".listen-step-mode").checked) phase = "waiting";
            else { index++; speak(); }
          } else { phase = "idle"; index = 0; }
        } else {
          const generationId = generation;
          watchdog = setTimeout(() => { if (generationId === generation) fail(); },
            Math.max(30000, Math.min(180000, lines[index].text.length * 400 / rate)));
          try { synth.resume(); } catch (err) { fail(); }
        }
        paint();
      } else if (lineDone) {
        index = index + 1 < lines.length ? index + 1 : 0;
        speak();
      } else if (phase === "waiting") {
        index++; speak();
      } else speak();
    };
    find("#btnStop").onclick = () => { cancel(); index = 0; paint(); };
    find("#btnReplay").onclick = () => jump(index, true);
    find("#btnPrev").onclick = () => jump(index - 1, false);
    find("#btnNext").onclick = () => jump(index + 1, false);
    find(".listen-distinct").checked = distinct;
    find(".listen-distinct-label").hidden = speakers.length < 2;
    find(".listen-distinct").onchange = (event) => {
      distinct = event.target.checked;
      if (options.onDistinct) options.onDistinct(distinct);
      voiceNotice();
    };
    host.querySelectorAll("[data-rate]").forEach(button => {
      button.onclick = () => {
        const playing = phase === "playing";
        const waiting = phase === "waiting";
        const paused = phase === "paused";
        const ended = endedWhilePaused;
        const wasSingle = singleLine;
        const wasLineDone = lineDone;
        cancel(); rate = Number(button.dataset.rate);
        if (options.onRate) options.onRate(rate);
        if (waiting) phase = "waiting";
        if (paused) {
          phase = "paused";
          endedWhilePaused = ended;
          restartOnResume = !ended;
          singleLine = wasSingle;
        }
        lineDone = wasLineDone;
        paint(); if (playing) { singleLine = wasSingle; speak(); }
      };
    });
    function dispose() {
      if (disposed) return;
      disposed = true; cancel();
      if (supported && synth.removeEventListener) synth.removeEventListener("voiceschanged", voiceNotice);
      window.removeEventListener("pagehide", onPageHide);
    }
    function playLine(target) {
      if (disposed || !supported || !lines.length) return;
      jump(target, true);
    }
    function stop() { if (!disposed) { cancel(); index = 0; paint(); } }
    function onPageHide(event) { if (event.persisted) stop(); else dispose(); }
    if (supported && synth.addEventListener) synth.addEventListener("voiceschanged", voiceNotice);
    window.addEventListener("pagehide", onPageHide);
    voiceNotice(); paint();
    return { dispose, playLine, stop };
  }
  window.GoetheListening = { mount };
})();

/* Resolve the option formats used by the existing lesson data. */
(function () {
  "use strict";
  function answerIndex(question) {
    const options = Array.isArray(question?.options) ? question.options : [];
    const answer = question?.answer;
    if (typeof answer === "number") {
      return Number.isInteger(answer) && answer >= 0 && answer < options.length ? answer : -1;
    }
    if (typeof answer !== "string") return -1;
    const label = answer.trim();
    const direct = options.findIndex(option => String(option).trim() === label);
    if (direct >= 0) return direct;
    if (/^\d+$/.test(label)) {
      const index = Number(label);
      if (index < options.length) return index;
    }
    return -1;
  }
  window.GoetheQuiz = { answerIndex };
})();

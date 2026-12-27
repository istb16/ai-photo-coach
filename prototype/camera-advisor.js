"use strict";

// Choose one suggestion at a time, confirm it briefly once it is fixed, and stop repeating what is ignored.
function createAdvisor() {
  const neededChecks = 2;
  const noticedAfter = 1000;
  const confirmFor = 1400;
  const patience = 8000;
  const pause = 10000;
  // Another suggestion must be clearly more useful before it replaces the one on screen.
  const preferShown = 1.25;
  let shown = null;
  let waiting = null;
  const ignored = new Map();

  function mostUseful(judged, now) {
    let best = null;
    let bestScore = 0;
    for (const [name, sure] of Object.entries(judged)) {
      if (!sure || now < (ignored.get(name)?.until ?? 0)) continue;
      const score = sure * suggestions[name].effect * (name === shown?.cue && !shown.fixed ? preferShown : 1);
      if (score > bestScore) {
        best = name;
        bestScore = score;
      }
    }
    return best;
  }

  function isFixed(judged) {
    const { aim } = suggestions[shown.cue];
    return judged[shown.cue] === 0
      && !Object.entries(judged).some(([name, sure]) => sure && suggestions[name].aim === aim);
  }

  // Returns what to show, or null until the first checks agree. `resting` is the cue without a suggestion.
  function next(scene, resting, now) {
    const judged = Object.fromEntries(Object.entries(suggestions).map(([name, { aim, when }]) =>
      [name, scene.lightOnly && aim !== "light" ? null : when(scene, name === shown?.cue && !shown.fixed)]));
    const suggesting = shown && shown.cue in suggestions && !shown.fixed;

    if (suggesting && judged[shown.cue] && now - shown.since >= patience) {
      const times = (ignored.get(shown.cue)?.times ?? 0) + 1;
      ignored.set(shown.cue, { times, until: times < 2 ? now + pause : Infinity });
      shown = { cue: mostUseful(judged, now) ?? resting, since: now, fixed: false };
      waiting = null;
      return shown;
    }

    const cue = mostUseful(judged, now) ?? resting;
    if (cue === shown?.cue && !shown.fixed) {
      waiting = null;
      return shown;
    }
    waiting = { cue, checks: waiting?.cue === cue ? waiting.checks + 1 : 1 };
    if (waiting.checks < neededChecks || (shown?.fixed && now - shown.since < confirmFor)) return shown;
    if (suggesting && now - shown.since >= noticedAfter && isFixed(judged)) {
      ignored.delete(shown.cue);
      shown = { cue: shown.cue, since: now, fixed: true };
    } else {
      shown = { cue, since: now, fixed: false };
    }
    return shown;
  }

  // Forget what is on screen, but remember what the person ignored.
  function clear() {
    shown = null;
    waiting = null;
  }

  function restart() {
    clear();
    ignored.clear();
  }

  return { next, clear, restart };
}

// Cooperative background loading.
//
// The level build is ~190k vertices of work and the shader links are on the
// driver's threads; neither can be allowed to block the main thread while the
// player is reading the menu. This runs a generator a few milliseconds at a
// time, handing the rest of every frame back to the browser so the menu stays
// responsive and the page can still paint.
//
// The yield uses a MessageChannel rather than setTimeout because timers are
// clamped to ~4 ms once they nest, which would throw away a third of the
// budget, and rather than requestAnimationFrame because rAF stops entirely in a
// background tab — a player who opens the game in a second tab should come back
// to a compound that finished building, not one frozen at 12%.

const queue = [];
const chan = typeof MessageChannel === 'function' ? new MessageChannel() : null;
if (chan) {
  chan.port1.onmessage = () => {
    const fn = queue.shift();
    if (fn) fn();
  };
}

function yieldToBrowser(fn) {
  if (!chan) { setTimeout(fn, 0); return; }
  queue.push(fn);
  chan.port2.postMessage(0);
}

// Runs `gen` to completion across many slices and resolves with its return
// value. Numbers yielded by the generator are treated as a 0..1 progress
// fraction. `budget` is the milliseconds of main thread to take per slice.
export function runSliced(gen, { budget = 6, onProgress } = {}) {
  return new Promise((resolve, reject) => {
    const step = () => {
      const deadline = performance.now() + budget;
      try {
        for (;;) {
          const r = gen.next();
          if (r.done) { resolve(r.value); return; }
          if (onProgress && typeof r.value === 'number') onProgress(r.value);
          if (performance.now() >= deadline) break;
        }
      } catch (err) { reject(err); return; }
      yieldToBrowser(step);
    };
    yieldToBrowser(step);
  });
}

// Resolves once `test()` is true, polling once per slice. Used to wait on the
// shader links, which finish on their own schedule.
export function waitUntil(test) {
  return new Promise((resolve, reject) => {
    const step = () => {
      try { if (test()) { resolve(); return; } } catch (err) { reject(err); return; }
      yieldToBrowser(step);
    };
    yieldToBrowser(step);
  });
}

// Resolves after the browser has painted whatever the DOM currently says. The
// rAF callback runs just *before* that frame is painted, so the task queued
// from inside it is the first thing to run after — one frame of waiting rather
// than the two a double-rAF costs. rAF never fires in a background tab, so a
// timer races it.
export function nextPaint() {
  return new Promise((resolve) => {
    let done = false;
    const fire = () => { if (!done) { done = true; resolve(); } };
    // A hidden document is not going to paint at all, so waiting for it to is
    // pure latency — go straight on and let the tab catch up when it returns.
    if (document.hidden || typeof requestAnimationFrame !== 'function') {
      yieldToBrowser(fire);
      return;
    }
    requestAnimationFrame(() => yieldToBrowser(fire));
    setTimeout(fire, 80);
  });
}

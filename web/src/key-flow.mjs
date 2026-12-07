// SPDX-License-Identifier: BUSL-1.1
import { ARGON2ID } from './recovery-profile.mjs';

export function initKeyFlow(figure) {
  const passes = figure.querySelector('#flow-passes');

  let inView = false;
  function syncVisibility() {
    figure.classList.toggle('flow-visible', inView && !document.hidden);
  }
  new IntersectionObserver(([entry]) => {
    inView = entry.isIntersecting;
    syncVisibility();
  }).observe(figure);
  document.addEventListener('visibilitychange', syncVisibility);

  return {
    reset() {
      delete figure.dataset.stage;
      passes.removeAttribute('style');
    },
    update(stage, fraction) {
      figure.dataset.stage = stage;
      if (stage === 'argon2id') {
        const completed = Math.floor(fraction * ARGON2ID.t);
        passes.style.transform = 'scaleX(' + completed / ARGON2ID.t + ')';
      } else {
        passes.style.transform = stage === 'scrypt' ? 'scaleX(0)' : 'scaleX(1)';
      }
    },
  };
}

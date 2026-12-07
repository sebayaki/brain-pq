// SPDX-License-Identifier: BUSL-1.1
import { ARGON2ID, ARGON2ID_MIB } from './recovery-profile.mjs';

export function initKeyFlow(figure) {
  const replay = figure.querySelector('#flow-replay');
  const passes = figure.querySelector('#flow-passes');
  const label = figure.querySelector('#flow-pass-label');
  const settings = label.textContent;

  function play() {
    figure.classList.remove('illustrating');
    // Restart the one-shot sequence, including when Replay is pressed mid-animation.
    figure.getBoundingClientRect();
    figure.classList.add('illustrating');
  }
  replay.addEventListener('click', play);

  // On a phone the figure follows the form. Start the sequence when it comes into view.
  const observer = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) return;
    if (!figure.dataset.stage) play();
    observer.disconnect();
  }, { threshold: 0.4 });
  observer.observe(figure);

  return {
    reset() {
      figure.classList.remove('illustrating');
      delete figure.dataset.stage;
      passes.removeAttribute('style');
      label.textContent = settings;
      replay.disabled = false;
    },
    update(stage, fraction) {
      figure.classList.remove('illustrating');
      figure.dataset.stage = stage;
      replay.disabled = true;
      if (stage === 'argon2id') {
        const completed = Math.floor(fraction * ARGON2ID.t);
        passes.style.transform = 'scaleX(' + completed / ARGON2ID.t + ')';
        label.textContent = `${ARGON2ID_MIB} MiB · ${completed}/${ARGON2ID.t} passes`;
      } else {
        passes.style.transform = stage === 'scrypt' ? 'scaleX(0)' : 'scaleX(1)';
        label.textContent = settings;
      }
    },
  };
}

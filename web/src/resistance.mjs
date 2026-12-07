// SPDX-License-Identifier: BUSL-1.1
export function initResistance(form) {
  const panel = form.querySelector('#resistance');
  const byId = (id) => panel.querySelector('#' + id);
  const verdict = byId('resistance-verdict');
  const advice = byId('resistance-advice');
  const bars = panel.querySelectorAll('.resistance-gauge i');
  const emptyVerdict = verdict.textContent;
  let worker, workerURL, timer, revision = 0;

  function render(result, busy = false) {
    const level = result?.level ?? 0;
    panel.dataset.tone = level === 0 ? 'neutral' : level <= 2 ? 'low' : level === 3 ? 'middle' : 'high';
    bars.forEach((bar, index) => bar.classList.toggle('on', index < level));
    const title = result?.verdict ?? emptyVerdict;
    if (verdict.textContent !== title) verdict.textContent = title;
    advice.textContent = result?.advice ?? '';
    byId('guesswork-value').textContent = result?.bits == null ? '—' : result.bits.toFixed(1) + ' bits';
    byId('guess-time').textContent = result?.duration ?? '—';
    const credit = byId('email-credit');
    credit.hidden = !(result?.emailBits > 0);
    credit.textContent = credit.hidden ? '' : 'Includes +' + result.emailBits.toFixed(1) + ' bits assuming a private email.';
    byId('estimate-email').textContent = result?.emailNote ?? '';
    if (busy) panel.setAttribute('aria-busy', 'true');
    else panel.removeAttribute('aria-busy');
  }

  function stop() {
    worker?.terminate();
    worker = undefined;
    if (workerURL) URL.revokeObjectURL(workerURL);
    workerURL = undefined;
  }

  function unavailable() {
    stop();
    render({ level: 0, verdict: 'Estimate unavailable', advice: 'Use independently generated words or a password manager.' });
  }

  function update() {
    clearTimeout(timer);
    const id = ++revision;
    if (!form.elements.passphrase.value) {
      stop();
      render(null);
      panel.querySelector('details').open = false;
      return;
    }
    if (!panel.hasAttribute('aria-busy')) {
      render({ verdict: 'Checking your phrase…' }, true);
    }
    timer = setTimeout(() => {
      try {
        if (!worker) {
          const source = document.getElementById('strength-worker').textContent;
          workerURL = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
          worker = new Worker(workerURL);
          const active = worker;
          worker.onmessage = ({ data }) => {
            if (worker === active && data.id === revision) render(data.result);
          };
          worker.onerror = () => { if (worker === active) unavailable(); };
        }
        worker.postMessage({ id, pass: form.elements.passphrase.value, email: form.elements.email.value,
          privateEmail: form.elements['private-email'].checked });
      } catch { unavailable(); }
    }, 160);
  }
  form.addEventListener('input', update);
  return update;
}

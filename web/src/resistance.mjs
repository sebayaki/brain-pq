// SPDX-License-Identifier: BUSL-1.1
export function initResistance(form) {
  const panel = form.querySelector('#resistance');
  const byId = (id) => panel.querySelector('#' + id);
  const verdict = byId('resistance-verdict');
  const advice = byId('resistance-advice');
  const metrics = byId('resistance-metrics');
  const bars = panel.querySelectorAll('.resistance-gauge i');
  let worker, workerURL, timer, revision = 0;

  function render(result) {
    const level = result?.level ?? 0;
    panel.dataset.tone = level === 0 ? 'neutral' : level <= 2 ? 'low' : level === 3 ? 'middle' : 'high';
    bars.forEach((bar, index) => bar.classList.toggle('on', index < level));
    const title = result?.verdict ?? '';
    if (verdict.textContent !== title) verdict.textContent = title;
    advice.textContent = result?.advice ?? '';
    metrics.hidden = result?.bits == null;
    byId('guesswork-value').textContent = metrics.hidden ? '' :
      result.bits.toFixed(1) + ' bits';
    byId('guess-time').textContent = result?.duration ?? '';
    const credit = byId('email-credit');
    credit.hidden = !(result?.emailBits > 0);
    credit.textContent = credit.hidden ? '' : 'Includes +' + result.emailBits.toFixed(1) + ' bits assuming a private email.';
    byId('estimate-email').textContent = result?.emailNote ?? '';
    panel.removeAttribute('aria-busy');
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
    panel.hidden = !form.elements.passphrase.value;
    if (panel.hidden) {
      stop();
      render(null);
      panel.querySelector('details').open = false;
      return;
    }
    render({ level: 0, verdict: 'Checking your phrase…' });
    panel.setAttribute('aria-busy', 'true');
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

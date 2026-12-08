// SPDX-License-Identifier: MIT
export function initResistance(form) {
  const panel = form.querySelector('#resistance');
  const warning = form.querySelector('#weak-warning');
  const byId = (id) => panel.querySelector('#' + id);
  const verdict = byId('resistance-verdict');
  const advice = byId('resistance-advice');
  const bars = panel.querySelectorAll('.resistance-gauge i');
  const emptyVerdict = verdict.textContent;
  let worker, workerURL, timer, pending, revision = 0;

  function render(result, busy = false) {
    const level = result?.level ?? 0;
    panel.dataset.tone = result?.tone ?? 'neutral';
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

  // Show the estimate for the inputs as they are now. A submit that waited for it continues,
  // unless the estimate is low: then the warning is shown instead.
  function settle(result) {
    render(result);
    const proceed = pending;
    pending = undefined;
    if (!proceed) return;
    warning.hidden = result?.tone !== 'low';
    if (warning.hidden) proceed();
  }

  function stop() {
    worker?.terminate();
    worker = undefined;
    if (workerURL) URL.revokeObjectURL(workerURL);
    workerURL = undefined;
  }

  function unavailable() {
    stop();
    settle({ level: 0, verdict: 'Estimate unavailable', advice: 'For a new vault, choose a longer passphrase by adding more independently generated words.' });
  }

  function estimate(delay) {
    clearTimeout(timer);
    const id = ++revision;
    if (!form.elements.passphrase.value) {
      stop();
      settle(null);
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
            if (worker === active && data.id === revision) settle(data.result);
          };
          worker.onerror = () => { if (worker === active) unavailable(); };
        }
        worker.postMessage({ id, pass: form.elements.passphrase.value, email: form.elements.email.value,
          privateEmail: form.elements['private-email'].checked });
      } catch { unavailable(); }
    }, delay);
  }

  // Any change to the inputs withdraws the warning and a submit that still waits for its estimate.
  function update() {
    pending = undefined;
    warning.hidden = true;
    estimate(160);
  }

  // Run proceed once the inputs, as they are now, have an estimate that is not low.
  function confirmStrength(proceed) {
    pending = proceed;
    estimate(0);
  }
  form.addEventListener('input', update);
  return { update, confirmStrength };
}

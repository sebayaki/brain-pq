// SPDX-License-Identifier: BUSL-1.1
import { initWorkspace } from './workspace.mjs';
import { icon } from './icons.mjs';
import { estimateInput } from './strength.mjs';

const $ = (id) => document.getElementById(id);
for (const el of document.querySelectorAll('i[data-icon]')) el.innerHTML = icon(el.dataset.icon);
const names = { keys: 'Key generation', vault: 'Vault', assets: 'Assets', withdraw: 'Withdraw' };
const form = $('key-form'),
  output = $('key-output'),
  pass = $('passphrase'),
  email = $('email');
let workerURL = null,
  worker = null,
  keys = null,
  seq = 0,
  signing = null,
  notifyTimer;
const workspace = initWorkspace({
  root: $('workspace-page'),
  getKeys: () => keys,
  signDigest,
  setPage,
  notify,
  onWalletChange(address) {
    $('connect').querySelector('span').textContent = address
      ? address.slice(0, 6) + '…' + address.slice(-4)
      : 'Connect wallet';
    $('connect').title = address || 'Connect an Ethereum account to pay gas';
  },
});
function notify(message) {
  const toast = $('toast');
  clearTimeout(notifyTimer);
  toast.textContent = message;
  toast.hidden = false;
  notifyTimer = setTimeout(() => {
    toast.hidden = true;
  }, 5600);
}
function route() {
  const name = location.hash.slice(1);
  const page = Object.hasOwn(names, name) ? name : 'keys';
  document.title = names[page] + ' · BrainPQ';
  $('current-page').textContent = names[page];
  $('keys-page').hidden = page !== 'keys';
  $('workspace-page').hidden = page === 'keys';
  for (const el of document.querySelectorAll('[data-page]')) {
    if (el.dataset.page === page) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  }
  workspace.render(page);
}
function setPage(page) {
  location.hash = page;
}
window.addEventListener('hashchange', () => {
  route();
  $('main').focus({ preventScroll: true });
  window.scrollTo(0, 0);
});
route();
function updateEstimate() {
  const meter = estimateInput(pass.value, email.value, $('private-email').checked);
  document
    .querySelectorAll('.strength-bars b')
    .forEach((el, i) => el.classList.toggle('on', i < meter.level));
  $('strength-text').textContent = meter.text;
}
form.addEventListener('input', updateEstimate);
function setVisible(visible) {
  pass.type = visible ? 'text' : 'password';
  $('reveal').setAttribute('aria-label', visible ? 'Hide passphrase' : 'Show passphrase');
  $('reveal').setAttribute('aria-pressed', visible);
  $('reveal').innerHTML = icon(visible ? 'eyeOff' : 'eye', 17);
}
$('reveal').addEventListener('click', () => setVisible(pass.type === 'password'));
function lock() {
  worker?.terminate();
  worker = null;
  if (workerURL) URL.revokeObjectURL(workerURL);
  workerURL = null;
  if (signing) {
    signing.reject(new Error('The key session was locked.'));
    signing = null;
  }
  keys = null;
  form.reset();
  setVisible(false);
  updateEstimate();
  output.replaceChildren();
  output.hidden = true;
  form.hidden = false;
  workspace.keysChanged();
}
function showProgress(stage = 'stretch', fraction = 0) {
  const label =
    stage === 'stretch'
      ? 'Stretching passphrase'
      : stage === 'slh'
        ? 'Deriving hash-based key'
        : 'Deriving lattice-based key';
  const percent = stage === 'stretch' ? Math.floor(fraction * 82) : stage === 'slh' ? 83 : 98;
  const progress = output.querySelector('progress');
  progress.value = percent;
  const current = output.querySelector('[data-stage]');
  if (current.textContent !== label) current.textContent = label;
}
function success() {
  output.innerHTML =
    '<div class="key-result"><span class="ready-mark">' +
    icon('shield', 23) +
    '</span><h3>Keys ready</h3><p>Both signers are available on this device. The fingerprints below identify their public keys.</p><div class="key-row"><span class="key-kind">SLH-DSA commitment</span><code></code></div><div class="key-row"><span class="key-kind">ML-DSA commitment</span><code></code></div><div class="result-actions"><a class="primary" href="#vault">Open vault ' +
    icon('arrow', 16) +
    '</a><button class="secondary" data-lock>Lock keys</button></div></div>';
  const codes = output.querySelectorAll('code');
  codes[0].textContent = keys.slhKeyHash;
  codes[1].textContent = keys.mlKeyHash;
  workspace.keysChanged();
}
output.addEventListener('click', (e) => {
  if (e.target.closest('[data-lock]')) {
    lock();
    pass.focus();
  }
});
function signDigest(digest) {
  if (!worker || !keys || signing)
    return Promise.reject(new Error('An unlocked, idle key session is required.'));
  return new Promise((resolve, reject) => {
    const id = ++seq;
    signing = { id, resolve, reject };
    try {
      worker.postMessage({ type: 'sign', id, digest });
    } catch (e) {
      signing = null;
      reject(e);
    }
  });
}
function startWorker() {
  workerURL = URL.createObjectURL(
    new Blob([$('key-worker').textContent], { type: 'text/javascript' }),
  );
  return new Worker(workerURL);
}
form.addEventListener('submit', (e) => {
  e.preventDefault();
  if (worker) return;
  if (!pass.value) return pass.reportValidity();
  try {
    const active = startWorker();
    worker = active;
    active.onmessage = ({ data }) => {
      if (active !== worker) return;
      if (signing && data.id === signing.id) {
        const { resolve, reject } = signing;
        signing = null;
        if (data.type === 'signed')
          resolve({ slhSignature: data.slhSignature, mlSignature: data.mlSignature });
        else reject(new Error(data.message || 'Signing failed.'));
      } else if (data.type === 'progress') showProgress(data.stage, data.fraction);
      else if (data.type === 'derived') {
        const { slhKey, mlKey, slhKeyHash, mlKeyHash } = data;
        keys = { slhKey, mlKey, slhKeyHash, mlKeyHash };
        success();
      } else if (data.type === 'error') {
        lock();
        notify(data.message);
      }
    };
    active.onerror = () => {
      if (active === worker) {
        lock();
        notify('The signing worker stopped. Re-enter your inputs to retry.');
      }
    };
    output.innerHTML =
      '<div class="key-result"><h3>Deriving keys</h3><p data-stage>Stretching passphrase</p><progress max="100" value="0" aria-label="Key derivation progress"></progress><div class="result-actions"><button data-lock class="secondary">Cancel</button></div></div>';
    output.hidden = false;
    form.hidden = true;
    active.postMessage({ type: 'derive', id: ++seq, passphrase: pass.value, email: email.value });
    form.reset();
    setVisible(false);
    updateEstimate();
  } catch (err) {
    lock();
    notify(err.message);
  }
});
window.addEventListener('pagehide', lock);
$('connect').addEventListener('click', async () => {
  const btn = $('connect');
  btn.disabled = true;
  try {
    await workspace.connectWallet();
  } catch (err) {
    notify(err.message);
  } finally {
    btn.disabled = false;
  }
});
const guide = $('guide');
$('guide-close').addEventListener('click', () => guide.close());
guide.addEventListener('click', (e) => {
  if (e.target === guide) guide.close();
});
document.addEventListener('click', (e) => {
  const action = e.target.closest('[data-action]')?.dataset.action;
  if (action === 'guide') guide.showModal();
  if (action === 'download') {
    // Rebuild only from immutable distribution assets. Never serialize a live form or signing state.
    const template = new TextDecoder().decode(
      Uint8Array.from(atob($('offline-template').textContent), (c) => c.charCodeAt(0)),
    );
    const parts = {
      TEMPLATE: $('offline-template').textContent,
      MARK: document.querySelector('.brand img').getAttribute('src'),
      CORE: document.querySelector('.core-img').getAttribute('src'),
      STYLES: document.querySelector('head style').textContent,
      WORKER: $('key-worker').textContent,
      APP: $('application').textContent,
      NOTICES: document
        .querySelector('.license-notes')
        .textContent.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]),
    };
    const bytes = template.replace(/\{\{([A-Z]+)\}\}/g, (_, name) => parts[name]);
    const url = URL.createObjectURL(new Blob([bytes], { type: 'text/html;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'brainpq.html';
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
});

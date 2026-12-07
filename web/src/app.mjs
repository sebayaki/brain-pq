// SPDX-License-Identifier: BUSL-1.1
import { initWorkspace } from './workspace.mjs';
import { NETWORK } from './network.mjs';
import { checkedAddress, OFFICIAL_DEPLOYMENT } from './chain.mjs';
import { icon } from './icons.mjs';
import { estimateInput } from './strength.mjs';

const $ = (id) => document.getElementById(id);
for (const el of document.querySelectorAll('i[data-icon]')) el.innerHTML = icon(el.dataset.icon);
const form = $('key-form'),
  output = $('key-output'),
  pass = $('passphrase'),
  email = $('email');
let workerURL = null,
  worker = null,
  keys = null,
  seq = 0,
  signing = null,
  notifyTimer,
  expectedAddress = '';
const workspace = initWorkspace({
  root: $('workspace-page'),
  getKeys: () => keys,
  signDigest,
  notify,
  onExit: () => goHome(),
  onUnlock(address) {
    goHome();
    expectedAddress = address;
    pass.focus();
  },
});
const networkLabel = NETWORK.name + (NETWORK.testnet ? ' testnet' : '');
for (const label of document.querySelectorAll('[data-network]')) label.textContent = networkLabel;
const currency = NETWORK.testnet ? NETWORK.name + ' ETH' : 'ETH';
$('factory-status').textContent = OFFICIAL_DEPLOYMENT
  ? `Creation on ${NETWORK.name} costs 0.01 ${currency} plus network gas.`
  : `This build supports offline key recovery and address monitoring on ${NETWORK.name}. Vault creation requires a verified factory deployment.`;
function notify(message) {
  const toast = $('toast');
  clearTimeout(notifyTimer);
  toast.textContent = message;
  toast.hidden = false;
  notifyTimer = setTimeout(() => {
    toast.hidden = true;
  }, 5600);
}
function entryError(message = '') {
  $('entry-error').textContent = message;
  $('entry-error').hidden = !message;
  if (!message) $('watch-address').removeAttribute('aria-invalid');
}
function selectMethod(watch) {
  entryError();
  if (watch) expectedAddress = '';
  for (const [tab, selected] of [
    [$('owner-tab'), !watch],
    [$('watch-tab'), watch],
  ]) {
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
  }
  $('owner-panel').hidden = watch;
  $('watch-panel').hidden = !watch;
  $('saved').hidden = !workspace.hasSaved();
}
for (const [tab, watch] of [
  [$('owner-tab'), false],
  [$('watch-tab'), true],
]) {
  tab.addEventListener('click', () => {
    if (watch) lock();
    selectMethod(watch);
  });
  tab.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? false : event.key === 'End' ? true : !watch;
    const button = $(next ? 'watch-tab' : 'owner-tab');
    button.click();
    button.focus();
  });
}
function showVault(open) {
  entryError();
  open();
  $('home').hidden = true;
  $('workspace-page').hidden = false;
  document.title = 'Vault · BrainPQ';
  if (!history.state?.vault) history.pushState({ vault: true }, '', location.href);
  $('workspace-page').querySelector('h1')?.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}
function home() {
  workspace.close();
  lock();
  expectedAddress = '';
  $('watch-form').reset();
  selectMethod(false);
  $('workspace-page').hidden = true;
  $('home').hidden = false;
  document.title = 'BrainPQ · Post-quantum vault';
}
function goHome() {
  home();
  if (history.state?.vault) history.back();
  $('main').focus({ preventScroll: true });
  window.scrollTo(0, 0);
}
$('brand-home').addEventListener('click', goHome);
window.addEventListener('popstate', () => {
  if (!$('workspace-page').hidden) {
    home();
    $('main').focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
  // Browser Forward cannot restore an unlocked key session.
  if (history.state?.vault) history.replaceState(null, '', location.href);
});
$('watch-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const field = $('watch-address');
  try {
    const address = checkedAddress(field.value.trim());
    showVault(() => workspace.openWatch(address));
  } catch (error) {
    entryError(error.message);
    field.setAttribute('aria-invalid', 'true');
    field.focus();
  }
});
$('watch-address').addEventListener('input', () => entryError());
$('saved').addEventListener('click', () => {
  if (workspace.hasSaved()) showVault(() => workspace.openSaved());
});
selectMethod(false);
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
  output.hidden = true;
  form.hidden = false;
}
function showProgress(stage, fraction = 0) {
  const labels = {
    scrypt: 'Stretching passphrase with scrypt',
    argon2id: 'Argon2id · 512 MiB · 16 passes',
    slh: 'Deriving hash-based key',
    ml: 'Deriving lattice-based key',
  };
  const label = labels[stage];
  const current = $('progress-stage');
  if (current.textContent !== label) current.textContent = label;
  const progress = output.querySelector('progress');
  progress.setAttribute('aria-label', label);
  if (stage === 'scrypt' || stage === 'argon2id') progress.value = Math.floor(fraction * 100);
  else progress.removeAttribute('value');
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
function restoreEntry(message) {
  if ($('home').hidden) goHome();
  else lock();
  entryError(message);
  pass.focus();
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
  const profile = $('original-profile').checked ? 'v1' : 'v2';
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
        keys = { slhKey, mlKey, slhKeyHash, mlKeyHash, profile };
        showVault(() => workspace.openKeys(expectedAddress));
      } else if (data.type === 'error') {
        restoreEntry(data.message);
      }
    };
    active.onerror = () => {
      if (active === worker) {
        restoreEntry('Key recovery stopped. Re-enter your inputs to try again.');
      }
    };
    entryError();
    output.hidden = false;
    form.hidden = true;
    showProgress('scrypt');
    output.querySelector('h3').focus({ preventScroll: true });
    active.postMessage({
      type: 'derive',
      id: ++seq,
      passphrase: pass.value,
      email: email.value,
      profile,
    });
    form.reset();
    setVisible(false);
    updateEstimate();
  } catch (err) {
    restoreEntry(err.message);
  }
});
window.addEventListener('pagehide', home);
const guide = $('guide');
$('guide-close').addEventListener('click', () => guide.close());
guide.addEventListener('click', (e) => {
  if (e.target === guide) {
    const r = guide.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
      guide.close();
  }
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
      DIAGRAM: $('signature-diagram').getAttribute('src'),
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

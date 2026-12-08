// SPDX-License-Identifier: MIT
import { initDonation } from './donation.mjs';
import { initWorkspace } from './workspace.mjs';
import { bindNetworkPickers, networkMark, networkPicker } from './network-picker.mjs';
import { checkedAddress } from './chain.mjs';
import { icon } from './icons.mjs';
import './key-derivation-progress.mjs';
import { initKeyFlow } from './key-flow.mjs';
import { initResistance } from './resistance.mjs';

const $ = (id) => document.getElementById(id);
for (const el of document.querySelectorAll('i[data-icon]')) el.innerHTML = icon(el.dataset.icon);
const form = $('key-form'),
  output = $('key-output'),
  pass = $('passphrase'),
  email = $('email');
const ownerIntent = $('owner-intent').textContent;
const deriveLabel = $('derive-label').textContent;
const flow = initKeyFlow($('key-flow'));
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
  verifyRecovery,
  notify,
  onNetwork: renderNetwork,
  onExit: () => goHome(),
  onUnlock(address) {
    goHome();
    setUnlockTarget(address);
    pass.focus();
  },
  onWatchEntry(address) {
    goHome(true, address);
  },
});
function renderNetwork(network) {
  const name = network.name + (network.testnet ? ' testnet' : '');
  for (const label of document.querySelectorAll('[data-network]')) label.textContent = name;
  $('network-mark').innerHTML = networkMark(network);
  $('watch-network').innerHTML = networkPicker(network);
  $('saved').hidden = !workspace.hasSaved();
}
renderNetwork(workspace.network);
bindNetworkPickers(workspace.changeNetwork);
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
function setUnlockTarget(address) {
  expectedAddress = address;
  $('weak-new-vault').hidden = Boolean(address);
  $('derive-label').textContent = address ? 'Unlock vault' : deriveLabel;
  $('owner-intent').textContent = address
    ? `Enter the original passphrase for ${address.slice(0, 6)}…${address.slice(-4)} and the same email salt, if used.`
    : ownerIntent;
}
function selectMethod(watch) {
  entryError();
  if (watch) setUnlockTarget('');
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
function home(watch = false, address = '') {
  workspace.close();
  lock();
  setUnlockTarget('');
  $('watch-address').value = address;
  selectMethod(watch);
  $('workspace-page').hidden = true;
  $('home').hidden = false;
  document.title = 'BrainPQ · Post-quantum vault';
}
function goHome(watch = false, address = '') {
  home(watch, address);
  if (history.state?.vault) history.back();
  if (watch) {
    $('watch-address').focus();
  } else {
    $('main').focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
}
$('brand-home').addEventListener('click', () => goHome());
window.addEventListener('popstate', () => {
  if (!$('workspace-page').hidden) {
    const watch = !$('watch-panel').hidden;
    home(watch, watch ? $('watch-address').value : '');
    $(watch ? 'watch-address' : 'passphrase').focus();
  }
  // Browser Forward cannot restore an unlocked key session.
  if (history.state?.vault) history.replaceState(null, '', location.href);
});
$('watch-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const field = $('watch-address');
  try {
    checkedAddress(field.value.trim());
  } catch {
    entryError('Enter a valid vault address starting with 0x.');
    field.setAttribute('aria-invalid', 'true');
    field.focus();
    return;
  }
  showVault(() => workspace.openWatch(field.value));
});
$('watch-address').addEventListener('input', () => entryError());
$('saved').addEventListener('click', () => {
  if (workspace.hasSaved()) showVault(() => workspace.openSaved());
});
selectMethod(false);
const resistance = initResistance(form);
function setVisible(visible) {
  pass.type = visible ? 'text' : 'password';
  $('reveal').setAttribute('aria-label', visible ? 'Hide passphrase' : 'Show passphrase');
  $('reveal').setAttribute('aria-pressed', visible);
  $('reveal').innerHTML = icon(visible ? 'eyeOff' : 'eye', 17);
}
$('reveal').addEventListener('click', () => setVisible(pass.type === 'password'));
function lock() {
  flow.reset();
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
  resistance.update();
  output.hidden = true;
  form.hidden = false;
}
function showProgress(stage, fraction = 0) {
  flow.update(stage, fraction);
  output.querySelector('key-derivation-progress').update(stage, fraction);
}
output.addEventListener('click', (e) => {
  if (e.target.closest('[data-lock]')) {
    lock();
    pass.focus();
  }
});
function signDigest(digest, onStage) {
  if (!worker || !keys || signing)
    return Promise.reject(new Error('An unlocked, idle key session is required.'));
  return new Promise((resolve, reject) => {
    const id = ++seq;
    signing = { id, resolve, reject, onStage };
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
  workerURL ??= URL.createObjectURL(
    new Blob([$('key-worker').textContent], { type: 'text/javascript' }),
  );
  return new Worker(workerURL);
}
// Re-derive in a disposable worker so a typo cannot replace the unlocked signing keys.
async function verifyRecovery(passphrase, email, signal, onProgress) {
  signal.throwIfAborted();
  const check = startWorker();
  let cancel;
  try {
    return await new Promise((resolve, reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener('abort', cancel, { once: true });
      check.onmessage = ({ data }) => {
        if (signal.aborted) return;
        if (data.type === 'progress') onProgress(data.stage, data.fraction);
        else if (data.type === 'derived') {
          resolve({ slhKeyHash: data.slhKeyHash, mlKeyHash: data.mlKeyHash, mlKey: data.mlKey });
        } else if (data.type === 'error') {
          reject(new Error(data.message));
        }
      };
      check.onerror = () => reject(new Error('Recovery check stopped. Re-enter your inputs to try again.'));
      check.postMessage({ type: 'derive', passphrase, email });
    });
  } finally {
    signal.removeEventListener('abort', cancel);
    check.terminate();
  }
}
function derive() {
  if (worker || !pass.value) return;
  try {
    const active = startWorker();
    worker = active;
    active.onmessage = ({ data }) => {
      if (active !== worker) return;
      if (signing && data.id === signing.id) {
        if (data.type === 'signing-stage') {
          signing.onStage?.(data.stage);
          return;
        }
        const { resolve, reject } = signing;
        signing = null;
        if (data.type === 'signed')
          resolve({ slhSignature: data.slhSignature, mlSignature: data.mlSignature });
        else reject(new Error(data.message || 'Signing failed.'));
      } else if (data.type === 'progress') showProgress(data.stage, data.fraction);
      else if (data.type === 'derived') {
        const { slhKey, mlKey, slhKeyHash, mlKeyHash } = data;
        keys = { slhKey, mlKey, slhKeyHash, mlKeyHash };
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
    active.postMessage({ type: 'derive', id: ++seq, passphrase: pass.value, email: email.value });
    form.reset();
    setVisible(false);
    resistance.update();
  } catch (err) {
    restoreEntry(err.message);
  }
}
form.addEventListener('submit', (e) => {
  e.preventDefault();
  if (worker) return;
  if (!pass.value) return pass.reportValidity();
  resistance.confirmStrength(derive);
});
$('accept-weak').addEventListener('click', derive);
window.addEventListener('pagehide', () => home());
for (const dialog of document.querySelectorAll('.info-dialog')) {
  dialog.querySelector('[data-dismiss]').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (e) => {
    if (e.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
      dialog.close();
  });
}
initDonation($('donate'));
document.addEventListener('click', (e) => {
  const action = e.target.closest('[data-action]')?.dataset.action;
  if (action === 'guide' || action === 'terms' || action === 'donate') $(action).showModal();
  if (action === 'download') {
    // Rebuild only from immutable distribution assets. Never serialize a live form or signing state.
    const template = new TextDecoder().decode(
      Uint8Array.from(atob($('offline-template').textContent), (c) => c.charCodeAt(0)),
    );
    const parts = {
      TEMPLATE: $('offline-template').textContent,
      MARK: document.querySelector('.brand img').getAttribute('src'),
      STYLES: $('styles').textContent,
      WORKER: $('key-worker').textContent,
      ESTIMATOR: $('strength-worker').textContent,
      APP: $('application').textContent,
      NOTICES: document
        .querySelector('.license-notes')
        .textContent.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]),
    };
    const bytes = template.replace(/\{\{([A-Z]+)\}\}/g, (_, name) => parts[name]);
    const url = URL.createObjectURL(new Blob([bytes], { type: 'text/html;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `brainpq-${document.querySelector('.release-version').textContent.trim()}.html`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
});

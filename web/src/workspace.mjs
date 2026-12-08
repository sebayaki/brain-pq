// SPDX-License-Identifier: MIT
import { mlKeyCommitment } from './prepared-ml-key.mjs';
import { formatUnits, keccak256 } from 'viem';
import {
  NotBrainPQVaultError,
  DeploymentUnavailableError,
  lookupOwnerVault,
  checkedAddress,
  withdrawalConfirmationError,
  createVault,
  inspectVault,
  makeSignedWithdrawal,
  predictVault,
  publicClient,
  submitWithdrawal,
} from './chain.mjs';
import {
  indexedHoldings,
  manualAsset,
  nextHistoryRange,
  readAsset,
  scanReceived,
} from './assets.mjs';
import { readBalances } from './balances.mjs';
import { DEFAULT_NETWORK, NETWORKS, networkFor } from './network.mjs';
import { deploymentFor } from './deployments.mjs';
import { searchVaults } from './vault-search.mjs';
import {
  connectWallet,
  createWalletDiscovery,
  ensureWalletNetwork,
  walletErrorMessage,
  withWalletStatus,
} from './wallets.mjs';
import { chooseWallet } from './wallet-picker.mjs';
import { authorizeTransferRequest, prepareTransferRequest } from './transfer-request.mjs';
import { panelMarkup } from './panels.mjs';

const storageKey = (id) => id === 1 ? 'brainpq.mainnet.watch.v1' : `brainpq.${id}.watch.v1`;
const entry = (address, startBlock = '') => ({
  address,
  assets: [],
  before: null,
  head: null,
  startBlock,
});
const assetId = (a) => [a.kind, a.contract?.toLowerCase(), a.tokenId].join('/');
function mergeAssets(existing, incoming) {
  return [...new Map([...existing, ...incoming].map((a) => [assetId(a), a])).values()];
}
function readWatch(network) {
  const list = [];
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey(network.id)));
    for (const item of saved?.list ?? []) {
      try {
        const address = checkedAddress(item.address);
        if (list.some((w) => w.address === address)) continue;
        const record = entry(address);
        for (const prop of ['head', 'before', 'startBlock']) {
          if (typeof item[prop] === 'string' && /^\d{1,25}$/.test(item[prop]))
            record[prop] = item[prop];
        }
        if (record.head === null || record.before === null) record.head = record.before = null;
        for (const a of item.assets ?? []) {
          try {
            record.assets = mergeAssets(record.assets, [
              manualAsset(a.kind, a.contract, a.tokenId, network.id),
            ]);
          } catch {
            /* Keep the address and its other holdings when a cached token is invalid. */
          }
        }
        list.push(record);
      } catch {
        /* Skip unsupported saved entries. */
      }
    }
    return {
      list,
      active: list.find((w) => w.address === saved?.active)?.address ?? list[0]?.address,
    };
  } catch {
    return { list, active: list[0]?.address };
  }
}
function connectionMessage(network) {
  if (navigator.onLine === false) return "You're offline. Reconnect to update your portfolio.";
  return `We couldn't reach ${network.name}. Check your connection and try again.`;
}
export function errorText(err, context = '', network = DEFAULT_NETWORK) {
  const summary = String(err?.shortMessage || err?.message || '');
  let causes = '';
  for (let cause = err, depth = 0; cause && depth < 8; cause = cause.cause, depth++) {
    causes +=
      ' ' +
      [cause.name, cause.shortMessage, cause.details, cause.message].filter(Boolean).join(' ');
    if (cause.code === 4001)
      return 'You closed the wallet request. You can try again when you’re ready.';
  }
  if (/user rejected|user denied/i.test(causes))
    return 'You closed the wallet request. You can try again when you’re ready.';
  if (/insufficient funds|exceeds the balance of the account/i.test(causes))
    return `Add ${network.nativeCurrency.symbol} on ${network.name} to the wallet paying gas, then try again.`;
  if (/amount exceeds the available balance/i.test(causes))
    return 'Check the available balance and enter a smaller amount.';
  if (
    /returned no data|contractfunctionreverted|execution reverted|reverted with|contract call reverted/i.test(
      causes,
    )
  ) {
    return context === 'asset'
      ? `Check the contract address, token standard and any item ID on ${network.name}, then try again.`
      : 'The contract rejected this transaction. Check the asset and recipient, then prepare a fresh request.';
  }
  if (/chain.*mismatch|chain.*disconnected|unrecognized chain/i.test(causes))
    return `Switch your wallet to ${network.name} and try again.`;
  if (
    /httprequesterror|http request|failed to fetch|network error|timeout|timed out|network request|socket|rate limit|limit exceeded/i.test(
      causes,
    )
  )
    return connectionMessage(network);
  if (err?.shortMessage)
    return context === 'asset'
      ? `We couldn’t read that token. Check the address and standard on ${network.name}.`
      : 'The request could not finish. Review the details and try again.';
  return summary.slice(0, 240) || 'The action could not finish. Please try again.';
}
function mergeBalances(previous, incoming) {
  const old = new Map((previous || []).map((row) => [assetId(row), row]));
  return mergeAssets(
    previous || [],
    incoming.map((row) => {
      const last = old.get(assetId(row));
      return row.balance == null && last?.balance != null ? { ...last, stale: true } : row;
    }),
  );
}
function updateBalanceWarning(s) {
  s.balanceWarning = s.rows?.some((row) => row.stale || row.balance == null)
    ? 'Some balances could not be updated. Retry to check them again.'
    : '';
}
const sameKeys = (keys, other) =>
  !!keys && !!other && keys.slhKeyHash === other.slhKeyHash && keys.mlKeyHash === other.mlKeyHash;
const blankAsset = () => ({ kind: 1, contract: '', id: '' });

export function initWorkspace({ root, getKeys, signDigest, verifyRecovery, notify, onExit, onUnlock, onWatchEntry, onNetwork }) {
  let network = DEFAULT_NETWORK;
  try { network = networkFor(Number(localStorage.getItem('brainpq.network'))); } catch { /* First visit. */ }
  let saved = readWatch(network);
  let chosenProvider, switching = false;
  let session = null,
    version = 0,
    transacting = false;
  const hasSaved = () => !!saved.list.length;
  function persist() {
    try {
      localStorage.setItem(storageKey(network.id), JSON.stringify(saved));
    } catch {
      notify?.('Browser storage is unavailable. Your watchlist will last for this session.');
    }
  }
  function remember(address, start = '') {
    let record = saved.list.find((w) => w.address === address);
    if (!record) {
      record = entry(address, start);
      saved.list.push(record);
    }
    if (!record.startBlock && start) record.startBlock = start;
    saved.active = address;
    persist();
    return record;
  }
  function forget(address) {
    if (!saved.list.some((item) => item.address === address)) return;
    saved.list = saved.list.filter((item) => item.address !== address);
    if (saved.active === address) saved.active = saved.list[0]?.address;
    persist();
  }
  function close() {
    clearTimeout(session?.copyTimer);
    session?.lookup?.abort();
    session?.search?.abort();
    session?.switchAction?.abort();
    session?.recoveryAction?.abort();
    session?.walletAction?.abort();
    ++version;
    session = null;
    root.removeAttribute('aria-busy');
    root.replaceChildren();
  }
  function start(mode, address) {
    close();
    session = {
      mode, network,
      deployment: deploymentFor(network.id),
      foundChains: [], scanErrors: false, scanning: false,
      address,
      record: null,
      verified: null,
      absent: false,
      mismatch: false,
      expectedAddress: '',
      watchInvalid: false,
      rows: null,
      asset: blankAsset(),
      loading: false,
      connectionError: '',
      balanceWarning: '',
      checkingVerification: false,
      discovery: 'idle',
      dialog: null,
      dialogError: '',
      lookup: null,
      draft: null,
      request: null,
      signed: null,
      sendHash: '',
      receipt: '',
      createHash: '',
      error: '',
      pending: '',
      transferStep: '',
      message: '',
    };
  }
  function draw(focus = '') {
    const s = session;
    if (!s) return;
    const active = root.contains(document.activeElement) ? document.activeElement : null;
    if (!focus && active?.matches('.ws-heading h1')) focus = '.ws-heading h1';
    const field = active?.name;
    const button = active?.dataset.action;
    if (!focus && active?.matches('.chain-trigger')) focus = '.chain-trigger';
    if (!focus && active?.matches('.chain-found')) focus = `.chain-found[data-chain-id="${CSS.escape(active.dataset.chainId)}"]`;
    const selection =
      field && typeof active.selectionStart === 'number'
        ? [active.selectionStart, active.selectionEnd]
        : null;

    root.innerHTML = panelMarkup({ ...s, keys: getKeys(), watch: saved.list });
    const modal = root.querySelector('dialog[data-dialog]');
    if (modal) {
      modal.showModal();
      modal.addEventListener('cancel', (event) => {
        event.preventDefault();
        if (!s.pending || s.dialog === 'recovery') closeDialog(s);
      });
    }
    root.removeAttribute('aria-busy');
    if (s.pending) {
      const checkingRecovery = s.dialog === 'recovery';
      if (!s.transferStep && !s.walletOperation && !checkingRecovery) root.setAttribute('aria-busy', 'true');
      for (const el of root.querySelectorAll('button, input, select')) {
        el.disabled = el.dataset.action !== 'exit' && !(checkingRecovery && el.dataset.action === 'close-dialog');
      }
    }
    const restore = focus
      ? root.querySelector(focus)
      : field
        ? root.querySelector(
            `[name="${CSS.escape(field)}"]${active.type === 'radio' ? ':checked' : ''}`,
          )
        : button
          ? root.querySelector(`[data-action="${CSS.escape(button)}"]`)
          : null;
    if (restore && (!modal || modal.contains(restore))) {
      restore.focus({ preventScroll: !focus || focus === '.ws-heading h1' });
      if (selection && restore.setSelectionRange) restore.setSelectionRange(...selection);
    }
  }
  function updateBackground(s) {
    // Keep active dialogs and transfer forms in place while balances update.
    if (root.querySelector('.chain-trigger[aria-expanded="true"]')) {
      s.deferredDraw = true;
      return;
    }
    if (!s.dialog && !s.draft && !s.request && !s.signed && !s.pending) draw();
  }
  root.addEventListener('chain-menu-closed', () => {
    const s = session;
    if (s?.deferredDraw) {
      s.deferredDraw = false;
      queueMicrotask(() => { if (s === session) updateBackground(s); });
    }
  });
  function closeDialog(s) {
    const opener = s.dialog === 'recovery' ? 'create' : 'open-' + s.dialog;
    if (s.recoveryAction) {
      ++version;
      s.recoveryAction.abort();
      s.recoveryAction = null;
      s.pending = '';
    }
    s.dialog = null;
    s.dialogError = '';
    draw(`[data-action="${opener}"]`);
  }
  async function task(label, fn, focus = '', transferStep = '') {
    const s = session;
    if (!s || s.pending) return;
    // Closing or switching the active account invalidates outstanding action results.
    const token = ++version;
    const current = () => token === version && s === session;
    s.pending = label;
    s.transferStep = transferStep;
    s.message = '';
    s.error = s.dialogError = '';
    draw();
    try {
      await fn(s, current);
    } catch (err) {
      if (current()) s[s.dialog ? 'dialogError' : 'error'] = errorText(err, s.dialog, s.network);
    } finally {
      if (current()) {
        s.pending = '';
        s.transferStep = '';
        s.walletOperation = '';
        draw(s.error || s.dialogError ? '' : focus);
      }
    }
  }
  function report(err) {
    if (!session) return;
    session[session.dialog ? 'dialogError' : 'error'] = errorText(err, session.dialog, session.network);
    draw();
  }
  async function copyAddress(s) {
    if (s.copyPending || (!s.verified && !s.absent) || s.checkingVerification || s.switching) return;
    s.copyPending = true;
    function setCopied(value) {
      s.copied = value;
      const button = root.querySelector('[data-action="copy"]');
      if (!button) return;
      button.dataset.copied = String(value);
      button.title = button.ariaLabel = value ? 'Address copied' : 'Copy address';
    }
    clearTimeout(s.copyTimer);
    try {
      await navigator.clipboard.writeText(s.address);
      if (session !== s) return;
      setCopied(true);
      notify('Address copied.');
      s.copyTimer = setTimeout(() => setCopied(false), 2000);
    } catch {
      if (session !== s) return;
      setCopied(false);
      notify('Clipboard unavailable. Select the address and copy it manually.');
    } finally {
      s.copyPending = false;
    }
  }
  function newTransfer(s) {
    s.draft = null;
    s.request = null;
    s.signed = null;
    s.sendHash = '';
    s.receipt = '';
  }
  async function readTokens(s, assets, current) {
    const client = publicClient(s.network);
    for (let i = 0; i < assets.length && current(); i += 4) {
      const batch = await Promise.all(
        assets.slice(i, i + 4).map(async (asset) => {
          try {
            return await readAsset(client, s.address, asset);
          } catch {
            return { ...asset, balance: null };
          }
        }),
      );
      if (!current()) return;
      s.rows = mergeBalances(s.rows, batch);
      updateBalanceWarning(s);
      updateBackground(s);
    }
  }
  async function discover(s, current, signal) {
    const record = s.record,
      client = publicClient(s.network);
    s.discovery = 'searching';
    updateBackground(s);
    async function accept(found) {
      if (!current() || !found.length) return;
      const present = new Set((s.rows || []).map(assetId));
      const incoming = mergeAssets([], found).filter((a) => !present.has(assetId(a)));
      if (!incoming.length) return;
      record.assets = mergeAssets(record.assets, incoming);
      persist();
      await readTokens(s, incoming, current);
    }
    // An index can enumerate all historical holdings in a few pages. RPC contracts
    // remain authoritative for every displayed balance, even for indexed tokens.
    let indexed = false;
    if (s.network.blockscout) {
      try {
        for await (const page of indexedHoldings(s.address, signal, s.network)) {
          if (!current()) return;
          await accept(page);
        }
        indexed = true;
      } catch {
        /* Continue from the durable log cursor when the index is unavailable. */
      }
    }
    if (!current()) return;
    try {
      const tip = (await client.getBlock({ blockTag: 'finalized' })).number;
      const floor = BigInt(record.startBlock || (s.deployment.fromBlock ?? 0));
      // Supplement the index with recent finalized receipts. Without it, continue older
      // ranges in paced bursts, saving only fully processed ranges.
      while (current()) {
        let ranges = 0;
        while (current() && ranges++ < 4) {
          const range = nextHistoryRange(record, floor, tip);
          if (!range || (indexed && range.older)) {
            s.discovery = 'complete';
            updateBackground(s);
            return;
          }
          let from = range.from;
          const until =
            range.older || range.first ? range.to : from + 1999n < tip ? from + 1999n : tip;
          while (current() && from <= until) {
            const result = await scanReceived(client, s.address, from, until);
            if (!current()) return;
            await accept(result.assets);
            from = result.nextBlock;
          }
          if (!current()) return;
          if (range.first || range.older) record.before = String(range.from);
          if (!range.older) record.head = String(until + 1n);
          persist();
        }
        if (!current()) return;
        s.discovery = indexed ? 'complete' : 'partial';
        updateBackground(s);
        if (indexed) return;
        await new Promise((resolve) => {
          const finish = () => {
            clearTimeout(timer);
            signal.removeEventListener('abort', finish);
            resolve();
          };
          const timer = setTimeout(finish, 15_000);
          signal.addEventListener('abort', finish, { once: true });
        });
        if (document.hidden) return;
      }
    } catch {
      if (current()) {
        s.discovery = indexed ? 'complete' : 'partial';
        updateBackground(s);
      }
    }
  }
  async function check() {
    const s = session;
    if (!s?.address || s.mismatch) return;
    s.lookup?.abort();
    const ctl = new AbortController();
    s.lookup = ctl;
    const current = () => session === s && s.lookup === ctl && !ctl.signal.aborted;
    const client = publicClient(s.network);
    s.connectionError = '';
    s.watchInvalid = false;
    s.loading = true;
    s.discovery = 'idle';
    s.absent = false;
    s.foundChains = s.foundChains.filter(id => id !== s.network.id);
    s.verified = null;
    s.checkingVerification = true;
    updateBackground(s);

    const load = async () => {
      const result = await readBalances(client, s.address, s.network.id);
      if (!current()) return;
      const common = result.balances.map((a) => ({ ...a, kind: a.contract ? 1 : 0, tokenId: '0' }));
      if (common.every((a) => a.balance == null)) throw new Error('Balances unavailable');
      const extras = s.record.assets.filter((a) => !common.some((c) => assetId(c) === assetId(a)));
      s.rows = mergeBalances(s.rows, common);
      updateBalanceWarning(s);
      s.loading = false;
      updateBackground(s);
      await readTokens(s, extras, current);
    };
    try {
      const info = s.mode === 'owner'
        ? (await lookupOwnerVault(client, getKeys(), s.deployment)).vault
        : await inspectVault(client, s.address, s.deployment);
      if (!current()) return;
      if (!info) {
        // lookupOwnerVault has already matched the local prediction against this chain's factory.
        s.absent = true;
      } else if (s.mode === 'owner' && !sameKeys(getKeys(), info)) {
        s.mismatch = true;
        s.verified = null;
      } else {
        s.verified = info;
        if (!s.foundChains.includes(s.network.id)) s.foundChains.push(s.network.id);
        s.record = remember(s.address);
      }
    } catch (err) {
      if (!current()) return;
      s.verified = null;
      if (err instanceof NotBrainPQVaultError && s.mode === 'watch') {
        s.watchInvalid = true;
        forget(s.address);
      } else if (err instanceof DeploymentUnavailableError) {
        if (s.mode === 'watch') { s.watchInvalid = true; forget(s.address); }
        else s.connectionError = err.message;
      } else if (
        err instanceof NotBrainPQVaultError ||
        /differs from the release|vault addresses differ/.test(err.message)
      ) {
        s.connectionError =
          'BrainPQ could not verify the contract against the official deployment. Check the network and try again.';
      } else {
        s.connectionError = navigator.onLine === false
          ? `Reconnect to check this vault on ${network.name}.`
          : `We couldn’t verify this vault on ${network.name}. Check your connection and try again.`;
      }
    }
    s.checkingVerification = false;
    if (!s.verified) {
      if (openDiscoveredVault(s)) return;
      s.loading = false;
      s.dialog = null;
      s.record = null;
      s.rows = null;
      updateBackground(s);
      return;
    }
    updateBackground(s);
    try {
      await load();
    } catch {
      if (!current()) return;
      s.connectionError = connectionMessage(s.network);
      if (s.rows) {
        s.rows = s.rows.map((row) => ({ ...row, stale: row.balance != null }));
        s.connectionError += ' Showing previously checked balances.';
      }
    }
    if (!current()) return;
    s.loading = false;
    updateBackground(s);
    if (!s.connectionError) void discover(s, current, ctl.signal);
  }
  window.addEventListener('online', () => {
    if (session?.connectionError && !session.pending) void check();
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && session?.discovery === 'partial' && !session.pending) void check();
  });
  function openKeys(expectedAddress = '', search = true) {
    const keys = getKeys();
    if (!keys) throw new Error('Unlock your signing keys first.');
    const predicted = predictVault(keys, deploymentFor(network.id));
    start('owner', predicted);
    session.expectedAddress = expectedAddress;
    session.mismatch = !!(
      expectedAddress &&
      predicted &&
      predicted !== checkedAddress(expectedAddress)
    );
    if (
      predicted &&
      !session.mismatch &&
      location.protocol !== 'file:' &&
      navigator.onLine !== false
    ) {
      void check();
      if (search) void findNetworks(session);
    } else draw();
  }
  function openWatch(input, search = true) {
    const address = checkedAddress(input.trim());
    start('watch', address);
    void check();
    if (search) void findNetworks(session);
  }
  async function findNetworks(s) {
    s.search?.abort();
    s.foundChains = s.verified ? [s.network.id] : [];
    const controller = new AbortController();
    s.search = controller;
    s.scanning = true;
    s.scanErrors = false;
    const current = () => s === session && !controller.signal.aborted;
    updateBackground(s);
    await searchVaults({
      networks: NETWORKS.filter(n => n.id !== s.network.id),
      address: s.address, keys: s.mode === 'owner' ? getKeys() : null, signal: controller.signal,
      found(id) {
        if (!current() || s.foundChains.includes(id)) return;
        s.foundChains = [...s.foundChains, id].sort((a, b) => NETWORKS.findIndex(n => n.id === a) - NETWORKS.findIndex(n => n.id === b));
        updateBackground(s);
      },
      unavailable() { if (current()) s.scanErrors = true; },
    });
    if (!current()) return;
    s.scanning = false;
    if (!openDiscoveredVault(s)) updateBackground(s);
  }
  function openDiscoveredVault(s) {
    if (s.verified || s.scanning || s.checkingVerification || s.userSelected || s.switching ||
        s.dialog || s.pending || s.mismatch || !s.foundChains.length) return false;
    const match = s.foundChains.find(id => id !== s.network.id);
    if (!match) return false;
    activateNetwork(networkFor(match), false);
    return true;
  }
  function activateNetwork(next, userSelected = true) {
    const prev = session;
    network = next;
    saved = readWatch(network);
    try { localStorage.setItem('brainpq.network', String(network.id)); } catch { /* Session selection still works. */ }
    onNetwork?.(network);
    if (!prev) return;
    if (prev.mode === 'owner') openKeys(prev.expectedAddress, false);
    else openWatch(prev.address, false);
    session.foundChains = [...prev.foundChains];
    session.userSelected = userSelected;
    draw();
    if (prev.scanning || prev.scanErrors) void findNetworks(session);
  }
  async function changeNetwork(next) {
    const s = session;
    if (next.id === network.id || s?.pending || s?.dialog || transacting || switching) return;
    switching = true;
    const action = new AbortController();
    if (s) { s.switchAction = action; s.switching = true; draw(); }
    try {
      let provider = chosenProvider;
      if (!provider) {
        const registry = createWalletDiscovery();
        try {
          const connected = (await Promise.all(registry.list().map(async ({ provider }) => {
            try {
              const accounts = await provider.request({ method: 'eth_accounts' });
              return accounts?.length ? provider : null;
            } catch { return null; }
          }))).filter(Boolean);
          if (connected.length === 1) provider = connected[0];
          else if (connected.length > 1) {
            const choice = await chooseWallet(registry, { purpose: 'switch', network: next, signal: action.signal });
            if (!choice) return;
            provider = choice.provider;
          }
        } finally { registry.destroy(); }
      }
      if (action.signal.aborted || session !== s) return;
      if (provider) {
        await ensureWalletNetwork(provider, action.signal, next);
        chosenProvider = provider;
      }
      if (!action.signal.aborted && session === s) activateNetwork(next);
    } catch (error) {
      if (!action.signal.aborted) notify(walletErrorMessage(error) || errorText(error, '', next));
    } finally {
      switching = false;
      if (s && session === s) { s.switching = false; s.switchAction = null; draw(); }
    }
  }
  function openSaved() {
    if (hasSaved()) openWatch(saved.active || saved.list[0].address);
  }
  function validSigned(s, pkg) {
    if (s.mode !== 'owner' || !s.verified || s.address !== pkg?.vault || pkg.chainId !== s.network.id)
      throw new Error('Unlock and verify this vault before submitting a transfer.');
    if (
      !sameKeys(s.verified, { slhKeyHash: keccak256(pkg.slhKey), mlKeyHash: mlKeyCommitment(pkg.mlKey) })
    )
      throw new Error('The signatures do not belong to this vault.');
    if (BigInt(pkg.withdrawal.deadline) <= BigInt(Math.floor(Date.now() / 1000)))
      throw new Error('This transfer has expired. Prepare a new request.');
  }
  async function confirmTransfer(s, current) {
    let replacementReason;
    const receipt = await publicClient(s.network).waitForTransactionReceipt({
      hash: s.sendHash,
      signal: s.walletAction?.signal,
      onReplaced: ({ reason }) => { replacementReason = reason; },
    });
    if (!current()) return;
    s.sendHash = receipt.transactionHash;
    const error = withdrawalConfirmationError(receipt, s.signed, replacementReason);
    s.receipt = error ? 'reverted' : 'success';
    if (error) throw new Error(error);
    s.message = 'Transfer confirmed on ' + s.network.name + '.';
    await check();
  }
  async function transact(s, current, create, confirmedKeys) {
    if (transacting) throw new Error('A wallet transaction is already in progress.');
    if (create) {
      if (s.mode !== 'owner' || s.mismatch || !s.absent || s.dialog !== 'recovery')
        throw new Error('Check your vault before creating it.');
      if (!confirmedKeys || predictVault(confirmedKeys, s.deployment) !== s.address || !sameKeys(confirmedKeys, getKeys()))
        throw new Error('These inputs recover a different vault address. Check spelling, spaces and the email salt, or start over with new inputs.');
      s.dialog = null;
      s.pending = 'Choose a wallet to pay for creation.';
    } else {
      validSigned(s, s.signed);
    }
    s.walletOperation = create ? 'create' : 'withdraw';
    const setStatus = (message) => {
      if (!current()) return;
      s.pending = message;
      draw();
    };
    draw();
    const action = new AbortController();
    s.walletAction = action;
    const { signal } = action;
    transacting = true;
    try {
      const discovery = createWalletDiscovery();
      let choice;
      try {
        choice = await chooseWallet(discovery, {
          signal, network: s.network,
          purpose: create ? 'create' : 'withdraw',
        });
      } finally {
        discovery.destroy();
      }
      if (!choice || !current()) return;
      chosenProvider = choice.provider;
      const provider = withWalletStatus(choice, s.network.name, setStatus);
      const account = await connectWallet(provider);
      if (!current()) return;
      setStatus(`Checking ${network.name}…`);
      await ensureWalletNetwork(provider, signal, s.network);
      if (!current()) return;
      setStatus('Preparing the transaction…');
      const wallet = { account, signal };
      if (create) {
        const result = await createVault(
          publicClient(s.network),
          provider,
          confirmedKeys,
          s.deployment,
          {
            ...wallet,
            onSubmitted(hash) {
              if (!current()) return;
              s.createHash = hash;
              setStatus(`Waiting for confirmation on ${network.name}…`);
            },
          },
        );
        if (!current()) return;
        s.createHash = result.hash;
        s.record = remember(result.address, result.blockNumber.toString());
        s.message = 'Vault creation confirmed.';
        setStatus('Opening your vault…');
        await check();
      } else {
        const hash = await submitWithdrawal(
          publicClient(s.network),
          provider,
          s.signed,
          s.deployment,
          wallet,
        );
        if (!current()) return;
        s.sendHash = hash;
        setStatus(`Waiting for confirmation on ${network.name}…`);
        await confirmTransfer(s, current);
      }
    } finally {
      s.walletAction = null;
      transacting = false;
    }
  }
  function invoke(el) {
    const s = session,
      name = el.dataset.action;
    if (name === 'exit') {
      if (s.mode === 'watch') onWatchEntry('');
      else onExit();
      return;
    }
    if (name === 'close-dialog' && s.dialog === 'recovery') return closeDialog(s);
    if (s.pending || s.switching) return;
    s.message = s.error = s.dialogError = '';
    if (name === 'open-asset' || name === 'open-watch') {
      if (!s.verified) return;
      s.dialog = name.slice(5);
      draw();
      return;
    }
    if (name === 'close-dialog') return closeDialog(s);
    switch (name) {
      case 'switch-watch':
        return openWatch(el.dataset.address);
      case 'scan':
        return findNetworks(s);
      case 'retry':
        void findNetworks(s);
        return check();
      case 'edit-watch':
        return onWatchEntry(s.address);
      case 'new-vault':
        return onUnlock('');
      case 'retry-unlock':
        return onUnlock(s.expectedAddress || s.address);
      case 'unlock':
        if (s.verified) onUnlock(s.address);
        break;
      case 'copy':
        return copyAddress(s);
      case 'forget': {
        forget(s.address);
        if (hasSaved()) openSaved();
        else onWatchEntry('');
        break;
      }
      case 'refresh':
        if (!s.search) void findNetworks(s);
        return check();
      case 'create':
        if (s.mode !== 'owner' || !s.absent || s.mismatch) return;
        s.dialog = 'recovery';
        draw('[name="recovery-passphrase"]');
        break;
      case 'start-over':
        if (s.dialog === 'recovery') onUnlock('');
        break;
      case 'send': {
        const asset = s.rows?.[Number(el.dataset.row)];
        if (
          s.mode !== 'owner' ||
          !s.verified ||
          s.checkingVerification ||
          s.connectionError ||
          !asset ||
          asset.stale ||
          !(asset.balance > 0n)
        )
          return;
        s.draft = { asset, recipient: '', amount: asset.kind === 2 ? '1' : '' };
        draw('[name="recipient"]');
        break;
      }
      case 'max-amount': {
        const { asset } = s.draft;
        s.draft.amount = formatUnits(asset.balance, asset.decimals ?? 0);
        el.form.elements.amount.value = s.draft.amount;
        break;
      }
      case 'edit':
        s.request = null;
        draw('[name="recipient"]');
        break;
      case 'cancel-transfer':
        newTransfer(s);
        draw('.ws-heading h1');
        break;
      case 'sign':
        return task(
          'Signing with both keys…',
          async (s, current) => {
            const keys = getKeys();
            const req = authorizeTransferRequest(s.request, keys, s.deployment);
            if (s.mode !== 'owner' || s.mismatch || s.absent || req.vault !== s.address)
              throw new Error('Unlock the keys for this vault.');
            const signatures = await signDigest(req.digest, (stage) => {
              if (!current()) return;
              s.transferStep = stage;
              draw();
            });
            if (!current() || !sameKeys(keys, getKeys())) return;
            s.signed = makeSignedWithdrawal(req.vault, req.withdrawal, { ...keys, ...signatures }, s.network.id);
          },
          '.ws-transfer h2',
          'sign',
        );
      case 'broadcast':
        return task(
          'Choose a wallet to submit the transfer.',
          (s, current) => transact(s, current, false),
          '[data-action="broadcast"]',
        );
      case 'receipt':
        return task('Checking confirmation…', async (s, current) => {
          s.walletOperation = 'withdraw';
          draw();
          await confirmTransfer(s, current);
        });
    }
  }
  root.addEventListener('click', (event) => {
    const el = event.target.closest('[data-action]');
    if (!session || !el || !root.contains(el) || el.disabled) return;
    try {
      invoke(el);
    } catch (err) {
      report(err);
    }
  });
  root.addEventListener('input', ({ target }) => {
    if (!session) return;
    const { name, value } = target;
    if (session.draft && ['recipient', 'amount'].includes(name)) session.draft[name] = value;
    if (name === 'asset-contract') session.asset.contract = value;
    if (name === 'asset-id') session.asset.id = value;
  });
  root.addEventListener('change', ({ target }) => {
    if (!session || session.pending) return;
    if (target.name === 'asset-kind') {
      session.asset.kind = Number(target.value);
      session.asset.id = '';
      session.dialogError = '';
      draw('[name="asset-kind"]:checked');
    }
  });
  root.addEventListener('submit', (event) => {
    event.preventDefault();
    const form = event.target,
      s = session;
    if (!s || s.pending || s.switching) return;
    try {
      switch (form.dataset.form) {
        case 'recovery': {
          if (s.dialog !== 'recovery' || !form.reportValidity() || !form.elements['loss-ack'].checked) return;
          return task(
            'Checking your vault address…',
            async (s, current) => {
              const action = new AbortController();
              s.recoveryAction = action;
              let confirmedKeys;
              try {
                const progress = root.querySelector('key-derivation-progress');
                const result = verifyRecovery(
                  form.elements['recovery-passphrase'].value, form.elements['recovery-email'].value, action.signal,
                  (stage, fraction) => { if (current()) progress.update(stage, fraction); },
                );
                form.reset();
                confirmedKeys = await result;
              } finally {
                if (s.recoveryAction === action) s.recoveryAction = null;
              }
              if (current()) await transact(s, current, true, confirmedKeys);
            },
            '[data-action="create"]',
          );
        }
        case 'prepare': {
          if (s.mode !== 'owner' || !s.draft || !sameKeys(s.verified, getKeys()))
            throw new Error('Check this vault before preparing a transfer.');
          return task(
            'Preparing transfer…',
            async (s, current) => {
              const req = await prepareTransferRequest(publicClient(s.network), {
                ...s.draft,
                vault: s.address,
                recipient: s.draft.recipient.trim(),
                amount: s.draft.amount.trim(),
              }, s.deployment);
              if (current()) s.request = req;
            },
            '.ws-transfer h2',
            'prepare',
          );
        }
        case 'asset': {
          if (!s.verified) return;
          const a = s.asset;
          const desc = manualAsset(a.kind, a.contract.trim(), a.kind === 1 ? '0' : a.id, s.network.id);
          return task(
            'Checking token…',
            async (s, current) => {
              const row = await readAsset(publicClient(s.network), s.address, desc);
              if (!current() || !s.verified) return;
              s.record.assets = mergeAssets(s.record.assets, [desc]);
              s.rows = mergeAssets(s.rows || [], [row]);
              s.asset = blankAsset();
              s.dialog = null;
              s.message =
                row.balance === 0n
                  ? 'Token saved. This address currently holds none.'
                  : 'Token added to this portfolio.';
              persist();
            },
            '[data-action="open-asset"]',
          );
        }
      }
    } catch (err) {
      report(err);
    }
  });
  return { openKeys, openWatch, openSaved, hasSaved, close, changeNetwork, get network() { return network; } };
}

// SPDX-License-Identifier: BUSL-1.1
import { formatUnits, keccak256 } from 'viem';
import {
  OFFICIAL_DEPLOYMENT,
  checkedAddress,
  createVault,
  inspectVault,
  makeSignedPackage,
  parseSignedPackage,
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
import { NETWORK } from './network.mjs';
import {
  connectWallet,
  createWalletDiscovery,
  ensureWalletNetwork,
  walletErrorMessage,
} from './wallets.mjs';
import { chooseGasWallet } from './wallet-picker.mjs';
import { authorizeTransferRequest, prepareTransferRequest } from './transfer-request.mjs';
import { panelMarkup } from './panels.mjs';

const STORAGE_KEY =
  NETWORK.id === 1 ? 'brainpq.mainnet.watch.v1' : `brainpq.${NETWORK.id}.watch.v1`;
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
function readWatch() {
  const list = [];
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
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
              manualAsset(a.kind, a.contract, a.tokenId),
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
function connectionMessage() {
  if (navigator.onLine === false) return "You're offline. Reconnect to update your portfolio.";
  return `We couldn't reach ${NETWORK.name}. Check your connection and try again.`;
}
export function errorText(err, context = '') {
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
    return `Add ${NETWORK.name} ETH to the wallet paying gas, then try again.`;
  if (/amount exceeds the available balance/i.test(causes))
    return 'Check the available balance and enter a smaller amount.';
  if (err instanceof SyntaxError) return 'Choose a transfer file exported by BrainPQ.';
  if (
    /returned no data|contractfunctionreverted|execution reverted|reverted with|contract call reverted/i.test(
      causes,
    )
  ) {
    return context === 'asset'
      ? `Check the contract address, token standard and any item ID on ${NETWORK.name}, then try again.`
      : 'The contract rejected this transaction. Check the asset and recipient, then prepare a fresh request.';
  }
  if (/chain.*mismatch|chain.*disconnected|unrecognized chain/i.test(causes))
    return `Switch your wallet to ${NETWORK.name} and try again.`;
  if (
    /httprequesterror|http request|failed to fetch|network error|timeout|timed out|network request|socket|rate limit|limit exceeded/i.test(
      causes,
    )
  )
    return connectionMessage();
  if (err?.shortMessage)
    return context === 'asset'
      ? `We couldn’t read that token. Check the address and standard on ${NETWORK.name}.`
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
function download(name, value) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(value, null, 2) + '\n'], { type: 'application/json' }),
  );
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
const sameKeys = (keys, other) =>
  !!keys && !!other && keys.slhKeyHash === other.slhKeyHash && keys.mlKeyHash === other.mlKeyHash;
const blankAsset = () => ({ kind: 1, contract: '', id: '' });

export function initWorkspace({ root, getKeys, signDigest, notify, onExit, onUnlock }) {
  const saved = readWatch();
  let session = null,
    version = 0,
    transacting = false;
  const hasSaved = () => !!saved.list.length;
  function persist() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
    } catch {
      notify?.('Browser storage is unavailable. Watched addresses will last for this session.');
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
  function close() {
    clearTimeout(session?.copyTimer);
    session?.lookup?.abort();
    session?.walletAction?.abort();
    ++version;
    session = null;
    root.removeAttribute('aria-busy');
    root.replaceChildren();
  }
  function start(mode, address) {
    close();
    session = {
      mode,
      address,
      record: null,
      verified: null,
      absent: false,
      mismatch: false,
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
      message: '',
    };
  }
  function draw(focus = '') {
    const s = session;
    if (!s) return;
    const active = root.contains(document.activeElement) ? document.activeElement : null;
    const field = active?.name;
    const button = active?.dataset.action;
    const selection =
      field && typeof active.selectionStart === 'number'
        ? [active.selectionStart, active.selectionEnd]
        : null;
    const files = [...root.querySelectorAll('dialog input[type="file"]')].filter(
      (input) => input.files.length,
    );
    root.innerHTML = panelMarkup({ ...s, keys: getKeys(), watch: saved.list });
    const modal = root.querySelector('dialog[data-dialog]');
    if (modal) {
      for (const input of files) {
        const type = input.closest('form')?.dataset.form;
        const fresh = modal.querySelector(`[data-form="${CSS.escape(type)}"] input[type="file"]`);
        fresh?.replaceWith(input);
      }
      modal.showModal();
      modal.addEventListener('cancel', (event) => {
        event.preventDefault();
        if (!s.pending) closeDialog(s);
      });
    }
    root.removeAttribute('aria-busy');
    if (s.pending) {
      root.setAttribute('aria-busy', 'true');
      for (const el of root.querySelectorAll('button, input, select')) {
        el.disabled = el.dataset.action !== 'exit';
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
      restore.focus({ preventScroll: !focus });
      if (selection && restore.setSelectionRange) restore.setSelectionRange(...selection);
    }
  }
  function updateBackground(s) {
    // Do not replace a selected file, text selection or transfer action underneath the user.
    if (!s.dialog && !s.draft && !s.request && !s.signed && !s.pending) draw();
  }
  function closeDialog(s) {
    const opener = s.dialog;
    s.dialog = null;
    s.dialogError = '';
    draw(`[data-action="open-${opener}"]`);
  }
  async function task(label, fn, focus = '') {
    const s = session;
    if (!s || s.pending) return;
    // Closing or switching the active account invalidates outstanding action results.
    const token = ++version;
    const current = () => token === version && s === session;
    s.pending = label;
    s.message = '';
    s.error = s.dialogError = '';
    draw();
    try {
      await fn(s, current);
    } catch (err) {
      if (current()) s[s.dialog ? 'dialogError' : 'error'] = errorText(err, s.dialog);
    } finally {
      if (current()) {
        s.pending = '';
        draw(s.error || s.dialogError ? '' : focus);
      }
    }
  }
  function report(err) {
    if (!session) return;
    session[session.dialog ? 'dialogError' : 'error'] = errorText(err, session.dialog);
    draw();
  }
  async function copyAddress(s) {
    if (s.copyPending) return;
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
    const client = publicClient();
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
      client = publicClient();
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
    if (NETWORK.id === 11155111) {
      try {
        for await (const page of indexedHoldings(s.address, signal)) {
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
      const floor = BigInt(record.startBlock || (s.verified ? OFFICIAL_DEPLOYMENT.fromBlock : 0));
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
    const client = publicClient();
    s.connectionError = '';
    const wasVerified = !!s.verified;
    s.loading = true;
    s.discovery = 'idle';
    s.absent = false;
    s.checkingVerification = true;
    updateBackground(s);

    const verify = async () => {
      if (!OFFICIAL_DEPLOYMENT) return;
      const code = await client.getCode({ address: s.address });
      if (!current()) return;
      if (!code || code === '0x') {
        s.absent = true;
        s.verified = null;
        return;
      }
      const info = await inspectVault(client, s.address);
      if (!current()) return;
      if (s.mode === 'owner' && !sameKeys(getKeys(), info)) {
        s.verified = null;
        s.mismatch = true;
        return;
      }
      s.verified = info;
      s.record = remember(s.address);
    };
    const load = async () => {
      const result = await readBalances(client, s.address);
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
    let balanceFailed = false;
    if (s.mode === 'watch') {
      const [identity, balances] = await Promise.allSettled([verify(), load()]);
      if (!current()) return;
      balanceFailed = balances.status === 'rejected';
      if (identity.status === 'rejected') {
        s.verified = null;
        if (wasVerified)
          s.connectionError = `We couldn’t verify this vault on ${NETWORK.name}. Retry before preparing a transfer.`;
      }
    } else {
      try {
        await verify();
      } catch (err) {
        if (!current()) return;
        s.verified = null;
        const integrity =
          /differs from the release|does not belong to the official factory|vault addresses differ/i.test(
            err?.message || '',
          );
        s.connectionError = integrity
          ? 'The contract at this address could not be verified against the release. Check the address before using this vault.'
          : connectionMessage();
        balanceFailed = !!s.rows;
      }
      if (current() && s.verified) {
        try {
          await load();
        } catch {
          balanceFailed = true;
        }
      }
    }
    if (!current()) return;
    if (balanceFailed) {
      s.connectionError ||= connectionMessage();
      if (s.rows) {
        s.rows = s.rows.map((row) => ({ ...row, stale: row.balance != null }));
        s.connectionError += ' Showing previously checked balances.';
      }
    }
    s.checkingVerification = false;
    s.loading = false;
    updateBackground(s);
    if (!s.connectionError && (s.mode === 'watch' || s.verified))
      void discover(s, current, ctl.signal);
  }
  window.addEventListener('online', () => {
    if (session?.connectionError && !session.pending) void check();
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && session?.discovery === 'partial' && !session.pending) void check();
  });
  function openKeys(expectedAddress = '') {
    const keys = getKeys();
    if (!keys) throw new Error('Unlock your signing keys first.');
    const predicted = OFFICIAL_DEPLOYMENT ? predictVault(keys) : '';
    start('owner', predicted);
    session.mismatch = !!(
      expectedAddress &&
      predicted &&
      predicted !== checkedAddress(expectedAddress)
    );
    draw();
    if (
      predicted &&
      !session.mismatch &&
      location.protocol !== 'file:' &&
      navigator.onLine !== false
    )
      void check();
  }
  function openWatch(input) {
    const address = checkedAddress(input.trim());
    start('watch', address);
    session.record = remember(address);
    void check();
  }
  function openSaved() {
    if (hasSaved()) openWatch(saved.active || saved.list[0].address);
  }
  function validSigned(s, pkg) {
    if (!s.verified || s.address !== pkg.vault)
      throw new Error('Choose a signed transfer for the verified vault shown here.');
    if (
      !sameKeys(s.verified, { slhKeyHash: keccak256(pkg.slhKey), mlKeyHash: keccak256(pkg.mlKey) })
    )
      throw new Error('The signatures do not belong to this vault.');
    if (BigInt(pkg.withdrawal.deadline) <= BigInt(Math.floor(Date.now() / 1000)))
      throw new Error('This transfer has expired. Prepare a new request.');
  }
  async function confirmTransfer(s, current) {
    const receipt = await publicClient().waitForTransactionReceipt({ hash: s.sendHash });
    if (!current()) return;
    s.receipt = receipt.status;
    if (receipt.status !== 'success') throw new Error('The transfer reverted on Ethereum.');
    s.message = 'Transfer confirmed on Ethereum.';
    await check();
  }
  async function transact(s, current, create) {
    if (transacting) throw new Error('A wallet transaction is already in progress.');
    const keys = create ? getKeys() : null;
    if (create) {
      if (
        !keys ||
        s.mode !== 'owner' ||
        s.mismatch ||
        !s.absent ||
        predictVault(keys) !== s.address
      )
        throw new Error('Check your vault before creating it.');
    } else {
      validSigned(s, s.signed);
    }
    const action = new AbortController();
    s.walletAction = action;
    const { signal } = action;
    transacting = true;
    try {
      const discovery = createWalletDiscovery();
      let choice;
      try {
        choice = await chooseGasWallet(discovery, {
          signal,
          purpose: create ? 'create' : 'withdraw',
        });
      } finally {
        discovery.destroy();
      }
      if (!choice || !current()) return;
      const { name } = choice;
      const provider = {
        async request(args) {
          try {
            return await choice.provider.request(args);
          } catch (error) {
            const message = walletErrorMessage(error);
            if (message) throw new Error(message, { cause: error });
            throw error;
          }
        },
      };
      s.pending = `Open ${name} to connect your account.`;
      draw();
      const account = await connectWallet(provider);
      if (!current()) return;
      s.pending = `Confirm ${NETWORK.name} in ${name} if prompted.`;
      draw();
      await ensureWalletNetwork(provider, signal);
      if (!current()) return;
      s.pending = `Review the ${create ? 'vault creation' : 'transfer'} in ${name}.`;
      draw();
      const wallet = { account, signal };
      if (create) {
        const result = await createVault(
          publicClient(),
          provider,
          keys,
          OFFICIAL_DEPLOYMENT,
          wallet,
        );
        if (!current()) return;
        s.createHash = result.hash;
        s.record = remember(result.address, result.blockNumber.toString());
        s.message = 'Vault creation confirmed.';
        await check();
      } else {
        const hash = await submitWithdrawal(
          publicClient(),
          provider,
          s.signed,
          OFFICIAL_DEPLOYMENT,
          wallet,
        );
        if (!current()) return;
        s.sendHash = hash;
        s.pending = 'Waiting for Ethereum confirmation…';
        draw();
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
      close();
      onExit();
      return;
    }
    if (s.pending) return;
    s.message = s.error = s.dialogError = '';
    if (['open-asset', 'open-files', 'open-watch'].includes(name)) {
      s.dialog = name.slice(5);
      draw();
      return;
    }
    if (name === 'close-dialog') return closeDialog(s);
    switch (name) {
      case 'switch-watch':
        return openWatch(el.dataset.address);
      case 'retry':
        return check();
      case 'unlock':
        if (s.verified) onUnlock(s.address);
        break;
      case 'copy':
        return copyAddress(s);
      case 'forget': {
        saved.list = saved.list.filter((w) => w.address !== s.address);
        saved.active = saved.list[0]?.address;
        persist();
        if (hasSaved()) openSaved();
        else {
          close();
          onExit();
        }
        break;
      }
      case 'refresh':
        return check();
      case 'create':
        return task(
          'Choose a wallet to pay for creation.',
          (s, current) => transact(s, current, true),
          '[data-action="create"]',
        );
      case 'send': {
        const asset = s.rows?.[Number(el.dataset.row)];
        if (!s.verified || s.checkingVerification || !asset || asset.stale || !(asset.balance > 0n))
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
      case 'export-request':
        download('brainpq-transfer-request.json', s.request);
        break;
      case 'export-signed':
        download('brainpq-signed-transfer.json', s.signed);
        break;
      case 'sign':
        return task(
          'Signing with both keys…',
          async (s, current) => {
            const keys = getKeys();
            const req = authorizeTransferRequest(s.request, keys);
            if (s.mode !== 'owner' || s.mismatch || s.absent || req.vault !== s.address)
              throw new Error('Unlock the keys for this vault.');
            const signatures = await signDigest(req.digest);
            if (!current() || !sameKeys(keys, getKeys())) return;
            s.signed = makeSignedPackage(req.vault, req.withdrawal, { ...keys, ...signatures });
          },
          '.ws-transfer h2',
        );
      case 'broadcast':
        return task(
          'Choose a wallet to submit the transfer.',
          (s, current) => transact(s, current, false),
          '[data-action="broadcast"]',
        );
      case 'receipt':
        return task('Checking confirmation…', confirmTransfer);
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
    if (!s || s.pending) return;
    try {
      switch (form.dataset.form) {
        case 'prepare': {
          if (!s.verified || !s.draft || (s.mode === 'owner' && !sameKeys(s.verified, getKeys())))
            throw new Error('Check this vault before preparing a transfer.');
          return task(
            'Preparing transfer…',
            async (s, current) => {
              const req = await prepareTransferRequest(publicClient(), {
                ...s.draft,
                vault: s.address,
                recipient: s.draft.recipient.trim(),
                amount: s.draft.amount.trim(),
              });
              if (current()) s.request = req;
            },
            '.ws-transfer h2',
          );
        }
        case 'asset': {
          const a = s.asset;
          const desc = manualAsset(a.kind, a.contract.trim(), a.kind === 1 ? '0' : a.id);
          return task(
            'Checking token…',
            async (s, current) => {
              const row = await readAsset(publicClient(), s.address, desc);
              if (!current()) return;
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
        case 'unsigned':
        case 'signed': {
          const type = form.dataset.form,
            file = form.elements.file.files[0];
          if (!file || file.size > 48000)
            throw new Error('Choose a BrainPQ JSON file up to 48 KB.');
          return task(
            'Checking transfer file…',
            async (s, current) => {
              const text = await file.text();
              if (!current()) return;
              if (type === 'unsigned') {
                const req = authorizeTransferRequest(text, getKeys());
                if (s.mode !== 'owner' || s.mismatch || s.absent || req.vault !== s.address)
                  throw new Error('Open this request with the keys for its vault.');
                s.request = req;
              } else {
                const pkg = parseSignedPackage(text);
                validSigned(s, pkg);
                s.signed = pkg;
              }
              s.dialog = null;
            },
            '.ws-transfer h2',
          );
        }
      }
    } catch (err) {
      report(err);
    }
  });
  return { openKeys, openWatch, openSaved, hasSaved, close };
}

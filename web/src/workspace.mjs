// SPDX-License-Identifier: BUSL-1.1
import { getAddress, parseEther, zeroAddress } from 'viem';
import {
  OFFICIAL_DEPLOYMENT,
  checkedAddress,
  createVault,
  inspectVault,
  makeSignedPackage,
  normalizeWithdrawal,
  parseSignedPackage,
  predictVault,
  publicClient,
  submitWithdrawal,
  withdrawalDigest,
} from './chain.mjs';
import { manualAsset, readAsset, scanReceived } from './assets.mjs';
import { readMainnetBalances } from './balances.mjs';
import { panelMarkup } from './panels.mjs';

const STORAGE_KEY = 'brainpq.mainnet.watch.v1';
const defaultDraft = (vault = '') => {
  const expiry = new Date(Date.now() + 60 * 60_000);
  const local = new Date(expiry.getTime() - expiry.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);
  return {
    vault,
    recipient: '',
    kind: 0,
    token: '',
    amount: '',
    tokenId: '',
    nonce: '',
    deadline: local,
  };
};
const identity = (a) => `${a.kind}/${a.contract.toLowerCase()}/${a.tokenId}`;
function mergeAssets(existing, incoming) {
  return [...new Map([...existing, ...incoming].map((a) => [identity(a), a])).values()];
}
function entry(address, startBlock = '') {
  return { address, assets: [], cursor: null, startBlock };
}
function readWatch() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY)) ?? {};
    const list = [];
    for (const item of saved.list ?? []) {
      if (!item || typeof item.address !== 'string') continue;
      try {
        const rec = entry(getAddress(item.address));
        if (list.some((x) => x.address === rec.address)) continue;
        const block = (x) => typeof x === 'string' && /^\d{1,25}$/.test(x);
        if (block(item.cursor)) rec.cursor = item.cursor;
        if (block(item.startBlock)) rec.startBlock = item.startBlock;
        for (const a of item.assets ?? []) {
          const desc = manualAsset(a.kind, a.contract, a.tokenId);
          rec.assets = mergeAssets(rec.assets, [desc]);
        }
        list.push(rec);
      } catch {
        /* Ignore incompatible entries from older clients. */
      }
    }
    return {
      list,
      active: list.find((x) => x.address === saved.active)?.address ?? list[0]?.address ?? '',
    };
  } catch {
    return { list: [], active: '' };
  }
}
function errorMessage(error) {
  return (
    error?.code === 4001
      ? 'The wallet request was declined.'
      : String(error?.shortMessage || error?.message || 'The request failed.')
  ).slice(0, 320);
}
function requireUnsigned(value, label) {
  if (!/^\d+$/.test(value)) throw new Error(`Enter ${label} as a nonnegative whole number.`);
  return BigInt(value);
}
function saveFile(name, contents) {
  const url = URL.createObjectURL(new Blob([contents], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function initWorkspace({ root, getKeys, signDigest, setPage, notify, onWalletChange }) {
  const saved = readWatch();
  let page = null,
    version = 0,
    pending = '',
    message = '',
    error = '',
    account = '',
    txInFlight = false;
  let watch = saved.list,
    active = saved.active,
    watchInput = '',
    draft = defaultDraft(active);
  let asset = { kind: 1, contract: '', id: '' },
    review = null,
    signed = null,
    createHash = '',
    sendHash = '';
  let rows = null,
    block = '',
    scanStart = '',
    scanMessage = '';
  const activeRecord = () => watch.find((a) => a.address === active);
  const persist = () => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ list: watch, active }));
    } catch {
      notify?.('Browser storage is unavailable. The watchlist will last for this session.');
    }
  };
  function setActive(value) {
    const previous = active;
    active = value;
    if (!draft.vault || draft.vault === previous) {
      draft.vault = value;
      draft.nonce = '';
    }
    review = null;
    signed = null;
    sendHash = '';
    rows = null;
    block = '';
    scanStart = '';
    scanMessage = '';
  }
  function addWatch(address, start = '') {
    let record = watch.find((x) => x.address === address);
    if (!record) {
      record = entry(address, start);
      watch.push(record);
    } else if (start && !record.startBlock) record.startBlock = start;
    setActive(address);
    persist();
    return record;
  }
  function draw() {
    if (!['vault', 'assets', 'withdraw'].includes(page)) {
      root.replaceChildren();
      return;
    }
    const keys = getKeys();
    let predicted = '';
    if (keys && OFFICIAL_DEPLOYMENT) predicted = predictVault(keys);
    const rec = activeRecord();
    root.innerHTML = panelMarkup(page, {
      keys,
      launched: !!OFFICIAL_DEPLOYMENT,
      predicted,
      watch,
      active,
      watchInput,
      createHash,
      cursor: rec?.cursor,
      scanStart: scanStart || rec?.startBlock || OFFICIAL_DEPLOYMENT?.fromBlock?.toString() || '',
      asset,
      rows,
      block,
      scanMessage,
      draft,
      review,
      signed,
      sendHash,
      error,
      pending,
      message,
    });
    if (pending) {
      root.setAttribute('aria-busy', 'true');
      root.querySelectorAll('button, input, select').forEach((el) => {
        el.disabled = el.dataset.action !== 'stop-scan';
      });
    } else root.removeAttribute('aria-busy');
  }
  function redrawFeedback() {
    // Keep field focus and file selection when reporting a validation error.
    const output = root.querySelector('.ws-feedback');
    if (!output) return;
    output.textContent = error || pending || message;
    output.hidden = !output.textContent;
    output.setAttribute('role', error ? 'alert' : 'status');
  }
  function invalidate() {
    ++version;
    pending = '';
    error = '';
    message = '';
  }
  function render(next) {
    if (next !== page) invalidate();
    page = next;
    if (next === 'assets' && active && !rows && !pending) {
      void task('Reading asset balances…', async (current) => {
        await refresh(current);
        const rec = activeRecord();
        const start = rec?.cursor ?? (rec?.startBlock || OFFICIAL_DEPLOYMENT?.fromBlock);
        if (!current() || start == null) return;
        const finished = await scanSlice(rec, BigInt(start), current);
        if (finished?.added && current()) await refresh(current);
      });
    } else {
      draw();
    }
  }
  function keysChanged() {
    invalidate();
    review = null;
    signed = null;
    sendHash = '';
    createHash = '';
    draw();
  }
  function updateAccount(accounts) {
    try {
      account = accounts?.[0] ? getAddress(accounts[0]) : '';
    } catch {
      account = '';
    }
    onWalletChange?.(account);
  }
  async function connectWallet() {
    const provider = window.ethereum;
    if (!provider?.request)
      throw new Error(
        'Open this page in a browser with an Ethereum wallet to connect a gas payer.',
      );
    const chain = await provider.request({ method: 'eth_chainId' });
    if (chain !== '0x1')
      await provider.request({
        method: 'wallet_switchEthereumChain',
        params: [{ chainId: '0x1' }],
      });
    if ((await provider.request({ method: 'eth_chainId' })) !== '0x1')
      throw new Error('Select Ethereum Mainnet in your wallet.');
    updateAccount(await provider.request({ method: 'eth_requestAccounts' }));
    if (!account) throw new Error('No gas-paying account was selected.');
    return account;
  }
  window.ethereum?.on?.('accountsChanged', updateAccount);
  window.ethereum?.on?.('disconnect', () => updateAccount([]));
  window.ethereum?.on?.('chainChanged', () => updateAccount([]));

  async function task(label, fn) {
    if (pending) return;
    const token = ++version;
    pending = label;
    message = '';
    error = '';
    draw();
    const current = () => token === version;
    try {
      await fn(current);
    } catch (err) {
      if (current()) error = errorMessage(err);
    } finally {
      if (current()) {
        pending = '';
        draw();
      }
    }
  }
  function makeReview() {
    const f = draft;
    const vault = checkedAddress(f.vault.trim());
    if (f.kind === 0 && !/^(?:\d+(?:\.\d{1,18})?|\.\d{1,18})$/.test(f.amount.trim())) {
      throw new Error('Enter the ETH amount with up to 18 decimal places.');
    }
    const deadline = Math.floor(new Date(f.deadline).getTime() / 1000);
    if (!Number.isSafeInteger(deadline) || deadline <= Date.now() / 1000)
      throw new Error('Choose a future expiry.');
    const withdrawal = normalizeWithdrawal({
      kind: f.kind,
      token: f.kind === 0 ? zeroAddress : f.token.trim(),
      recipient: f.recipient.trim(),
      tokenId: f.kind >= 2 ? requireUnsigned(f.tokenId, 'the token ID') : 0n,
      amount:
        f.kind === 0
          ? parseEther(f.amount.trim())
          : f.kind === 2
            ? 1n
            : requireUnsigned(f.amount, 'the amount'),
      nonce: requireUnsigned(f.nonce, 'the vault nonce'),
      deadline: BigInt(deadline),
    });
    return { vault, withdrawal, digest: withdrawalDigest(vault, withdrawal) };
  }
  async function refresh(current) {
    const record = activeRecord();
    const client = publicClient();
    const result = await readMainnetBalances(client, record.address);
    const common = new Set(result.balances.map((a) => a.contract?.toLowerCase()));
    const extra = record.assets.filter(
      (a) => a.kind !== 1 || !common.has(a.contract.toLowerCase()),
    );
    const values = [];
    for (let i = 0; i < extra.length && current(); i += 4) {
      values.push(
        ...(await Promise.all(
          extra.slice(i, i + 4).map(async (a) => {
            try {
              return await readAsset(client, record.address, a);
            } catch (err) {
              return { ...a, balance: null, error: errorMessage(err) };
            }
          }),
        )),
      );
    }
    if (!current()) return;
    rows = [...result.balances, ...values];
    block = result.blockNumber.toString();
  }
  async function scanSlice(record, from, current) {
    const result = await scanReceived(publicClient(), record.address, from);
    if (!current()) return null;
    const before = record.assets.length;
    record.assets = mergeAssets(record.assets, result.assets);
    record.cursor = result.nextBlock.toString();
    persist();
    scanMessage = result.complete
      ? 'Scan caught up to the latest finalized Ethereum block.'
      : `Next scan starts at block ${record.cursor}.`;
    return { complete: result.complete, added: record.assets.length > before };
  }
  async function send(action, current) {
    if (txInFlight) throw new Error('A wallet transaction is already in progress.');
    if (!OFFICIAL_DEPLOYMENT)
      throw new Error('The official mainnet factory has not been deployed.');
    const keys = getKeys(),
      pkg = signed;
    txInFlight = true;
    try {
      await connectWallet();
      if (!current()) return;
      const client = publicClient();
      if (action === 'create') {
        const result = await createVault(client, window.ethereum, keys);
        const address = getAddress(result.address);
        if (current()) {
          createHash = result.hash;
          addWatch(address, result.blockNumber.toString());
        } else if (!watch.some((record) => record.address === address)) {
          watch.push(entry(address, result.blockNumber.toString()));
          persist();
        }
        notify?.('Vault creation confirmed on Ethereum.');
      } else {
        const hash = await submitWithdrawal(client, window.ethereum, pkg);
        if (current()) {
          sendHash = hash;
          pending = 'Waiting for Ethereum confirmation…';
          draw();
        }
        const receipt = await client.waitForTransactionReceipt({ hash });
        if (receipt.status !== 'success')
          throw new Error('The withdrawal reverted. Review the transaction receipt.');
        notify?.('Withdrawal confirmed on Ethereum.');
      }
    } finally {
      txInFlight = false;
    }
  }

  function invoke(action) {
    if (['keys', 'vault', 'assets', 'withdraw'].includes(action)) {
      setPage(action);
      return;
    }
    if (action === 'stop-scan') {
      invalidate();
      message = 'Scan paused. Completed blocks have been saved.';
      draw();
      return;
    }
    if (action === 'edit') {
      if (signed) draft = defaultDraft(active);
      review = null;
      signed = null;
      sendHash = '';
      invalidate();
      draw();
      return;
    }
    if (action === 'remove') {
      watch = watch.filter((r) => r.address !== active);
      setActive(watch[0]?.address ?? '');
      persist();
      draw();
      return;
    }
    if (action === 'export') {
      saveFile(
        `brainpq-withdrawal-${signed.withdrawal.nonce}.json`,
        JSON.stringify(signed, null, 2) + '\n',
      );
      return;
    }
    if (action === 'refresh') return task('Reading asset balances…', refresh);
    if (action === 'nonce')
      return task('Checking the vault on Ethereum…', async (current) => {
        const vault = await inspectVault(publicClient(), checkedAddress(draft.vault.trim()));
        if (current()) draft.nonce = vault.nonce.toString();
      });
    if (action === 'sign')
      return task('Creating two signatures on this device…', async (current) => {
        const keys = getKeys(),
          req = review;
        if (!keys || !req) throw new Error('Derive your signing keys first.');
        if (BigInt(req.withdrawal.deadline) <= BigInt(Math.floor(Date.now() / 1000)))
          throw new Error('This withdrawal has expired.');
        const signatures = await signDigest(req.digest);
        if (
          !current() ||
          getKeys()?.slhKeyHash !== keys.slhKeyHash ||
          getKeys()?.mlKeyHash !== keys.mlKeyHash
        )
          return;
        signed = makeSignedPackage(req.vault, req.withdrawal, { ...keys, ...signatures });
        review = null;
      });
    if (action === 'create' || action === 'broadcast')
      return task('Preparing the Ethereum transaction…', (current) => send(action, current));
  }

  root.addEventListener('click', (ev) => {
    const el = ev.target.closest('[data-action]');
    if (!el || !root.contains(el) || el.disabled) return;
    try {
      invoke(el.dataset.action);
    } catch (err) {
      error = errorMessage(err);
      redrawFeedback();
    }
  });
  root.addEventListener('input', (ev) => {
    const { name, value } = ev.target;
    if (Object.hasOwn(draft, name) && name !== 'kind') draft[name] = value;
    if (name === 'asset-contract') asset.contract = value;
    if (name === 'asset-id') asset.id = value;
    if (name === 'watch-address') watchInput = value;
    if (name === 'scan-start') scanStart = value;
  });
  root.addEventListener('change', (ev) => {
    const { name, value } = ev.target;
    if (name === 'active-vault') {
      invalidate();
      setActive(value);
      persist();
      render(page);
    }
    if (name === 'kind') {
      draft.kind = Number(value);
      draft.token = '';
      draft.tokenId = '';
      draft.amount = '';
      draw();
      root.querySelector('[name="kind"]')?.focus();
    }
    if (name === 'asset-kind') {
      asset.kind = Number(value);
      asset.id = '';
      draw();
      root.querySelector('[name="asset-kind"]')?.focus();
    }
  });
  root.addEventListener('submit', (ev) => {
    ev.preventDefault();
    if (pending) return;
    const form = ev.target,
      type = form.dataset.form;
    try {
      if (type === 'watch') {
        const address = checkedAddress(watchInput.trim());
        addWatch(address);
        watchInput = '';
        message = 'Address saved to this watchlist.';
        error = '';
        draw();
      } else if (type === 'asset') {
        const data = manualAsset(
          asset.kind,
          asset.contract.trim(),
          asset.kind === 1 ? '0' : asset.id,
        );
        const rec = activeRecord();
        rec.assets = mergeAssets(rec.assets, [data]);
        persist();
        asset = { kind: 1, contract: '', id: '' };
        task('Reading asset balances…', refresh);
      } else if (type === 'scan') {
        const record = activeRecord();
        const from = requireUnsigned(new FormData(form).get('scan-start'), 'a start block');
        task('Scanning incoming transfer events…', async (current) => {
          let start = from;
          while (current()) {
            const result = await scanSlice(record, start, current);
            if (!result || !current()) return;
            if (result.complete) break;
            start = BigInt(record.cursor);
            pending = `Scanning incoming transfer events… Block ${record.cursor}`;
            draw();
          }
          await refresh(current);
        });
      } else if (type === 'prepare') {
        review = makeReview();
        error = '';
        message = '';
        sendHash = '';
        draw();
        root.querySelector('.ws-heading')?.scrollIntoView({ block: 'nearest' });
      } else if (type === 'import') {
        const file = form.elements['signed-file'].files[0];
        if (!file || file.size > 48_000)
          throw new Error('Choose a signed BrainPQ JSON file up to 48 KB.');
        task('Reading signed withdrawal…', async (current) => {
          const pkg = parseSignedPackage(await file.text());
          if (!current()) return;
          signed = pkg;
          review = null;
          sendHash = '';
        });
      }
    } catch (err) {
      error = errorMessage(err);
      redrawFeedback();
    }
  });
  return { render, keysChanged, connectWallet };
}

// SPDX-License-Identifier: BUSL-1.1
import { keccak256 } from 'viem';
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
import { manualAsset, readAsset, scanReceived } from './assets.mjs';
import { readBalances } from './balances.mjs';
import { NETWORK, CHAIN_HEX } from './network.mjs';
import { authorizeTransferRequest, prepareTransferRequest } from './transfer-request.mjs';
import { panelMarkup } from './panels.mjs';

const STORAGE_KEY = NETWORK.id === 1 ? 'brainpq.mainnet.watch.v1' : `brainpq.${NETWORK.id}.watch.v1`;
const entry = (address, startBlock = '') => ({ address, assets: [], cursor: null, startBlock });
function mergeAssets(existing, incoming) {
  return [
    ...new Map(
      [...existing, ...incoming].map((a) => [
        [a.kind, a.contract.toLowerCase(), a.tokenId].join('/'),
        a,
      ]),
    ).values(),
  ];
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
        for (const prop of ['cursor', 'startBlock']) {
          if (typeof item[prop] === 'string' && /^\d{1,25}$/.test(item[prop]))
            record[prop] = item[prop];
        }
        for (const a of item.assets ?? [])
          record.assets = mergeAssets(record.assets, [manualAsset(a.kind, a.contract, a.tokenId)]);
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
function errorText(err) {
  return err?.code === 4001
    ? 'The wallet request was declined.'
    : String(err?.shortMessage || err?.message || 'The request failed.').slice(0, 300);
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
      scanStart: '',
      scanNote: '',
      scanning: false,
      draft: null,
      request: null,
      signed: null,
      sendHash: '',
      receipt: '',
      createHash: '',
      error: '',
      pending: '',
      message: '',
      openSections: new Set(),
    };
  }
  function draw(focus = '') {
    if (!session) return;
    const s = session;
    const activeElement = root.contains(document.activeElement) ? document.activeElement : null;
    root.innerHTML = panelMarkup({ ...s, keys: getKeys(), watch: saved.list });
    if (s.pending) {
      root.setAttribute('aria-busy', 'true');
      for (const el of root.querySelectorAll('button, input, select')) {
        el.disabled = !['exit', 'pause'].includes(el.dataset.action);
      }
    } else root.removeAttribute('aria-busy');
    if (focus) root.querySelector(focus)?.focus();
    else if (activeElement?.name)
      root
        .querySelector(`[name="${CSS.escape(activeElement.name)}"]`)
        ?.focus({ preventScroll: true });
  }
  async function task(label, fn, focus = '') {
    const s = session;
    if (!s || s.pending) return;
    // A close, address switch or paused scan invalidates every outstanding UI update.
    const token = ++version;
    const current = () => token === version && s === session;
    s.pending = label;
    s.message = '';
    s.error = '';
    draw();
    try {
      await fn(s, current);
    } catch (err) {
      if (current()) s.error = errorText(err);
    } finally {
      if (current()) {
        s.pending = '';
        s.scanning = false;
        draw(s.error ? '' : focus);
      }
    }
  }
  function report(err) {
    if (!session) return;
    session.error = errorText(err);
    draw();
  }
  function newTransfer(s) {
    s.draft = null;
    s.request = null;
    s.signed = null;
    s.sendHash = '';
    s.receipt = '';
  }
  async function balances(s, current) {
    const client = publicClient();
    const result = await readBalances(client, s.address);
    if (!current()) return;
    const common = result.balances.map((a) => ({ ...a, kind: a.contract ? 1 : 0, tokenId: '0' }));
    const extra = s.record.assets.filter(
      (a) =>
        a.kind !== 1 || !common.some((c) => c.contract?.toLowerCase() === a.contract.toLowerCase()),
    );
    const other = [];
    for (let i = 0; i < extra.length && current(); i += 4) {
      other.push(
        ...(await Promise.all(
          extra.slice(i, i + 4).map(async (a) => {
            try {
              return await readAsset(client, s.address, a);
            } catch (err) {
              return { ...a, balance: null, error: errorText(err) };
            }
          }),
        )),
      );
    }
    if (current()) s.rows = [...common, ...other];
  }
  async function scanSlice(s, from, current) {
    const result = await scanReceived(publicClient(), s.address, from);
    if (!current()) return null;
    const record = s.record,
      count = record.assets.length;
    record.assets = mergeAssets(record.assets, result.assets);
    record.cursor = result.nextBlock.toString();
    s.scanNote = result.complete
      ? 'Caught up to the latest finalized block.'
      : `Next block · ${record.cursor}`;
    persist();
    return { complete: result.complete, added: count !== record.assets.length };
  }
  async function refresh(s, current) {
    const client = publicClient();
    s.verified = null;
    s.absent = false;
    if (OFFICIAL_DEPLOYMENT) {
      try {
        const code = await client.getCode({ address: s.address });
        if (!current()) return;
        if (!code || code === '0x') s.absent = true;
        else {
          const info = await inspectVault(client, s.address);
          if (!current()) return;
          if (s.mode === 'owner' && !sameKeys(getKeys(), info))
            throw new Error('These signing keys do not match this vault.');
          s.verified = info;
          s.record = remember(s.address);
        }
      } catch (err) {
        if (!current()) return;
        if (s.mode === 'owner') throw err;
        s.message = 'BrainPQ verification unavailable. Showing read-only balances.';
      }
    }
    if (s.mode === 'owner' && !s.verified) return;
    s.scanStart ||=
      s.record.startBlock || (s.verified ? String(OFFICIAL_DEPLOYMENT.fromBlock ?? '') : '');
    await balances(s, current);
    if (!current()) return;
    const from = s.record.cursor ?? s.scanStart;
    if (from !== '') {
      // Discovery is optional. Keep the balances if a provider rejects historical logs.
      try {
        const slice = await scanSlice(s, BigInt(from), current);
        if (slice?.added && current()) await balances(s, current);
      } catch (err) {
        if (current()) s.scanNote = errorText(err);
      }
    }
  }
  const check = () => task('Checking Ethereum…', refresh);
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
    await balances(s, current);
  }
  async function transact(s, current, create) {
    if (transacting) throw new Error('A wallet transaction is already in progress.');
    const provider = window.ethereum;
    if (!provider?.request)
      throw new Error('Open an Ethereum wallet in this browser to pay network gas.');
    transacting = true;
    try {
      if ((await provider.request({ method: 'eth_chainId' })) !== CHAIN_HEX) {
        if (!current()) return;
        await provider.request({
          method: 'wallet_switchEthereumChain',
          params: [{ chainId: CHAIN_HEX }],
        });
      }
      if (!current()) return;
      if (create) {
        const keys = getKeys();
        if (
          !keys ||
          s.mode !== 'owner' ||
          s.mismatch ||
          !s.absent ||
          predictVault(keys) !== s.address
        )
          throw new Error('Check your vault before creating it.');
        const result = await createVault(publicClient(), provider, keys);
        if (!current()) return;
        s.createHash = result.hash;
        s.record = remember(result.address, result.blockNumber.toString());
        s.message = 'Vault creation confirmed.';
        await refresh(s, current);
      } else {
        validSigned(s, s.signed);
        const hash = await submitWithdrawal(publicClient(), provider, s.signed);
        if (!current()) return;
        s.sendHash = hash;
        s.pending = 'Waiting for Ethereum confirmation…';
        draw();
        await confirmTransfer(s, current);
      }
    } finally {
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
    if (name === 'pause') {
      if (!s.scanning) return;
      ++version;
      s.pending = '';
      s.scanning = false;
      s.message = 'Scan paused. Completed blocks are saved.';
      draw();
      return;
    }
    if (s.pending) return;
    s.message = '';
    s.error = '';
    switch (name) {
      case 'unlock':
        if (s.verified) onUnlock(s.address);
        break;
      case 'copy':
        return task('Copying address…', async (s, current) => {
          await navigator.clipboard.writeText(s.address);
          if (current()) s.message = 'Address copied.';
        });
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
        return task('Creating your vault…', (s, current) => transact(s, current, true));
      case 'send': {
        const asset = s.rows?.[Number(el.dataset.row)];
        if (!s.verified || !asset || !(asset.balance > 0n)) return;
        s.draft = { asset, recipient: '', amount: asset.kind === 2 ? '1' : '' };
        draw('[name="recipient"]');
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
        return task('Submitting transfer…', (s, current) => transact(s, current, false));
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
  root.addEventListener(
    'toggle',
    ({ target }) => {
      const key = target.dataset.section;
      if (!session || !key || !root.contains(target)) return;
      if (target.open) session.openSections.add(key);
      else session.openSections.delete(key);
    },
    true,
  );
  root.addEventListener('input', ({ target }) => {
    if (!session) return;
    const { name, value } = target;
    if (session.draft && ['recipient', 'amount'].includes(name)) session.draft[name] = value;
    if (name === 'asset-contract') session.asset.contract = value;
    if (name === 'asset-id') session.asset.id = value;
  });
  root.addEventListener('change', ({ target }) => {
    if (!session || session.pending) return;
    if (target.name === 'switch-address') openWatch(target.value);
    if (target.name === 'asset-kind') {
      session.asset.kind = Number(target.value);
      session.asset.id = '';
      session.openSections.add('asset');
      draw('[name="asset-kind"]');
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
          s.record.assets = mergeAssets(s.record.assets, [desc]);
          s.asset = blankAsset();
          s.openSections.delete('asset');
          persist();
          return task('Reading balances…', balances);
        }
        case 'scan': {
          const fromBlock = s.record.cursor ?? (s.scanStart || null);
          const recent = form.elements.range?.value !== 'full';
          s.scanning = true;
          s.openSections.add('scan');
          return task('Scanning received transfers…', async (s, current) => {
            let from = 0n;
            if (fromBlock !== null) from = BigInt(fromBlock);
            else if (recent) {
              const tip = await publicClient().getBlockNumber();
              from = tip > 50000n ? tip - 50000n : 0n;
            }
            while (current()) {
              const slice = await scanSlice(s, from, current);
              if (!slice || !current()) return;
              if (slice.complete) break;
              from = BigInt(s.record.cursor);
              s.pending = `Scanning from block ${from}…`;
              draw();
            }
            await balances(s, current);
          });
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

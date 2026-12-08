// SPDX-License-Identifier: MIT
import { NETWORKS, networkFor } from './network.mjs';

// Compact, self-contained network marks keep the offline client independent of image hosts.
const marks = {
  ethereum: ['#555e94', '<path d="m12 3 5 8.5-5 3-5-3z" fill="#fff"/><path d="m7 13 5 3 5-3-5 8z" fill="#d7dbff"/>'],
  sepolia: ['#7045a0', '<path d="m12 3 5 8.5-5 3-5-3z" fill="#fff"/><path d="m7 13 5 3 5-3-5 8z" fill="#ead2ff"/>'],
  base: ['#1549fb', '<path fill="#fff" d="M6 6h12v12H6z"/>'],
  arbitrum: ['#17374c', '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9z" fill="none" stroke="#b8e4fa" stroke-width="1.5"/><path d="m6 16 6-10h3L9 18z" fill="#fff"/><path d="m13 14 2-3 4 6-3 1.5z" fill="#75c8ef"/>'],
  optimism: ['#c52436', '<text x="12" y="15.4" text-anchor="middle" fill="white" font-family="Arial,sans-serif" font-weight="bold" font-style="italic" font-size="10">OP</text>'],
  bnb: ['#f0bb32', '<path fill="#332604" d="m12 3 4 4-2 2-2-2-2 2-2-2zM3 12l3-3 3 3-3 3zm6 0 3-3 3 3-3 3zm6 0 3-3 3 3-3 3zm-7 5 2-2 2 2 2-2 2 2-4 4z"/>'],
  polygon: ['#7942c1', '<path d="m4 10 3-2 4 2v4l-4 2-3-2zm7 1 6-4 3 2v4l-3 2-3-2" fill="none" stroke="white" stroke-width="2" stroke-linejoin="round"/>'],
  avalanche: ['#c83642', '<path fill="white" d="m12 4 3 5-6 10H3zm5 8 4 7h-8z"/>'],
  robinhood: ['#bada65', '<path fill="#213c23" d="M5 20 9 9l7-5 4 1-4 6-4 2-1 4-4 1z"/>'],
  arc: ['#253e55', '<path d="M4 16c3-11 13-11 16 0m-12 0c2-5 6-5 8 0" fill="none" stroke="#c9f8ed" stroke-width="2" stroke-linecap="round"/>'],
};
export function networkMark(network) {
  const [color, shape] = marks[network.key];
  return '<svg class="chain-mark" width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="' + color + '"/>' + shape + '</svg>';
}
export function networkTag(network) {
  return networkMark(network) + '<span>' + network.name + '</span>';
}
export function networkPicker(network, found = [], disabled = false) {
  const options = NETWORKS.map(n => '<button type="button" role="menuitemradio" aria-checked="' + (n.id === network.id) +
    '" data-chain-id="' + n.id + '">' + networkTag(n) +
    (found.includes(n.id) ? '<small>Vault found</small>' : n.testnet ? '<small>Testnet</small>' : '') +
    (n.id === network.id ? '<span class="chain-check" aria-hidden="true">✓</span>' : '') + '</button>').join('');
  return '<div class="chain-picker"><button type="button" class="chain-trigger" aria-label="Select chain, ' + network.name +
    '" aria-haspopup="menu" aria-expanded="false"' + (disabled ? ' disabled' : '') + '>' + networkTag(network) +
    '<svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 6 4.5 4 4.5-4" fill="none" stroke="currentColor" stroke-width="1.6"/></svg></button>' +
    '<div role="menu" aria-label="Select chain" class="chain-menu" hidden><span class="chain-menu-title">Select chain</span>' + options + '</div></div>';
}

export function bindNetworkPickers(change) {
  let active;
  function close(focus = false) {
    if (!active) return;
    const trigger = active.querySelector('.chain-trigger');
    trigger.setAttribute('aria-expanded', 'false');
    active.querySelector('[role="menu"]').hidden = true;
    active = null;
    if (focus) trigger.focus();
    trigger.dispatchEvent(new Event('chain-menu-closed', { bubbles: true }));
  }
  function open(picker) {
    close();
    active = picker;
    picker.querySelector('.chain-trigger').setAttribute('aria-expanded', 'true');
    picker.querySelector('[role="menu"]').hidden = false;
    positionMenu();
    picker.querySelector('[aria-checked="true"]').focus({ preventScroll: true });
  }
  function positionMenu() {
    if (!active) return;
    const menu = active.querySelector('[role="menu"]');
    const trigger = active.getBoundingClientRect();
    const width = menu.offsetWidth;
    const left = Math.max(8, Math.min(trigger.right - width, document.documentElement.clientWidth - width - 8));
    menu.style.left = (left - trigger.left) + 'px';
  }
  window.addEventListener('resize', positionMenu);
  document.addEventListener('click', event => {
    const picker = event.target.closest('.chain-picker');
    const option = event.target.closest('[data-chain-id]');
    if (option && !option.disabled) {
      close(true);
      void change(networkFor(Number(option.dataset.chainId)));
    } else if (event.target.closest('.chain-trigger') && picker !== active) {
      open(picker);
    } else close();
  });
  document.addEventListener('focusin', event => { if (active && !active.contains(event.target)) close(); });
  document.addEventListener('keydown', event => {
    if (!active) {
      const trigger = event.target.closest('.chain-trigger');
      if (trigger && ['ArrowDown','ArrowUp'].includes(event.key)) {
        event.preventDefault(); open(trigger.closest('.chain-picker'));
      }
      return;
    }
    if (event.key === 'Escape') { event.preventDefault(); close(true); return; }
    if (!['ArrowDown','ArrowUp','Home','End'].includes(event.key)) return;
    event.preventDefault();
    const options = [...active.querySelectorAll('[role="menuitemradio"]')];
    const index = options.indexOf(document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 :
      (index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
    options[next].focus();
  });
}

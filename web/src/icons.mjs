// SPDX-License-Identifier: BUSL-1.1
const shapes = {
  key: '<circle cx="8" cy="9" r="4.5"/><path d="m11.5 12.5 8 8m-3.7-3.7 2.3-2.3m-.1 4.5 2.3-2.3"/>',
  vault:
    '<rect x="3" y="3.5" width="18" height="17" rx="3"/><circle cx="12" cy="12" r="4"/><path d="m12 8 0 2m3.5 4-1.7-1m-5.3 1 1.7-1M3 8h2m-2 8h2"/>',
  portfolio: '<path d="m3 7 9-4.5L21 7l-9 4.5zM3 12l9 4.5 9-4.5M3 17l9 4.5 9-4.5"/>',
  withdraw: '<path d="M9 5H5v14h14v-4M11 13l9-9m-7 0h7v7"/>',
  wallet:
    '<path d="M20 9V6H5a2 2 0 0 1-.4-4L17 2v4M4 6v13a2 2 0 0 0 2 2h14v-5"/><path d="M21 10h-6a2 2 0 0 0 0 5h6z"/>',
  shield:
    '<path d="m12 3 8 3v6c0 4.4-4.7 7.8-8 9-3.3-1.2-8-4.6-8-9V6z"/><path d="m8.5 12 2.3 2.3 4.7-5"/>',
  chip: '<rect x="6" y="6" width="12" height="12" rx="2"/><rect x="9" y="9" width="6" height="6" rx="1"/><path d="M9 3v3m6-3v3m3 3h3m-3 6h3m-6 3v3m-6-3v3m-6-6h3m-3-6h3"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5"/>',
  book: '<path d="M4 4h6l2 2 2-2h6v14h-6l-2 2-2-2H4zM12 6v14"/>',
  git: '<circle cx="7" cy="5" r="2.5"/><circle cx="7" cy="19" r="2.5"/><circle cx="17" cy="7" r="2.5"/><path d="M7 7.5v9m10-7v1a5 5 0 0 1-5 5H7"/>',
  arrow: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
  upRight: '<path d="M6 18 18 6M8 6h10v10"/>',
  eye: '<path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12z"/><circle cx="12" cy="12" r="2.6"/>',
  eyeOff:
    '<path d="m3 3 18 18M9 6.4A10 10 0 0 1 12 6c6 0 10 6 10 6a17 17 0 0 1-3 3.4M15 17.5a10 10 0 0 1-3 .5c-6 0-10-6-10-6a17 17 0 0 1 3.6-3.9"/>',
  lock: '<rect x="4.5" y="10" width="15" height="11" rx="2"/><path d="M8 10V7a4 4 0 1 1 8 0v3m-4 5v2"/>',
  eth: '<path d="m12 2 6 10-6 3-6-3zm-6 13 6 4 6-4-6 7z"/>',
  hash: '<path d="m9 3-3 18m12-18-3 18M3 9h18M2 15h18"/>',
  lattice: '<path d="m12 2 9 5v10l-9 5-9-5V7zm0 0v10m9-5-9 5-9-5m0 10 9-5 9 5m-9-5v10"/>',
  check: '<path d="m4 12 5 5L20 6"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10v.1"/>',
  close: '<path d="m6 6 12 12m0-12L6 18"/>',
  copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 8V3H3v13h5"/>',
};
export function icon(name, size = 20) {
  return (
    '<svg aria-hidden="true" width="' +
    size +
    '" height="' +
    size +
    '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' +
    shapes[name] +
    '</svg>'
  );
}

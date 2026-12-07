// SPDX-License-Identifier: BUSL-1.1
const shapes = {
  key: '<circle cx="8" cy="9" r="4.5"/><path d="m11.5 12.5 8 8m-3.7-3.7 2.3-2.3m-.1 4.5 2.3-2.3"/>',
  dollar:
    '<circle cx="12" cy="12" r="9"/><path d="M15.2 8.5c-.7-.7-1.8-1-3-1-3.6 0-4.5 3.7-.4 4.4s4.2 4.5.3 4.5c-1.4 0-2.5-.5-3.2-1.2M12 5.8v1.6m0 9v1.6"/>',
  tether: '<path d="M5 6h14v3h-5.5v9h-3V9H5z"/><ellipse cx="12" cy="11.4" rx="8.3" ry="1.8"/>',
  dai: '<path d="M7 4h5a8 8 0 0 1 0 16H7zM4 10h15m-15 4h15"/>',
  token: '<path d="m12 2 8.7 5v10L12 22l-8.7-5V7z"/><path d="m7 9 5 3 5-3m-5 3v5"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5"/>',
  arrow: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
  upRight: '<path d="M6 18 18 6M8 6h10v10"/>',
  eye: '<path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12z"/><circle cx="12" cy="12" r="2.6"/>',
  eyeOff:
    '<path d="m3 3 18 18M9 6.4A10 10 0 0 1 12 6c6 0 10 6 10 6a17 17 0 0 1-3 3.4M15 17.5a10 10 0 0 1-3 .5c-6 0-10-6-10-6a17 17 0 0 1 3.6-3.9"/>',
  lock: '<rect x="4.5" y="10" width="15" height="11" rx="2"/><path d="M8 10V7a4 4 0 1 1 8 0v3m-4 5v2"/>',
  eth: '<path d="m12 2 6 10-6 3-6-3zm-6 13 6 4 6-4-6 7z"/>',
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

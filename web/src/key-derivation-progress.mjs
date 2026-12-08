// SPDX-License-Identifier: MIT
import { ARGON2ID, ARGON2ID_MIB, SCRYPT, SCRYPT_MIB } from './recovery-profile.mjs';

const stages = {
  scrypt: `scrypt · ${SCRYPT_MIB} MiB · ${SCRYPT.p} independent jobs`,
  argon2id: `Argon2id · ${ARGON2ID_MIB} MiB · ${ARGON2ID.t} passes`,
  slh: 'Deriving hash-based key',
  ml: 'Deriving lattice-based key',
};

customElements.define('key-derivation-progress', class extends HTMLElement {
  connectedCallback() {
    this.innerHTML = '<div><span role="status"></span><small aria-hidden="true"></small></div><progress max="100"></progress>';
    this.update('scrypt', 0);
  }

  update(stage, fraction) {
    const label = stages[stage];
    const status = this.querySelector('[role="status"]');
    const bar = this.querySelector('progress');
    const number = this.querySelector('small');
    if (status.textContent !== label) {
      status.textContent = label;
      bar.setAttribute('aria-label', label);
    }
    if (stage === 'scrypt' || stage === 'argon2id') {
      bar.value = Math.floor(fraction * 100);
      number.textContent = bar.value + '%';
    } else {
      bar.removeAttribute('value');
      number.textContent = '';
    }
  }
});

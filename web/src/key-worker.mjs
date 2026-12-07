// SPDX-License-Identifier: BUSL-1.1
import { deriveKeys } from './keys.mjs';

let session;
let generation = 0;
let deriving = false;

self.onmessage = async ({ data }) => {
  const { id, type } = data;
  const reply = (type, fields = {}) => self.postMessage({ id, type, ...fields });
  try {
    if (type === 'clear') {
      generation++;
      session?.clear();
      session = undefined;
      reply('cleared');
    } else if (type === 'derive') {
      const current = ++generation;
      session?.clear();
      session = undefined;
      if (deriving) throw new Error('Start a new worker to replace an active derivation.');
      deriving = true;
      try {
        const next = await deriveKeys(data.passphrase, data.email, (stage, fraction) => {
          if (current === generation) reply('progress', { stage, fraction });
        });
        if (current !== generation) {
          next.clear();
          return;
        }
        session = next;
        reply('derived', session.publicKeys);
      } finally {
        deriving = false;
      }
    } else if (type === 'sign') {
      if (!session) throw new Error('Derive the signing keys first.');
      const signatures = session.sign(data.digest, (stage) => reply('signing-stage', { stage }));
      reply('signed', signatures);
    } else {
      throw new Error('Unknown signing request.');
    }
  } catch (error) {
    reply('error', { message: error.message });
  }
};

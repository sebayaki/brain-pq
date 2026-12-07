// SPDX-License-Identifier: BUSL-1.1
import { estimateInput } from './strength.mjs';

self.onmessage = ({ data: { id, pass, email, privateEmail } }) => {
  self.postMessage({ id, result: estimateInput(pass, email, privateEmail) });
};

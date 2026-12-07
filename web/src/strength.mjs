// SPDX-License-Identifier: BUSL-1.1
// A length/variety heuristic for feedback, not a password-cracking model.
const common = /password|passw[o0]rd|qwerty|letmein|welcome|iloveyou|abcdef|12345/i;
const variety = (s) => new Set([...s.toLowerCase()]).size;
export function estimateInput(passphrase, email, privateEmail) {
  const pass = passphrase.normalize('NFKC');
  if (!pass) return { level: 0, text: 'Guesswork estimate' };
  const words = pass.trim().split(/\s+/u);
  const repeated =
    /^(.)\1+$|^(.{2,8})\2{2,}$/u.test(pass) || new Set(words).size < words.length / 2;
  const weak = common.test(pass) || repeated || variety(pass) <= 3;
  let score = Math.min(5, Math.floor([...pass].length / 5), Math.ceil(variety(pass) / 3));
  if (weak) score = Math.min(score, 1);
  const mailbox = email.normalize('NFKC').trim().split('@');
  const local = (mailbox[0] || '').split('+')[0].toLowerCase();
  const independent =
    privateEmail &&
    mailbox.length === 2 &&
    mailbox[1].length > 0 &&
    local.length >= 5 &&
    variety(local) >= 4 &&
    !pass.toLowerCase().includes(local);
  const level = Math.max(1, Math.min(6, score + (independent ? 1 : 0)));
  const band = level <= 2 ? 'Low' : level <= 4 ? 'Moderate' : 'Higher';
  return { level, text: band + ' estimate' + (independent ? ' · private salt included' : '') };
}

// SPDX-License-Identifier: MIT
import { ZxcvbnFactory } from '@zxcvbn-ts/core';
import * as common from '@zxcvbn-ts/language-common';
import * as english from '@zxcvbn-ts/language-en';

const model = new ZxcvbnFactory({
  dictionary: { ...common.dictionary, ...english.dictionary },
  graphs: common.adjacencyGraphs,
  translations: english.translations,
  maxLength: 128,
});
const maxBits = 128;
const printable = /^[\x20-\x7e]+$/;
const displayNumber = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 2 });
// The model caps guesswork at 128 bits, which fits within nonillions of years.
const yearScales = ['', 'K', 'M', 'B', 'T', ' quadrillion', ' quintillion',
  ' sextillion', ' septillion', ' octillion', ' nonillion'];
const units = [
  [31557600, 'year'], [86400, 'day'], [3600, 'hour'], [60, 'minute'], [1, 'second'],
];

export function durationAtOneGuessPerSecond(bits) {
  const seconds = 2 ** bits;
  const [divisor, unit] = units.find(([size]) => seconds >= size);
  const value = Math.max(1, Math.round(seconds / divisor));
  if (unit === 'year' && value >= 100) {
    const rounded = Number(value.toPrecision(2));
    const scale = Math.floor(Math.log10(rounded) / 3);
    return '≈' + displayNumber.format(rounded / 1000 ** scale) + yearScales[scale] + ' years';
  }
  return '≈' + displayNumber.format(value) + ' ' + unit + (value === 1 ? '' : 's');
}

function bitsFor(text, hints) {
  return Math.min(maxBits, model.check(text, hints).guessesLog10 * Math.log2(10));
}

// Treat mailbox names and their components as known clues, even with credit switched off.
function words(text) {
  return text.toLowerCase().split(/[^a-z0-9]+/).filter(word => word.length >= 3);
}

export function estimateInput(passphrase, email = '', privateEmail = false) {
  const pass = passphrase.normalize('NFKC');
  if (!pass || pass.length > 128 || !printable.test(pass)) {
    return {
      level: 0, tone: 'neutral', bits: null, emailBits: 0,
      verdict: 'Outside model coverage',
      advice: pass.length > 128
        ? 'This model covers up to 128 characters. Recovery uses your entire passphrase.'
        : 'The dictionaries cover English and common passwords. Independently generated words make the strength of a new passphrase easier to estimate.',
      emailNote: 'Email credit is omitted outside model coverage.',
    };
  }

  const address = email.normalize('NFKC').trim().toLowerCase();
  const [mailbox, domain] = address.split('@');
  const alias = mailbox.split('+')[0].slice(0, 128);
  const hints = [alias, ...words(alias), ...words((domain || '').slice(0, 128))].filter(Boolean);
  const passBits = bitsFor(pass, hints);
  let emailBits = 0;
  let emailNote = 'The email is treated as a public salt.';
  if (privateEmail) {
    emailNote = 'No email credit. Use a distinct private mailbox name for this assumption.';
    if (address.length <= 128 && /^[^@\s]+@[^@\s]+$/.test(address) && printable.test(alias) && alias.length >= 5) {
      const name = alias.replace(/[^a-z0-9]/g, '');
      const phrase = pass.toLowerCase().replace(/[^a-z0-9]/g, '');
      const overlaps = !phrase || !name || name.includes(phrase) || phrase.includes(name) ||
        words(alias).some(word => phrase.includes(word)) || words(pass).some(word => name.includes(word));
      if (!overlaps) {
        emailBits = Math.min(32, bitsFor(alias, [pass, ...words(pass), ...words(domain)]), maxBits - passBits);
        emailNote = 'Private-email credit assumes an unknown, independent mailbox name. The domain, case and +tag add no credit. The allowance is capped at 32 bits.';
      }
    }
  }

  const bits = passBits + emailBits;
  const level = [20, 40, 64, 96].filter(threshold => bits >= threshold).length + 1;
  const verdict = ['Easy to guess', 'Within reach of guessing', 'More guessing effort',
    'Harder to guess', 'Very high estimated effort'][level - 1];
  let advice = 'Unexpected combinations help. Familiar quotes and personal details can still be guessed early.';
  if (passBits < 40) advice = 'For a new vault, add more independently generated words. Dates, names and familiar substitutions are often guessed early.';
  else if (level >= 4) advice = 'This estimate is most credible when your words or characters were chosen at random.';
  // The entry form asks for confirmation before it continues with a low estimate.
  const tone = level <= 2 ? 'low' : level === 3 ? 'middle' : 'high';
  return { level, tone, bits, emailBits, verdict, advice, duration: durationAtOneGuessPerSecond(bits), emailNote };
}

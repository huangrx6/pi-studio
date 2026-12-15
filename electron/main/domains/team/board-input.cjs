'use strict';

const canvas = require('./board-scene.v2.schema.json');
const validators = new Map();
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

// Both element unions have a distinct, required kind for every branch. Select
// that branch before validation so an arrow error never describes a zone.
function schemaIssue(schema, value) {
  if (!validators.has(schema)) {
    const Ajv = require('ajv/dist/2020');
    const defs = structuredClone(canvas.$defs);
    for (const union of [defs.element, defs.imageSlot.properties.annotations.items]) {
      union.type = 'object';
      union.discriminator = { propertyName: 'kind' };
    }
    validators.set(schema, new Ajv({ ownProperties: true, discriminator: true }).compile({ ...schema, $defs: defs }));
  }
  const validate = validators.get(schema);
  if (validate(value)) return null;
  const { instancePath, keyword, params } = validate.errors[0];
  // Only schema-defined names and array indices. Never include a tag value,
  // unknown property name or any of the model's text in diagnostics.
  const field = keyword === 'required' ? params.missingProperty : keyword === 'discriminator' ? 'kind' : '';
  return (instancePath + (field ? '/' + field : '') || '/') + ':' + keyword;
}

function cleanStr(value, maxLength) {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.replace(/\s+/g, ' ').trim();
  if (!trimmed) return undefined;
  if (trimmed.length <= maxLength || Array.from(trimmed).length <= maxLength) return trimmed;
  let text = '', size = 0;
  for (const { segment } of graphemes.segment(trimmed)) {
    size += Array.from(segment).length;
    if (size >= maxLength) break;
    text += segment;
  }
  return text.trimEnd() + '…';
}

// Accept a single complete object with a prose/fence wrapper. Only remove
// structural trailing commas. A widget, formula or caption is opaque text.
function parseJsonTolerant(raw) {
  if (typeof raw !== 'string') return null;
  const start = raw.search(/[{}\[\]]/);
  if (start < 0 || raw[start] !== '{') return null;
  const stack = [];
  let quoted = false, previous = '', chunk = start, json = '';
  for (let i = start; i < raw.length; i++) {
    const ch = raw[i];
    if (quoted) {
      if (ch === '\\') i++;
      else if (ch === '"') quoted = false;
      continue;
    }
    if (/\s/.test(ch)) continue;
    if (ch === '"') quoted = true;
    if (ch === '{' || ch === '[') {
      if (stack.length >= 12) return null;
      stack.push(ch === '{' ? '}' : ']');
    }
    if (ch === ',' && !'[{,'.includes(previous) && /^\s*[}\]]/.test(raw.slice(i + 1))) {
      json += raw.slice(chunk, i);
      chunk = i + 1;
    }
    if (ch === '}' || ch === ']') {
      if (stack.pop() !== ch) return null;
      if (!stack.length) {
        if (/[{}\[\]]/.test(raw.slice(i + 1))) return null;
        try { return JSON.parse(json + raw.slice(chunk, i + 1)); } catch { return null; }
      }
    }
    previous = ch;
  }
  return null;
}

// Do not use generic coercion: Number(null), Number(false) and Number(' ')
// all produce a plausible but incorrect zero.
function decimal(value) {
  if (typeof value !== 'string' || !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())) return value;
  const number = Number(value);
  return Number.isFinite(number) ? number : value;
}

module.exports = { cleanStr, decimal, parseJsonTolerant, schemaIssue };

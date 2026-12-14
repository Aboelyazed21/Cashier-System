'use strict';
/*
 * Contract guard: the handler table must only reach service functions that services.js actually
 * exports. A name that is defined but never exported looks fine in review and throws
 * "is not a function" the moment someone clicks the button.
 * Run with `npm test`.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const HANDLERS = fs.readFileSync(path.join(ROOT, 'src', 'handlers.js'), 'utf8');
const services = require('../src/services');

test('every service function the handlers call is exported', () => {
  const called = new Set();
  for (const m of HANDLERS.matchAll(/\bS\.([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)) called.add(m[1]);
  assert.ok(called.size > 10, 'the handler table was parsed (' + called.size + ' service calls found)');
  const missing = [...called].filter((name) => typeof services[name] !== 'function');
  assert.deepStrictEqual(missing, [], 'handlers call service functions that are not exported: ' + missing.join(', '));
});

test('every action the renderer calls exists in the handler table', () => {
  const APP = fs.readFileSync(path.join(ROOT, 'renderer', 'app.js'), 'utf8');
  /* the handler table: every 'a.b': key in handlers.js */
  const defined = new Set();
  for (const m of HANDLERS.matchAll(/'([a-z_]+(?:\.[a-zA-Z_]+)+)'\s*:/g)) defined.add(m[1]);
  assert.ok(defined.size > 30, 'the handler table was parsed (' + defined.size + ' actions found)');

  /* every literal api('a.b', ...) call in the renderer */
  const called = new Set();
  for (const m of APP.matchAll(/\bapi\(\s*'([a-z_]+(?:\.[a-zA-Z_]+)+)'/g)) called.add(m[1]);
  assert.ok(called.size > 30, 'the renderer was parsed (' + called.size + ' action calls found)');

  const missing = [...called].filter((name) => !defined.has(name));
  assert.deepStrictEqual(missing, [], 'the renderer calls actions that no handler defines: ' + missing.join(', '));
});

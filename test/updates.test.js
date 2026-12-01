'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { newer } = require('../src/main/updates');

test('semver comparison for update notice', () => {
  assert.strictEqual(newer('0.2.0', '0.1.0'), true);
  assert.strictEqual(newer('v0.10.0', '0.9.9'), true);
  assert.strictEqual(newer('0.2.0', '0.2.0'), false);
  assert.strictEqual(newer('0.1.9', '0.2.0'), false);
  assert.strictEqual(newer('1.0.0', '0.99.99'), true);
});

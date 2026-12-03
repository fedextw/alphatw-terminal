const assert = require('node:assert/strict');
const test = require('node:test');
const handler = require('../api/notify-test.js');

test('public live-test endpoint is disabled and never makes a delivery request', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('no calls allowed'));
  let status;
  const res = { setHeader() {}, status(code) {status = code; return this;}, json(body) {return body;} };
  const result = await handler({method: 'POST'}, res);
  assert.equal(status, 410);
  assert.equal(result.ok, false);
  assert.equal(fetch.mock.callCount(), 0);
});

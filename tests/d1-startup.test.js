require('dotenv').config({ quiet: true });

const test = require('node:test');
const assert = require('node:assert/strict');
const { start, d1 } = require('../server');
const { D1Error } = require('../lib/d1-client');

test('server refuses to open a listener when D1 cannot be reached', async () => {
  const originalFetch = d1.fetchImpl;
  d1.fetchImpl = async () => { throw new Error('unreachable'); };
  try {
    await assert.rejects(start({ listenPort: 0 }), D1Error);
  } finally {
    d1.fetchImpl = originalFetch;
  }
});

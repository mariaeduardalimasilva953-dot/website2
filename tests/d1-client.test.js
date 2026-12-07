const test = require('node:test');
const assert = require('node:assert/strict');
const { D1Client, D1Error } = require('../lib/d1-client');

function response(result, status = 200, success = true) {
  return {
    ok: status >= 200 && status < 300,
    json: async () => ({ success, result })
  };
}

test('D1 client sends parameterized SQL and maps row and mutation results', async () => {
  const requests = [];
  const client = new D1Client({
    accountId: 'account',
    databaseId: 'database',
    apiToken: 'token',
    fetchImpl: async (url, options) => {
      requests.push({ url, options, body: JSON.parse(options.body) });
      return response([{ results: [{ id: 7 }], success: true, meta: { changes: 1, last_row_id: 7 } }]);
    }
  });

  assert.deepEqual(await client.first('SELECT * FROM products WHERE name = ?', ['quoted value']), { id: 7 });
  assert.deepEqual(await client.run('INSERT INTO products(name) VALUES (?)', ['quoted value']), {
    changes: 1,
    lastInsertRowid: 7,
    results: [{ id: 7 }]
  });
  assert.deepEqual(requests[0].body, { sql: 'SELECT * FROM products WHERE name = ?', params: ['quoted value'] });
  assert.equal(requests.length, 2);
});

test('D1 batch uses the REST batch payload and preserves statement results', async () => {
  let sent;
  const client = new D1Client({
    accountId: 'account',
    databaseId: 'database',
    apiToken: 'token',
    fetchImpl: async (_url, options) => {
      sent = JSON.parse(options.body);
      return response([
        { results: [], success: true, meta: { changes: 1 } },
        { results: [{ count: 1 }], success: true, meta: { changes: 0 } }
      ]);
    }
  });

  const results = await client.batch([
    { sql: 'INSERT INTO categories(name) VALUES (?)', params: ['Food'] },
    { sql: 'SELECT COUNT(*) AS count FROM categories' }
  ]);
  assert.equal(sent.batch.length, 2);
  assert.deepEqual(results[1].results[0], { count: 1 });
});

test('D1 client rejects missing credentials and failed or unreachable D1', async () => {
  const missing = new D1Client({});
  await assert.rejects(missing.first('SELECT 1'), D1Error);

  const failed = new D1Client({
    accountId: 'account',
    databaseId: 'database',
    apiToken: 'token',
    fetchImpl: async () => response([], 200, false)
  });
  await assert.rejects(failed.first('SELECT 1'), D1Error);

  const unreachable = new D1Client({
    accountId: 'account',
    databaseId: 'database',
    apiToken: 'token',
    fetchImpl: async () => { throw new Error('network failure'); }
  });
  await assert.rejects(unreachable.first('SELECT 1'), D1Error);
});

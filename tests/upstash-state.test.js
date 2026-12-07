const test = require('node:test');
const assert = require('node:assert/strict');
const { createRedisStateStore, RedisStateError } = require('../lib/upstash-state');

function createUpstashMock() {
  const values = new Map();
  const fetchImpl = async endpoint => {
    const url = new URL(endpoint);
    const [command, ...args] = url.pathname.slice(1).split('/').map(decodeURIComponent);
    let result;
    if (command === 'SET') {
      values.set(args[0], args[1]);
      result = 'OK';
    } else if (command === 'GET') {
      result = values.get(args[0]) ?? null;
    } else if (command === 'GETDEL') {
      result = values.get(args[0]) ?? null;
      values.delete(args[0]);
    } else if (command === 'DEL') {
      result = Number(values.delete(args[0]));
    }
    return { ok: true, json: async () => ({ result }) };
  };
  return { values, fetchImpl };
}

test('shares expiring confirmation state across independent store instances', async () => {
  const { fetchImpl } = createUpstashMock();
  const requestStore = createRedisStateStore({ url: 'https://redis.example/', token: 'test', fetchImpl });
  const confirmationStore = createRedisStateStore({ url: 'https://redis.example/', token: 'test', fetchImpl });

  await requestStore.save('pending:token', { userId: 7, operation: 'update_product' }, 600);

  assert.deepEqual(await confirmationStore.read('pending:token'), {
    userId: 7,
    operation: 'update_product'
  });
});

test('consumes a confirmation only once under concurrent requests', async () => {
  const { fetchImpl } = createUpstashMock();
  const firstInstance = createRedisStateStore({ url: 'https://redis.example', token: 'test', fetchImpl });
  const secondInstance = createRedisStateStore({ url: 'https://redis.example', token: 'test', fetchImpl });
  await firstInstance.save('pending:token', { operation: 'delete_product' }, 600);

  const results = await Promise.all([
    firstInstance.consume('pending:token'),
    secondInstance.consume('pending:token')
  ]);

  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(await firstInstance.read('pending:token'), null);
});

test('fails explicitly when Upstash is unavailable or state is malformed', async () => {
  const unavailable = createRedisStateStore({ url: '', token: '' });
  await assert.rejects(unavailable.save('pending:token', {}, 60), RedisStateError);

  const malformed = createRedisStateStore({
    url: 'https://redis.example',
    token: 'test',
    fetchImpl: async () => ({ ok: true, json: async () => ({ result: '{' }) })
  });
  await assert.rejects(malformed.read('pending:token'), RedisStateError);
});

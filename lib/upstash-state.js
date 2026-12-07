class RedisStateError extends Error {
  constructor() {
    super('Upstash Redis is unavailable');
    this.name = 'RedisStateError';
    this.statusCode = 503;
  }
}

function createRedisStateStore({ url, token, fetchImpl = fetch }) {
  async function command(name, args = []) {
    if (!url || !token) throw new RedisStateError();
    try {
      const endpoint = `${url.replace(/\/+$/, '')}/${encodeURIComponent(name)}${args.length
        ? `/${args.map(value => encodeURIComponent(String(value))).join('/')}`
        : ''}`;
      const response = await fetchImpl(endpoint, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(5000)
      });
      const data = await response.json();
      if (!response.ok || data?.error) throw new RedisStateError();
      return data;
    } catch {
      throw new RedisStateError();
    }
  }

  return {
    async save(key, value, ttlSeconds) {
      const result = await command('SET', [key, JSON.stringify(value), 'EX', ttlSeconds]);
      if (result.result !== 'OK') throw new RedisStateError();
    },
    async read(key) {
      const result = await command('GET', [key]);
      if (result.result == null) return null;
      try {
        return JSON.parse(result.result);
      } catch {
        throw new RedisStateError();
      }
    },
    async consume(key) {
      const result = await command('GETDEL', [key]);
      if (result.result == null) return null;
      try {
        return JSON.parse(result.result);
      } catch {
        throw new RedisStateError();
      }
    },
    async delete(key) {
      await command('DEL', [key]);
    }
  };
}

module.exports = { createRedisStateStore, RedisStateError };

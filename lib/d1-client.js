class D1Error extends Error {
  constructor(message = 'Cloudflare D1 is unavailable') {
    super(message);
    this.name = 'D1Error';
    this.statusCode = 503;
  }
}

class D1Client {
  constructor({ accountId, databaseId, apiToken, fetchImpl = globalThis.fetch, timeoutMs = 10000 }) {
    this.accountId = accountId;
    this.databaseId = databaseId;
    this.apiToken = apiToken;
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
  }

  get configured() {
    return Boolean(this.accountId && this.databaseId && this.apiToken);
  }

  async request(payload, expectedResults = 1, timeoutMs = this.timeoutMs) {
    if (!this.configured) throw new D1Error('Cloudflare D1 is not configured');
    let response;
    try {
      response = await this.fetchImpl(
        `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(this.accountId)}/d1/database/${encodeURIComponent(this.databaseId)}/query`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.apiToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(timeoutMs)
        }
      );
      const data = await response.json();
      if (!response.ok || data?.success !== true || !Array.isArray(data.result) || data.result.length !== expectedResults) {
        throw new D1Error();
      }
      if (data.result.some(result => result?.success === false)) throw new D1Error();
      return data.result;
    } catch (error) {
      if (error instanceof D1Error) throw error;
      throw new D1Error();
    }
  }

  async all(sql, params = []) {
    const [result] = await this.request({ sql, params });
    if (!Array.isArray(result?.results)) throw new D1Error();
    return result.results;
  }

  async first(sql, params = []) {
    return (await this.all(sql, params))[0];
  }

  async run(sql, params = []) {
    const [result] = await this.request({ sql, params });
    return {
      changes: Number(result?.meta?.changes || 0),
      lastInsertRowid: result?.meta?.last_row_id ?? null,
      results: result?.results || []
    };
  }

  async batch(statements, { timeoutMs = this.timeoutMs } = {}) {
    if (!Array.isArray(statements) || statements.length === 0) return [];
    return this.request({
      batch: statements.map(({ sql, params = [] }) => ({ sql, params }))
    }, statements.length, timeoutMs);
  }
}

module.exports = { D1Client, D1Error };

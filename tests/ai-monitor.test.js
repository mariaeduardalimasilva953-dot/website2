const test = require('node:test');
const assert = require('node:assert/strict');
const {
  AiProviderError,
  AiResponseError,
  classifyHttpError,
  getModelChain,
  requestGroqWithFallback,
  sanitizeProviderMessage
} = require('../lib/ai-monitor');

const jsonResponse = (status, data, headers = {}) => new Response(JSON.stringify(data), { status, headers });
const success = (content = 'ok', usage = { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 }) =>
  jsonResponse(200, { choices: [{ message: { content } }], usage });

function requestOptions(payload = {}) {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  };
}

test('records token usage and returns a successful primary-model response', async () => {
  const records = [];
  const result = await requestGroqWithFallback({
    endpoint: 'https://provider.invalid/chat',
    apiKey: 'not-logged',
    primaryModel: 'qwen/qwen3.8-27b',
    fallbackModels: ['openai/gpt-oss-20b'],
    feature: 'chat',
    buildRequest: model => requestOptions({ model }),
    fetchImpl: async () => success(),
    recordAttempt: async record => records.push(record)
  });

  assert.equal(result.model, 'qwen/qwen3.8-27b');
  assert.equal(records.length, 1);
  assert.equal(records[0].status, 'success');
  assert.equal(records[0].inputTokens, 11);
  assert.equal(records[0].outputTokens, 7);
  assert.equal(records[0].totalTokens, 18);
  assert.equal(records[0].fallbackTriggered, false);
});

test('falls back once per candidate on a rate limit and records the model transition', async () => {
  const records = [];
  const requestedModels = [];
  const result = await requestGroqWithFallback({
    endpoint: 'https://provider.invalid/chat',
    apiKey: 'not-logged',
    primaryModel: 'qwen/qwen3.8-27b',
    fallbackModels: ['openai/gpt-oss-20b', 'openai/gpt-oss-safeguard-20b'],
    feature: 'chat',
    buildRequest: model => {
      requestedModels.push(model);
      return requestOptions({ model });
    },
    fetchImpl: async (_url, options) => {
      const model = JSON.parse(options.body).model;
      return model === 'qwen/qwen3.8-27b'
        ? jsonResponse(429, { error: { message: 'rate limit' } })
        : success();
    },
    recordAttempt: async record => records.push(record)
  });

  assert.equal(result.model, 'openai/gpt-oss-20b');
  assert.deepEqual(requestedModels, ['qwen/qwen3.8-27b', 'openai/gpt-oss-20b']);
  assert.equal(records[0].fallbackTriggered, true);
  assert.equal(records[0].fallbackModel, 'openai/gpt-oss-20b');
  assert.equal(records[1].status, 'success');
  assert.equal(records[1].attempt, 2);
});

test('stops after the configured models fail without retrying indefinitely', async () => {
  const records = [];
  let fetchCount = 0;
  await assert.rejects(requestGroqWithFallback({
    endpoint: 'https://provider.invalid/chat',
    apiKey: 'not-logged',
    primaryModel: 'qwen/qwen3.8-27b',
    fallbackModels: ['openai/gpt-oss-20b', 'openai/gpt-oss-safeguard-20b'],
    feature: 'chat',
    buildRequest: model => requestOptions({ model }),
    fetchImpl: async () => {
      fetchCount += 1;
      return jsonResponse(503, { error: { message: 'provider unavailable' } });
    },
    recordAttempt: async record => records.push(record)
  }), error => error instanceof AiProviderError && error.errorType === 'provider_unavailable');
  assert.equal(fetchCount, 3);
  assert.equal(records.length, 3);
  assert.equal(records.at(-1).fallbackTriggered, false);
});

test('does not retry a rejected API key against other models', async () => {
  const records = [];
  let fetchCount = 0;
  await assert.rejects(requestGroqWithFallback({
    endpoint: 'https://provider.invalid/chat',
    apiKey: 'not-logged',
    primaryModel: 'qwen/qwen3.8-27b',
    fallbackModels: ['openai/gpt-oss-20b'],
    feature: 'chat',
    buildRequest: model => requestOptions({ model }),
    fetchImpl: async () => {
      fetchCount += 1;
      return jsonResponse(401, { error: { message: 'invalid api key' } });
    },
    recordAttempt: async record => records.push(record)
  }), error => error instanceof AiProviderError && error.errorType === 'invalid_api_key');
  assert.equal(fetchCount, 1);
  assert.equal(records[0].fallbackTriggered, false);
});

test('switches away from an unavailable model without retrying the same identifier', async () => {
  const records = [];
  const requestedModels = [];
  const result = await requestGroqWithFallback({
    endpoint: 'https://provider.invalid/chat',
    apiKey: 'not-logged',
    primaryModel: 'qwen/qwen3.8-27b',
    fallbackModels: ['openai/gpt-oss-20b'],
    feature: 'chat',
    buildRequest: model => {
      requestedModels.push(model);
      return requestOptions({ model });
    },
    fetchImpl: async (_url, options) => {
      const model = JSON.parse(options.body).model;
      return model === 'qwen/qwen3.8-27b'
        ? jsonResponse(404, { error: { message: 'model not found' } })
        : success();
    },
    recordAttempt: async record => records.push(record)
  });

  assert.equal(result.model, 'openai/gpt-oss-20b');
  assert.deepEqual(requestedModels, ['qwen/qwen3.8-27b', 'openai/gpt-oss-20b']);
  assert.equal(records[0].errorType, 'model_not_found');
  assert.equal(records[0].fallbackModel, 'openai/gpt-oss-20b');
});

test('classifies timeout, invalid model, malformed and empty responses', async () => {
  assert.equal(classifyHttpError(400, 'model is not supported'), 'model_incompatible');
  assert.equal(classifyHttpError(400, 'invalid JSON body'), 'invalid_request');
  assert.equal(classifyHttpError(404, 'not found'), 'model_not_found');

  for (const [errorType, fetchImpl, validateResponse] of [
    ['timeout', async () => { const error = new Error('timeout'); error.name = 'TimeoutError'; throw error; }],
    ['invalid_response', async () => new Response('{not json}', { status: 200 })],
    ['empty_response', async () => success(''), async data => {
      if (!data.choices?.[0]?.message?.content) throw new AiResponseError('empty_response', 'empty');
    }]
  ]) {
    await assert.rejects(requestGroqWithFallback({
      endpoint: 'https://provider.invalid/chat',
      apiKey: 'not-logged',
      primaryModel: 'qwen/qwen3.8-27b',
      fallbackModels: [],
      feature: 'chat',
      buildRequest: model => requestOptions({ model }),
      fetchImpl,
      validateResponse,
      recordAttempt: async () => {}
    }), error => error instanceof AiProviderError && error.errorType === errorType);
  }
});

test('sanitizes credentials and removes duplicate fallback models', () => {
  assert.doesNotMatch(sanitizeProviderMessage('Bearer abc gsk_secret authorization: token'), /abc|gsk_secret|token$/);
  assert.deepEqual(getModelChain('qwen', ['qwen', 'openai/gpt-oss-20b', 'openai/gpt-oss-20b']), ['qwen', 'openai/gpt-oss-20b']);
});

test('monitoring persistence failures do not replace provider success or stop fallback', async () => {
  const monitoringErrors = [];
  const result = await requestGroqWithFallback({
    endpoint: 'https://provider.invalid/chat',
    apiKey: 'not-logged',
    primaryModel: 'qwen/qwen3.8-27b',
    fallbackModels: ['openai/gpt-oss-20b'],
    feature: 'chat',
    buildRequest: model => requestOptions({ model }),
    fetchImpl: async (_url, options) => JSON.parse(options.body).model === 'qwen/qwen3.8-27b'
      ? jsonResponse(429, { error: { message: 'rate limit' } })
      : success(),
    recordAttempt: async () => { throw new Error('D1 unavailable'); },
    onMonitoringError: async (error, record) => monitoringErrors.push({ error, record })
  });

  assert.equal(result.model, 'openai/gpt-oss-20b');
  assert.equal(result.attempts.length, 2);
  assert.equal(monitoringErrors.length, 2);
  assert.equal(monitoringErrors[0].record.errorType, 'rate_limit');
});

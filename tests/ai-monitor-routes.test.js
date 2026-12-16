require('dotenv').config({ quiet: true });

const test = require('node:test');
const assert = require('node:assert/strict');
const { app, d1 } = require('../server');

const primaryModel = process.env.GROQ_MODEL || 'llama-3.3-70b-versatile';
const fallbackModel = 'openai/gpt-oss-20b';
const baseLog = {
  id: 'log-fallback',
  operation_id: 'operation-1',
  correlation_id: 'correlation-1',
  request_id: 'request-1',
  provider_request_id: 'provider-request-1',
  provider: 'groq',
  model: fallbackModel,
  response_model: fallbackModel,
  feature: 'chat',
  status: 'success',
  final_response_delivered: 1,
  http_status: 200,
  duration_ms: 41,
  input_tokens: 17,
  output_tokens: 8,
  total_tokens: 25,
  fallback_triggered: 0,
  fallback_used: 1,
  fallback_model: fallbackModel,
  error_type: null,
  error_message: null,
  conversation_id: 'conversation-1',
  attempt: 2,
  created_at: '2026-12-16 00:01:00.000'
};
const failedPrimaryLog = {
  ...baseLog,
  id: 'log-primary-failure',
  request_id: 'request-0',
  provider_request_id: 'provider-request-0',
  model: primaryModel,
  response_model: null,
  status: 'error',
  final_response_delivered: 1,
  http_status: 429,
  duration_ms: 20,
  input_tokens: null,
  output_tokens: null,
  total_tokens: null,
  fallback_triggered: 1,
  fallback_used: 0,
  fallback_model: fallbackModel,
  error_type: 'rate_limit',
  error_message: 'rate limit',
  attempt: 1,
  created_at: '2026-12-16 00:00:59.000'
};
const stats = {
  total_calls: 2,
  successful_calls: 1,
  failed_calls: 1,
  success_rate: 50,
  total_tokens: 25,
  average_duration_ms: 31,
  fallback_count: 1,
  transcription_count: 0,
  transcription_errors: 0,
  transcription_average_duration_ms: 0,
  translation_errors: 0,
  last_success_at: baseLog.created_at,
  last_failure_at: failedPrimaryLog.created_at
};

function providerResponse(sql, params) {
  if (sql.includes('FROM sessions WHERE token')) {
    return [{ token: params[0], user_id: params[0] === 'admin-session' ? 'admin' : 'regular', expires_at: Date.now() + 60000 }];
  }
  if (sql.includes('FROM users WHERE id')) {
    return [{ id: params[0], is_admin: params[0] === 'admin' ? 1 : 0 }];
  }
  if (sql.includes('AS total_calls')) return [stats];
  if (sql.includes('SELECT operation_id, correlation_id, provider, model')) {
    return [failedPrimaryLog, baseLog];
  }
  if (sql.includes('SELECT model, response_model, status, error_type, created_at')) {
    const model = params[0];
    if (model === primaryModel) {
      return [{ model, response_model: null, status: 'error', error_type: 'rate_limit', created_at: failedPrimaryLog.created_at }];
    }
    if (model === fallbackModel) {
      return [{ model, response_model: model, status: 'success', error_type: null, created_at: baseLog.created_at }];
    }
    return [];
  }
  if (sql.includes('SELECT COUNT(*) AS total')) return [{ total: 1 }];
  if (sql.includes('SELECT id, operation_id, correlation_id, request_id')) return [failedPrimaryLog];
  return [];
}

test('AI monitoring endpoints require an authenticated administrator and expose real fallback details', async () => {
  const originalFetch = d1.fetchImpl;
  let currentStats = stats;
  let currentLogs = [failedPrimaryLog, baseLog];
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const address = server.address();
  const url = `http://127.0.0.1:${address.port}`;

  d1.fetchImpl = async (_url, options) => {
    const payload = JSON.parse(options.body);
    const statements = payload.batch || [payload];
    const results = statements.map(statement => ({
      success: true,
      results: statement.sql.includes('AS total_calls')
        ? forceIncompleteMonitoring ? [] : [currentStats]
        : statement.sql.includes('SELECT operation_id, correlation_id, provider, model')
          ? currentLogs
          : providerResponse(statement.sql, statement.params || [])
    }));
    return new Response(JSON.stringify({ success: true, result: results }), { status: 200 });
  };

  let forceIncompleteMonitoring = false;
  try {
    const unauthenticated = await fetch(`${url}/api/admin/ai/logs`);
    assert.equal(unauthenticated.status, 401);

    const nonAdmin = await fetch(`${url}/api/admin/ai/logs`, {
      headers: { Cookie: 'lucro_session=regular-session' }
    });
    assert.equal(nonAdmin.status, 403);

    const monitoringResponse = await fetch(`${url}/api/admin/ai/monitoring`, {
      headers: { Cookie: 'lucro_session=admin-session' }
    });
    assert.equal(monitoringResponse.status, 200, await monitoringResponse.clone().text());
    const monitoring = await monitoringResponse.json();
    assert.equal(monitoring.summary.status, 'degraded');
    assert.equal(monitoring.summary.totalCalls, 2);
    assert.equal(monitoring.summary.fallbackCount, 1);
    assert.match(monitoring.summary.alert.message, /fallback/i);
    assert.equal(monitoring.models[0].status, 'error');
    assert.equal(monitoring.models[1].status, 'success');

    const recoveredLog = {
      ...baseLog,
      id: 'log-recovered',
      operation_id: 'operation-2',
      correlation_id: 'correlation-2',
      created_at: '2026-12-16 00:02:00.000'
    };
    currentLogs = [recoveredLog, baseLog, failedPrimaryLog];
    currentStats = { ...stats, total_calls: 3, successful_calls: 2, success_rate: 66.7, last_success_at: recoveredLog.created_at };
    const recoveredResponse = await fetch(`${url}/api/admin/ai/monitoring`, {
      headers: { Cookie: 'lucro_session=admin-session' }
    });
    const recovered = await recoveredResponse.json();
    assert.equal(recovered.summary.status, 'healthy');
    assert.equal(recovered.summary.alert.type, 'recovered');

    const logsResponse = await fetch(`${url}/api/admin/ai/logs?model=${encodeURIComponent(primaryModel)}&status=error`, {
      headers: { Cookie: 'lucro_session=admin-session' }
    });
    assert.equal(logsResponse.status, 200);
    const logs = await logsResponse.json();
    assert.equal(logs.total, 1);
    assert.equal(logs.logs[0].error_type, 'rate_limit');
    assert.equal(logs.logs[0].fallback_model, fallbackModel);
    assert.equal(logs.logs[0].final_response_delivered, 1);

    forceIncompleteMonitoring = true;
    const invalidShapeResponse = await fetch(`${url}/api/admin/ai/monitoring`, {
      headers: { Cookie: 'lucro_session=admin-session' }
    });
    const invalidShape = await invalidShapeResponse.json();
    assert.equal(invalidShapeResponse.status, 500);
    assert.match(invalidShape.error, /D1 returned an incomplete result for AI monitoring/i);
  } finally {
    d1.fetchImpl = originalFetch;
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

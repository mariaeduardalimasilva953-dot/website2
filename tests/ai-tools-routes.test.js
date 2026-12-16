require('dotenv').config({ quiet: true });

const test = require('node:test');
const assert = require('node:assert/strict');
const { app, d1, pendingState } = require('../server');

const monitoringColumns = [
  'id', 'operation_id', 'correlation_id', 'request_id', 'provider_request_id', 'provider', 'model',
  'response_model', 'feature', 'status', 'final_response_delivered', 'http_status', 'duration_ms',
  'input_tokens', 'output_tokens', 'total_tokens', 'fallback_triggered', 'fallback_used', 'fallback_model',
  'error_type', 'error_message', 'conversation_id', 'attempt', 'created_at'
];

test('resolves a named product through multiple tool rounds and confirms a verified deletion naturally', async () => {
  const originalD1Fetch = d1.fetchImpl;
  const originalFetch = global.fetch;
  const originalStateMethods = Object.fromEntries(['save', 'read', 'consume', 'delete'].map(name => [name, pendingState[name]]));
  const originalApiKey = process.env.GROQ_API_KEY;
  const state = {
    product: {
      id: 45,
      identifier: 'TEST-45',
      name: 'Pão de queijo',
      description: '',
      category_id: null,
      category: null,
      unit: 'un',
      quantity: 12,
      manual_price: 0,
      desired_margin: 30,
      archived: 0,
      deleted: 0
    },
    threads: new Set(),
    conversations: [],
    pending: new Map(),
    logs: [],
    failDelete: false
  };
  const providerRequests = [];

  function runStatement(sql, params = []) {
    if (/^CREATE TABLE|^CREATE INDEX|^ALTER TABLE/.test(sql)) return { success: true, results: [], meta: { changes: 0 } };
    if (sql.includes('PRAGMA table_info(ai_call_logs)')) return { success: true, results: monitoringColumns.map(name => ({ name })), meta: { changes: 0 } };
    if (sql.includes('FROM sessions WHERE token')) {
      return { success: true, results: [{ token: params[0], user_id: 'admin', expires_at: Date.now() + 60000 }], meta: {} };
    }
    if (sql.includes('FROM users WHERE id')) {
      return { success: true, results: [{ id: params[0], is_admin: 1 }], meta: {} };
    }
    if (sql.includes('FROM conversations WHERE thread_id IS NULL')) return { success: true, results: [], meta: {} };
    if (sql.includes('INSERT INTO ai_threads')) {
      state.threads.add(params[0]);
      return { success: true, results: [], meta: { changes: 1 } };
    }
    if (sql.includes('FROM ai_threads WHERE id=? AND user_id=?')) {
      return { success: true, results: state.threads.has(params[0]) ? [{ id: params[0] }] : [], meta: {} };
    }
    if (sql.includes('INSERT INTO conversations')) {
      state.conversations.push({ role: params[0], content: params[1], thread_id: params[2], user_id: params[3] });
      return { success: true, results: [], meta: { changes: 1 } };
    }
    if (sql.includes('FROM conversations WHERE thread_id=? AND user_id=?')) {
      const rows = state.conversations
        .filter(row => row.thread_id === params[0] && row.user_id === params[1])
        .reverse()
        .map(({ role, content }) => ({ role, content }));
      return { success: true, results: rows, meta: {} };
    }
    if (sql.includes('FROM products p LEFT JOIN categories')) {
      if (sql.includes('p.id=?')) {
        return { success: true, results: state.product.id === params[0] && !state.product.deleted ? [{ ...state.product }] : [], meta: {} };
      }
      if (sql.includes('lower(p.name)=?')) {
        return { success: true, results: !state.product.deleted && state.product.name.toLowerCase() === params[0] ? [{ ...state.product }] : [], meta: {} };
      }
      if (sql.includes('lower(p.name) LIKE ?')) {
        return { success: true, results: !state.product.deleted && state.product.name.toLowerCase().includes(params[0].replaceAll('%', '')) ? [{ ...state.product }] : [], meta: {} };
      }
      return { success: true, results: state.product.deleted ? [] : [{ ...state.product }], meta: {} };
    }
    if (sql.includes('FROM costs WHERE product_id')) return { success: true, results: [], meta: {} };
    if (sql.includes('SELECT id, deleted FROM products WHERE id=?')) {
      return { success: true, results: [{ id: state.product.id, deleted: state.product.deleted }], meta: {} };
    }
    if (sql.includes('UPDATE products SET deleted=1')) {
      const changed = !state.failDelete && state.product.id === params[0] && !state.product.deleted;
      if (changed) state.product.deleted = 1;
      return { success: true, results: [], meta: { changes: changed ? 1 : 0 } };
    }
    if (sql.includes('INSERT INTO activity')) return { success: true, results: [], meta: { changes: 1 } };
    if (sql.includes('INSERT INTO ai_call_logs')) {
      const [id, operation_id, correlation_id, request_id, provider_request_id, provider, model, response_model,
        feature, status, final_response_delivered, http_status, duration_ms, input_tokens, output_tokens,
        total_tokens, fallback_triggered, fallback_used, fallback_model, error_type, error_message,
        conversation_id, attempt, created_at] = params;
      state.logs.push({
        id, operation_id, correlation_id, request_id, provider_request_id, provider, model, response_model,
        feature, status, final_response_delivered, http_status, duration_ms, input_tokens, output_tokens,
        total_tokens, fallback_triggered, fallback_used, fallback_model, error_type, error_message,
        conversation_id, attempt, created_at
      });
      return { success: true, results: [], meta: { changes: 1 } };
    }
    if (sql.includes('UPDATE ai_call_logs SET final_response_delivered=')) {
      for (const log of state.logs.filter(item => item.correlation_id === params[1])) log.final_response_delivered = params[0];
      return { success: true, results: [], meta: { changes: 1 } };
    }
    if (sql.startsWith('DELETE FROM ai_call_logs')) return { success: true, results: [], meta: { changes: 0 } };
    if (sql.includes('AS total_calls')) {
      const groqLogs = state.logs.filter(log => log.provider === 'groq');
      const successful = groqLogs.filter(log => log.status === 'success');
      const failed = groqLogs.filter(log => log.status === 'error');
      const lastSuccess = successful.at(-1)?.created_at || null;
      const lastFailure = failed.at(-1)?.created_at || null;
      return { success: true, results: [{
        total_calls: groqLogs.length,
        successful_calls: successful.length,
        failed_calls: failed.length,
        undelivered_count: groqLogs.filter(log => log.final_response_delivered === 0).length,
        success_rate: groqLogs.length ? Math.round(successful.length / groqLogs.length * 1000) / 10 : 0,
        input_tokens: groqLogs.reduce((sum, log) => sum + Number(log.input_tokens || 0), 0),
        output_tokens: groqLogs.reduce((sum, log) => sum + Number(log.output_tokens || 0), 0),
        total_tokens: groqLogs.reduce((sum, log) => sum + Number(log.total_tokens || 0), 0),
        average_duration_ms: groqLogs.length ? Math.round(groqLogs.reduce((sum, log) => sum + log.duration_ms, 0) / groqLogs.length) : 0,
        fallback_count: groqLogs.filter(log => log.fallback_used === 1).length,
        transcription_count: 0,
        transcription_errors: 0,
        transcription_average_duration_ms: 0,
        translation_errors: 0,
        internal_error_count: 0,
        last_success_at: lastSuccess,
        last_failure_at: lastFailure,
        last_backend_error_type: null,
        last_backend_error_at: null
      }], meta: {} };
    }
    if (sql.includes('SELECT operation_id, correlation_id, provider, model')) {
      return { success: true, results: [...state.logs].reverse(), meta: {} };
    }
    if (sql.includes('strftime')) return { success: true, results: [], meta: {} };
    if (sql.includes('GROUP BY error_type')) {
      const counts = new Map();
      for (const log of state.logs.filter(item => item.status === 'error' && item.error_type)) {
        counts.set(log.error_type, (counts.get(log.error_type) || 0) + 1);
      }
      return { success: true, results: [...counts].map(([error_type, count]) => ({ error_type, count })), meta: {} };
    }
    if (sql.includes('SELECT model, response_model, status, error_type, created_at')) {
      const latest = [...state.logs].reverse().find(log => log.model === params[0]);
      return { success: true, results: latest ? [{ model: latest.model, response_model: latest.response_model, status: latest.status, error_type: latest.error_type, created_at: latest.created_at }] : [], meta: {} };
    }
    if (sql.includes('SELECT COUNT(*) AS total')) {
      const matching = state.logs.filter(log => log.feature === 'chat');
      return { success: true, results: [{ total: matching.length }], meta: {} };
    }
    if (sql.includes('SELECT id, operation_id, correlation_id, request_id')) {
      return { success: true, results: [...state.logs].reverse(), meta: {} };
    }
    if (sql.includes('UPDATE ai_threads SET updated_at')) return { success: true, results: [], meta: { changes: 1 } };
    return { success: true, results: [], meta: {} };
  }

  d1.fetchImpl = async (_url, options) => {
    const payload = JSON.parse(options.body);
    const statements = payload.batch || [payload];
    return new Response(JSON.stringify({
      success: true,
      result: statements.map(statement => runStatement(statement.sql, statement.params || []))
    }), { status: 200 });
  };
  pendingState.save = async (key, value) => { state.pending.set(key, structuredClone(value)); };
  pendingState.read = async key => structuredClone(state.pending.get(key) || null);
  pendingState.consume = async key => {
    const value = state.pending.get(key) || null;
    state.pending.delete(key);
    return structuredClone(value);
  };
  pendingState.delete = async key => { state.pending.delete(key); };
  process.env.GROQ_API_KEY = 'test-key';
  global.fetch = async (input, options) => {
    const url = String(input);
    if (url.startsWith('https://api.groq.com/')) {
      const request = JSON.parse(options.body);
      providerRequests.push(request);
      if (providerRequests.length === 1) {
        return new Response(JSON.stringify({ error: { message: 'rate limit' } }), { status: 429, headers: { 'Content-Type': 'application/json' } });
      }
      const toolCall = providerRequests.length === 2
        ? { id: 'list-1', type: 'function', function: { name: 'list_products', arguments: '{}' } }
        : { id: 'delete-1', type: 'function', function: { name: 'delete_product', arguments: JSON.stringify({ name: 'Pão de queijo' }) } };
      return new Response(JSON.stringify({
        model: request.model,
        choices: [{ message: { role: 'assistant', content: null, tool_calls: [toolCall] } }],
        usage: { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 }
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url.startsWith('https://')) {
      const command = new URL(url).pathname.split('/').filter(Boolean)[0];
      return new Response(JSON.stringify({ result: command === 'KEYS' ? [] : 'OK' }), { status: 200 });
    }
    return originalFetch(input, options);
  };

  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const headers = { Cookie: 'lucro_session=admin-session', 'Content-Type': 'application/json' };

  try {
    const chatResponse = await fetch(`${url}/api/ai/chat`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ message: 'Exclua o pão de queijo do catálogo.' })
    });
    assert.equal(chatResponse.status, 200);
    const chat = await chatResponse.json();
    assert.equal(providerRequests.length, 3, 'the assistant should recover from rate limiting, look up the product, then prepare the operation');
    assert.ok(providerRequests[2].messages.some(message => message.role === 'tool' && message.content.includes('Pão de queijo')));
    assert.equal(chat.confirmations.length, 1);
    assert.equal(chat.confirmations[0].operation, 'delete_product');
    assert.match(chat.reply, /Preparei a exclusão de Pão de queijo/);
    assert.doesNotMatch(chat.reply, /delete_product|product_id|arguments|\{|\}/i);
    assert.equal(state.product.deleted, 0, 'the product must remain until confirmation');
    assert.equal(state.logs.length, 3, 'every real provider attempt, including the rate limit and fallback, must be logged remotely');
    assert.equal(state.logs[0].error_type, 'rate_limit');
    assert.equal(state.logs[0].fallback_model, 'openai/gpt-oss-20b');
    assert.equal(state.logs[1].fallback_used, 1);

    const confirmationResponse = await fetch(`${url}/api/ai/confirm/${chat.confirmations[0].id}`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ conversationId: chat.conversationId })
    });
    assert.equal(confirmationResponse.status, 200);
    const confirmation = await confirmationResponse.json();
    assert.equal(state.product.deleted, 1, 'the confirmed operation must change the product record');
    assert.equal(confirmation.message, 'O produto Pão de queijo foi excluído do catálogo com sucesso.');
    assert.doesNotMatch(confirmation.message, /delete_product|product_id|arguments|\{|\}/i);
    assert.ok(state.conversations.some(row => row.role === 'assistant' && row.content === confirmation.message));

    const historyResponse = await fetch(`${url}/api/ai/history?conversationId=${encodeURIComponent(chat.conversationId)}`, { headers });
    assert.equal(historyResponse.status, 200);
    const history = await historyResponse.json();
    assert.ok(history.some(row => row.content === confirmation.message));

    const monitoringResponse = await fetch(`${url}/api/admin/ai/monitoring`, { headers });
    assert.equal(monitoringResponse.status, 200);
    const monitoring = await monitoringResponse.json();
    assert.equal(monitoring.summary.totalCalls, 3);
    assert.equal(monitoring.summary.fallbackCount, 1);
    assert.equal(monitoring.summary.status, 'healthy');

    const logsResponse = await fetch(`${url}/api/admin/ai/logs?feature=chat`, { headers });
    assert.equal(logsResponse.status, 200);
    const logs = await logsResponse.json();
    assert.equal(logs.total, 3);
    assert.ok(logs.logs.filter(log => log.status === 'success').every(log => log.provider === 'groq' && log.total_tokens === 24));

    state.product.deleted = 0;
    state.failDelete = true;
    const failedPreparationResponse = await fetch(`${url}/api/ai/chat`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ message: 'Exclua o pão de queijo.' })
    });
    const failedPreparation = await failedPreparationResponse.json();
    const failedConfirmationResponse = await fetch(`${url}/api/ai/confirm/${failedPreparation.confirmations[0].id}`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ conversationId: failedPreparation.conversationId })
    });
    assert.equal(failedConfirmationResponse.status, 400);
    const failedConfirmation = await failedConfirmationResponse.json();
    assert.match(failedConfirmation.error, /não foi concluída/i);
    assert.doesNotMatch(failedConfirmation.error, /excluído com sucesso/i);
    assert.equal(state.product.deleted, 0, 'a failed delete must not change the product');
    assert.ok(state.logs.some(log => log.provider === 'luxus-backend' && log.feature === 'tool_execution' && log.status === 'error'));
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    d1.fetchImpl = originalD1Fetch;
    global.fetch = originalFetch;
    for (const [name, method] of Object.entries(originalStateMethods)) pendingState[name] = method;
    if (originalApiKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = originalApiKey;
  }
});

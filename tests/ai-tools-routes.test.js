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

test('prepares and verifies product creation across chat turns and confirms mutations naturally', async () => {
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
    existingCosts: [{ id: 1, product_id: 45, name: 'Massa', category: 'Ingredientes', value: 24, quantity: 1, unit: 'un', subtotal: 24 }],
    createdProducts: [],
    createdCosts: [],
    nextProductId: 46,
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
    if (sql.includes('INSERT INTO products(identifier,name,description,category_id,unit,quantity,manual_price,desired_margin)')) {
      const [identifier, name, description, category_id, unit, quantity, manual_price, desired_margin] = params;
      state.createdProducts.push({
        id: state.nextProductId++,
        identifier,
        name,
        description,
        category_id,
        category: null,
        unit,
        quantity,
        manual_price,
        desired_margin,
        archived: 0,
        deleted: 0,
        updated_at: '2026-12-16 00:00:00'
      });
      return { success: true, results: [], meta: { changes: 1 } };
    }
    if (sql.includes('INSERT INTO products(identifier,name,description,category_id,image_url,unit,quantity,manual_price,desired_margin,observations)')) {
      const [identifier, sourceId] = params;
      const source = [state.product, ...state.createdProducts].find(item => item.id === sourceId && !item.deleted);
      if (!source) return { success: true, results: [], meta: { changes: 0 } };
      state.createdProducts.push({
        ...source,
        id: state.nextProductId++,
        identifier,
        name: `${source.name} (cópia)`,
        deleted: 0,
        updated_at: '2026-12-16 00:00:00'
      });
      return { success: true, results: [], meta: { changes: 1 } };
    }
    if (sql.includes('INSERT INTO costs(product_id,name,category,value,quantity,unit,subtotal)')
      && sql.includes('SELECT id,?,?,?,?,?,? FROM products')) {
      const [name, category, value, quantity, unit, subtotal, identifier] = params;
      const product = state.createdProducts.find(item => item.identifier === identifier);
      if (product) state.createdCosts.push({ id: state.createdCosts.length + 1, product_id: product.id, name, category, value, quantity, unit, subtotal });
      return { success: true, results: [], meta: { changes: product ? 1 : 0 } };
    }
    if (sql.includes('INSERT INTO costs(product_id,name,category,value,quantity,unit,subtotal)')
      && sql.includes('SELECT (SELECT id FROM products WHERE identifier=?)')) {
      const [identifier, sourceId] = params;
      const product = state.createdProducts.find(item => item.identifier === identifier);
      const sourceCosts = [...state.existingCosts, ...state.createdCosts].filter(cost => cost.product_id === sourceId);
      for (const cost of sourceCosts) state.createdCosts.push({ ...cost, id: state.createdCosts.length + 1, product_id: product.id });
      return { success: true, results: [], meta: { changes: sourceCosts.length } };
    }
    if (sql.includes('FROM products WHERE identifier=? AND deleted=0')) {
      return { success: true, results: state.createdProducts.filter(item => item.identifier === params[0] && !item.deleted), meta: {} };
    }
    if (sql.includes('FROM products WHERE identifier=?')) {
      return { success: true, results: state.createdProducts.filter(item => item.identifier === params[0]), meta: {} };
    }
    if (sql.includes('UPDATE products SET name=COALESCE')) {
      const [name, descriptionChanged, description, categoryChanged, categoryId, quantity, manualPrice, margin, productId] = params;
      const product = [state.product, ...state.createdProducts].find(item => item.id === productId);
      if (!product || product.deleted) return { success: true, results: [], meta: { changes: 0 } };
      if (name !== null) product.name = name;
      if (descriptionChanged) product.description = description;
      if (categoryChanged) product.category_id = categoryId;
      if (quantity !== null) product.quantity = quantity;
      if (manualPrice !== null) product.manual_price = manualPrice;
      product.desired_margin = margin;
      return { success: true, results: [], meta: { changes: 1 } };
    }
    if (sql.includes('SELECT id, name, description, category_id, quantity, manual_price, desired_margin FROM products WHERE id=?')) {
      const product = [state.product, ...state.createdProducts].find(item => item.id === Number(params[0]) && !item.deleted);
      return { success: true, results: product ? [{ ...product }] : [], meta: {} };
    }
    if (sql.includes('DELETE FROM costs WHERE product_id=?')) {
      state.existingCosts = state.existingCosts.filter(cost => cost.product_id !== params[0]);
      state.createdCosts = state.createdCosts.filter(cost => cost.product_id !== params[0]);
      return { success: true, results: [], meta: { changes: 1 } };
    }
    if (sql.includes('INSERT INTO costs(product_id,name,category,value,quantity,unit,subtotal) VALUES')) {
      const [product_id, name, category, value, quantity, unit, subtotal] = params;
      const cost = { id: state.createdCosts.length + state.existingCosts.length + 1, product_id, name, category, value, quantity, unit, subtotal };
      (product_id === state.product.id ? state.existingCosts : state.createdCosts).push(cost);
      return { success: true, results: [], meta: { changes: 1 } };
    }
    if (sql.includes('FROM products p LEFT JOIN categories')) {
      if (/p\.id\s*=\s*\?/.test(sql)) {
        const product = [state.product, ...state.createdProducts].find(item => item.id === Number(params[0]) && !item.deleted);
        return { success: true, results: product ? [{ ...product }] : [], meta: {} };
      }
      if (sql.includes('lower(p.name)=?')) {
        const products = [state.product, ...state.createdProducts].filter(item => !item.deleted && item.name.toLowerCase() === params[0]);
        return { success: true, results: products.map(item => ({ ...item })), meta: {} };
      }
      if (sql.includes('lower(p.name) LIKE ?')) {
        const products = [state.product, ...state.createdProducts].filter(item => !item.deleted && item.name.toLowerCase().includes(params[0].replaceAll('%', '')));
        return { success: true, results: products.map(item => ({ ...item })), meta: {} };
      }
      return { success: true, results: [state.product, ...state.createdProducts].filter(item => !item.deleted).map(item => ({ ...item })), meta: {} };
    }
    if (sql.includes('FROM costs WHERE product_id')) {
      const productId = params[0];
      return { success: true, results: [...state.existingCosts, ...state.createdCosts].filter(cost => cost.product_id === productId), meta: {} };
    }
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
      let toolCall;
      if (request.tool_choice?.function?.name === 'create_product') {
        const latestUserMessage = request.messages.filter(item => item.role === 'user').at(-1)?.content || '';
        const args = /produto novo/i.test(latestUserMessage)
          ? {}
          : {
              name: latestUserMessage.match(/nome:\s*([^,]+)/i)?.[1]?.trim()
                || latestUserMessage.match(/chamado\s+([^,]+)/i)?.[1]?.trim()
                || 'Brownie em etapas',
              unit_cost: 4.5,
              manual_price: 9
            };
        toolCall = { id: `create-${providerRequests.length}`, type: 'function', function: { name: 'create_product', arguments: JSON.stringify(args) } };
      } else {
        const latestUserMessage = request.messages.filter(item => item.role === 'user').at(-1)?.content || '';
        if (/dupliq|duplic/i.test(latestUserMessage)) {
          toolCall = { id: 'duplicate-product', type: 'function', function: { name: 'duplicate_product', arguments: JSON.stringify({ name: 'Pão de queijo' }) } };
        } else if (providerRequests.length === 2) {
          toolCall = { id: 'list-1', type: 'function', function: { name: 'list_products', arguments: '{}' } };
        } else if (providerRequests.length <= 4) {
          toolCall = { id: `delete-${providerRequests.length}`, type: 'function', function: { name: 'delete_product', arguments: JSON.stringify({ name: 'Pão de queijo' }) } };
        } else if (request.messages.at(-1)?.role === 'tool') {
          return new Response(JSON.stringify({
            model: request.model,
            choices: [{ message: { role: 'assistant', content: 'Aqui está o resultado calculado com os dados do catálogo.' } }],
            usage: { prompt_tokens: 30, completion_tokens: 8, total_tokens: 38 }
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        } else if (/lucro|margem|calcule/i.test(latestUserMessage)) {
          toolCall = { id: 'calculate-profit', type: 'function', function: { name: 'calculate_profit', arguments: JSON.stringify({ name: 'Pão de queijo', quantity: 3 }) } };
        } else if (/atualize|altere|edite/i.test(latestUserMessage)) {
          toolCall = {
            id: 'update-costs',
            type: 'function',
            function: {
              name: 'update_product',
              arguments: JSON.stringify({
                name: 'Pão de queijo',
                changes: { manual_price: 12, costs: [{ name: 'Embalagem', category: 'Embalagens', value: 12, quantity: 1, unit: 'un' }] }
              })
            }
          };
        } else {
          toolCall = { id: 'list-products', type: 'function', function: { name: 'list_products', arguments: '{}' } };
        }
      }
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

    const directCreateResponse = await fetch(`${url}/api/ai/chat`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        message: 'Crie um produto chamado Brownie teste, com custo de R$ 4,50 e preço de venda de R$ 9,00.'
      })
    });
    assert.equal(directCreateResponse.status, 200);
    const directCreate = await directCreateResponse.json();
    assert.equal(providerRequests.at(-1).tool_choice.function.name, 'create_product');
    assert.equal(directCreate.confirmations.length, 1);
    assert.equal(directCreate.confirmations[0].operation, 'create_product');
    assert.equal(state.createdProducts.length, 0, 'the product must not be written before confirmation');

    const createConfirmationResponse = await fetch(`${url}/api/ai/confirm/${directCreate.confirmations[0].id}`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ conversationId: directCreate.conversationId })
    });
    assert.equal(createConfirmationResponse.status, 200, await createConfirmationResponse.clone().text());
    const createConfirmation = await createConfirmationResponse.json();
    assert.match(createConfirmation.message, /Brownie teste.*R\$\s?4,50.*R\$\s?9,00/);
    assert.equal(state.createdProducts.length, 1);

    const productsAfterReloadResponse = await fetch(`${url}/api/products?search=Brownie%20teste`, { headers });
    assert.equal(productsAfterReloadResponse.status, 200);
    const productsAfterReload = await productsAfterReloadResponse.json();
    assert.equal(productsAfterReload.length, 1);
    assert.equal(productsAfterReload[0].name, 'Brownie teste');
    assert.equal(productsAfterReload[0].unitCost, 4.5);
    assert.equal(productsAfterReload[0].salePrice, 9);

    const incompleteCreateResponse = await fetch(`${url}/api/ai/chat`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ message: 'Quero adicionar um produto novo.' })
    });
    assert.equal(incompleteCreateResponse.status, 200);
    const incompleteCreate = await incompleteCreateResponse.json();
    assert.equal(incompleteCreate.confirmations.length, 0);
    assert.match(incompleteCreate.reply, /nome do produto/);
    assert.match(incompleteCreate.reply, /custo de produção/);
    assert.match(incompleteCreate.reply, /preço de venda/);
    assert.equal(state.createdProducts.length, 1, 'incomplete details must not prepare or save a product');

    const completedFollowUpResponse = await fetch(`${url}/api/ai/chat`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        message: 'Nome: Brownie em etapas, custo: R$ 4,50 e preço: R$ 9,00.',
        conversationId: incompleteCreate.conversationId
      })
    });
    assert.equal(completedFollowUpResponse.status, 200);
    const completedFollowUp = await completedFollowUpResponse.json();
    assert.equal(providerRequests.at(-1).tool_choice.function.name, 'create_product');
    assert.equal(completedFollowUp.confirmations.length, 1);
    assert.equal(completedFollowUp.confirmations[0].target.name, 'Brownie em etapas');
    assert.equal(state.createdProducts.length, 1, 'a follow-up only prepares the operation');

    const followUpConfirmationResponse = await fetch(`${url}/api/ai/confirm/${completedFollowUp.confirmations[0].id}`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ conversationId: completedFollowUp.conversationId })
    });
    assert.equal(followUpConfirmationResponse.status, 200);
    const followUpConfirmation = await followUpConfirmationResponse.json();
    assert.match(followUpConfirmation.message, /Brownie em etapas.*R\$\s?4,50.*R\$\s?9,00/);
    assert.equal(state.createdProducts.length, 2);

    const cancelledCreateResponse = await fetch(`${url}/api/ai/chat`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        message: 'Crie um produto chamado Brownie cancelado, com custo de R$ 4,50 e preço de venda de R$ 9,00.'
      })
    });
    const cancelledCreate = await cancelledCreateResponse.json();
    assert.equal(cancelledCreate.confirmations.length, 1);
    const cancelResponse = await fetch(`${url}/api/ai/cancel/${cancelledCreate.confirmations[0].id}`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ conversationId: cancelledCreate.conversationId })
    });
    assert.equal(cancelResponse.status, 200);
    assert.match((await cancelResponse.json()).message, /cancelada/i);
    assert.equal(state.createdProducts.length, 2, 'cancelling must never write the pending product');

    const calculationResponse = await fetch(`${url}/api/ai/chat`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ message: 'Calcule o lucro de 3 pães de queijo.' })
    });
    assert.equal(calculationResponse.status, 200);
    const calculation = await calculationResponse.json();
    assert.equal(calculation.confirmations.length, 0);
    const calculationToolResult = providerRequests.at(-1).messages.find(item => item.role === 'tool').content;
    assert.match(calculationToolResult, /"product":"Pão de queijo"/);
    assert.match(calculationToolResult, /"quantity":3/);
    assert.match(calculationToolResult, /"unitCost":2/);

    const updateResponse = await fetch(`${url}/api/ai/chat`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ message: 'Atualize o preço e substitua os custos do pão de queijo.' })
    });
    assert.equal(updateResponse.status, 200);
    const update = await updateResponse.json();
    assert.equal(update.confirmations[0].operation, 'update_product');
    assert.equal(state.existingCosts[0].name, 'Massa', 'costs must not change before confirmation');

    const updateConfirmationResponse = await fetch(`${url}/api/ai/confirm/${update.confirmations[0].id}`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ conversationId: update.conversationId })
    });
    assert.equal(updateConfirmationResponse.status, 200, await updateConfirmationResponse.clone().text());
    assert.equal(state.product.manual_price, 12);
    assert.equal(state.existingCosts.length, 1);
    assert.equal(state.existingCosts[0].name, 'Embalagem');
    const updatedProductResponse = await fetch(`${url}/api/products?search=P%C3%A3o%20de%20queijo`, { headers });
    assert.equal(updatedProductResponse.status, 200, await updatedProductResponse.clone().text());
    const updatedProduct = (await updatedProductResponse.json()).find(product => product.id === 45);
    assert.equal(updatedProduct.manual_price, 12);
    assert.equal(updatedProduct.unitCost, 1);

    const duplicateResponse = await fetch(`${url}/api/ai/chat`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ message: 'Duplique o pão de queijo.' })
    });
    assert.equal(duplicateResponse.status, 200);
    const duplicate = await duplicateResponse.json();
    assert.equal(duplicate.confirmations[0]?.operation, 'duplicate_product', JSON.stringify(duplicate));
    assert.equal(state.createdProducts.length, 2, 'duplication must wait for confirmation');
    const duplicateConfirmationResponse = await fetch(`${url}/api/ai/confirm/${duplicate.confirmations[0].id}`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ conversationId: duplicate.conversationId })
    });
    assert.equal(duplicateConfirmationResponse.status, 200, await duplicateConfirmationResponse.clone().text());
    assert.match((await duplicateConfirmationResponse.json()).message, /duplicado com sucesso/);
    const duplicatedProduct = state.createdProducts.find(product => product.name === 'Pão de queijo (cópia)');
    assert.ok(duplicatedProduct, 'the confirmed duplicate must be persisted');
    assert.equal(state.createdCosts.filter(cost => cost.product_id === duplicatedProduct.id).length, 1);
    const duplicatedCatalogResponse = await fetch(`${url}/api/products?search=c%C3%B3pia`, { headers });
    assert.equal(duplicatedCatalogResponse.status, 200);
    assert.ok((await duplicatedCatalogResponse.json()).some(product => product.id === duplicatedProduct.id));
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    d1.fetchImpl = originalD1Fetch;
    global.fetch = originalFetch;
    for (const [name, method] of Object.entries(originalStateMethods)) pendingState[name] = method;
    if (originalApiKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = originalApiKey;
  }
});

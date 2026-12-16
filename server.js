require('dotenv').config();

const express = require('express');
const crypto = require('crypto');
const path = require('path');
const { round, calculateFinancials } = require('./lib/calculations');
const { naturalResponse } = require('./lib/ai-response');
const { MAX_AUDIO_BYTES, audioExtension, hasAudioSignature, needsPortugueseTranslation } = require('./lib/audio-transcription');
const { AiProviderError, AiResponseError, getModelChain, requestGroqWithFallback, sanitizeProviderMessage } = require('./lib/ai-monitor');
const { D1Client, D1Error } = require('./lib/d1-client');
const { createRedisStateStore, RedisStateError } = require('./lib/upstash-state');
const { jsPDF } = require('jspdf');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', 'no-store');
  next();
});

const d1 = new D1Client({
  accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
  databaseId: process.env.CLOUDFLARE_D1_DATABASE_ID,
  apiToken: process.env.CLOUDFLARE_API_TOKEN
});
// This adapter is asynchronous and sends every statement through D1's HTTP API.
const db = {
  prepare(sql) {
    return {
      get: (...params) => d1.first(sql, params),
      all: (...params) => d1.all(sql, params),
      run: (...params) => d1.run(sql, params)
    };
  }
};
const pendingState = createRedisStateStore({
  url: process.env.UPSTASH_REDIS_REST_URL,
  token: process.env.UPSTASH_REDIS_REST_TOKEN
});

const aiMonitoringTableSql = `CREATE TABLE IF NOT EXISTS ai_call_logs (
    id TEXT PRIMARY KEY,
    operation_id TEXT NOT NULL,
    correlation_id TEXT,
    request_id TEXT NOT NULL,
    provider_request_id TEXT,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    response_model TEXT,
    feature TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('success', 'error')),
    final_response_delivered INTEGER,
    http_status INTEGER,
    duration_ms INTEGER NOT NULL,
    input_tokens INTEGER,
    output_tokens INTEGER,
    total_tokens INTEGER,
    fallback_triggered INTEGER NOT NULL DEFAULT 0,
    fallback_used INTEGER NOT NULL DEFAULT 0,
    fallback_model TEXT,
    error_type TEXT,
    error_message TEXT,
    conversation_id TEXT,
    attempt INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  )`;
const aiMonitoringColumnDefinitions = {
  id: 'TEXT',
  operation_id: "TEXT NOT NULL DEFAULT ''",
  correlation_id: 'TEXT',
  request_id: "TEXT NOT NULL DEFAULT ''",
  provider_request_id: 'TEXT',
  provider: "TEXT NOT NULL DEFAULT 'groq'",
  model: "TEXT NOT NULL DEFAULT 'unknown'",
  response_model: 'TEXT',
  feature: "TEXT NOT NULL DEFAULT 'chat'",
  status: "TEXT NOT NULL DEFAULT 'error'",
  final_response_delivered: 'INTEGER',
  http_status: 'INTEGER',
  duration_ms: 'INTEGER NOT NULL DEFAULT 0',
  input_tokens: 'INTEGER',
  output_tokens: 'INTEGER',
  total_tokens: 'INTEGER',
  fallback_triggered: 'INTEGER NOT NULL DEFAULT 0',
  fallback_used: 'INTEGER NOT NULL DEFAULT 0',
  fallback_model: 'TEXT',
  error_type: 'TEXT',
  error_message: 'TEXT',
  conversation_id: 'TEXT',
  attempt: 'INTEGER NOT NULL DEFAULT 1',
  created_at: "TEXT NOT NULL DEFAULT ''"
};
const aiMonitoringIndexes = [
  'CREATE INDEX IF NOT EXISTS idx_ai_call_logs_created_at ON ai_call_logs(created_at)',
  'CREATE INDEX IF NOT EXISTS idx_ai_call_logs_model_status ON ai_call_logs(model, status)',
  'CREATE INDEX IF NOT EXISTS idx_ai_call_logs_feature ON ai_call_logs(feature)',
  'CREATE INDEX IF NOT EXISTS idx_ai_call_logs_correlation ON ai_call_logs(correlation_id, provider)',
  'CREATE INDEX IF NOT EXISTS idx_ai_call_logs_operation ON ai_call_logs(operation_id)'
];
let aiMonitoringSchemaPromise;

async function ensureAiMonitoringSchema() {
  if (!aiMonitoringSchemaPromise) {
    aiMonitoringSchemaPromise = (async () => {
      await d1.batch([{ sql: aiMonitoringTableSql }], { timeoutMs: 2500 });
      const columns = await d1.all('PRAGMA table_info(ai_call_logs)');
      const existing = new Set(columns.map(column => column.name));
      const missingColumns = Object.entries(aiMonitoringColumnDefinitions).filter(([name]) => !existing.has(name));
      const additions = missingColumns.map(([name, definition]) => ({ sql: `ALTER TABLE ai_call_logs ADD COLUMN ${name} ${definition}` }));
      if (additions.length) {
        try {
          await d1.batch(additions, { timeoutMs: 2500 });
        } catch (error) {
          const currentColumns = new Set((await d1.all('PRAGMA table_info(ai_call_logs)')).map(column => column.name));
          if (missingColumns.some(([name]) => !currentColumns.has(name))) throw error;
        }
      }
      await d1.batch(aiMonitoringIndexes.map(sql => ({ sql })), { timeoutMs: 2500 });
    })().catch(error => {
      aiMonitoringSchemaPromise = null;
      throw error;
    });
  }
  await aiMonitoringSchemaPromise;
}

function databaseTimestamp(value = new Date()) {
  return value.toISOString().replace('T', ' ').replace('Z', '');
}

async function recordAiAttempt(record) {
  await ensureAiMonitoringSchema();
  await d1.batch([
    {
      sql: `INSERT INTO ai_call_logs(
        id, operation_id, correlation_id, request_id, provider_request_id, provider, model, response_model, feature, status,
        final_response_delivered,
        http_status, duration_ms, input_tokens, output_tokens, total_tokens, fallback_triggered, fallback_used, fallback_model,
        error_type, error_message, conversation_id, attempt, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        crypto.randomUUID(), record.operationId, record.correlationId || null, record.requestId, record.providerRequestId,
        record.provider, record.model, record.responseModel || null, record.feature, record.status,
        record.finalResponseDelivered === undefined ? null : record.finalResponseDelivered ? 1 : 0,
        record.httpStatus, record.durationMs,
        record.inputTokens, record.outputTokens, record.totalTokens, record.fallbackTriggered ? 1 : 0,
        record.fallbackUsed ? 1 : 0, record.fallbackModel, record.errorType, record.errorMessage ? sanitizeProviderMessage(record.errorMessage) : null,
        record.conversationId || null, record.attempt, databaseTimestamp(new Date(record.createdAt))
      ]
    },
    { sql: "DELETE FROM ai_call_logs WHERE created_at < datetime('now', '-90 days')" }
  ], { timeoutMs: 2500 });
}

async function recordAiBackendFailure({ feature, errorType, errorMessage, model, conversationId, correlationId, durationMs = 0 }) {
  const operationId = crypto.randomUUID();
  const requestId = crypto.randomUUID();
  try {
    await recordAiAttempt({
      operationId,
      correlationId,
      requestId,
      providerRequestId: null,
      provider: 'luxus-backend',
      model: model || 'not_applicable',
      responseModel: null,
      feature,
      status: 'error',
      finalResponseDelivered: false,
      httpStatus: null,
      durationMs,
      inputTokens: null,
      outputTokens: null,
      totalTokens: null,
      fallbackTriggered: false,
      fallbackUsed: false,
      fallbackModel: null,
      errorType,
      errorMessage,
      conversationId,
      attempt: 1,
      createdAt: new Date().toISOString()
    });
  } catch (error) {
    reportAiMonitoringFailure(error, { requestId, feature, model, errorType });
  }
  return requestId;
}

function reportAiMonitoringFailure(error, record) {
  console.error('AI monitor persistence failed:', JSON.stringify({
    requestId: record.requestId || null,
    feature: record.feature || null,
    model: record.model || null,
    errorType: record.errorType || null,
    reason: sanitizeProviderMessage(error?.message || error?.name || 'Unknown monitoring error')
  }));
}

async function trackedGroqRequest({ endpoint = 'https://api.groq.com/openai/v1/chat/completions', feature, primaryModel, fallbackModels, conversationId, correlationId, timeoutMs, buildRequest, validateResponse }) {
  return requestGroqWithFallback({
    endpoint,
    apiKey: process.env.GROQ_API_KEY,
    primaryModel,
    fallbackModels,
    feature,
    conversationId,
    correlationId,
    timeoutMs,
    buildRequest,
    validateResponse,
    recordAttempt: async record => {
      await recordAiAttempt({ ...record, correlationId });
    },
    onMonitoringError: reportAiMonitoringFailure
  });
}

async function markAiResponseDelivered(correlationId, delivered) {
  if (!correlationId) return;
  try {
    await ensureAiMonitoringSchema();
    await d1.batch([{
      sql: "UPDATE ai_call_logs SET final_response_delivered=? WHERE correlation_id=? AND provider='groq'",
      params: [delivered ? 1 : 0, correlationId]
    }], { timeoutMs: 2500 });
  } catch (error) {
    reportAiMonitoringFailure(error, { correlationId, feature: 'chat', errorType: 'delivery_update_failed' });
  }
}

function validateChatCompletion(data) {
  const message = data?.choices?.[0]?.message;
  if (!message || (message.content !== null && message.content !== undefined && typeof message.content !== 'string')) {
    throw new AiResponseError('invalid_response', 'The provider response did not contain a valid chat message.', 200);
  }
  if (message.tool_calls !== undefined && !Array.isArray(message.tool_calls)) {
    throw new AiResponseError('invalid_response', 'The provider returned an invalid tool call list.', 200);
  }
  if (!String(message.content || '').trim() && !message.tool_calls?.length) {
    throw new AiResponseError('empty_response', 'The provider returned an empty chat message.', 200);
  }
  for (const call of message.tool_calls || []) {
    if (call?.type !== 'function' || typeof call.id !== 'string' || !call.id
      || typeof call.function?.name !== 'string' || typeof call.function?.arguments !== 'string') {
      throw new AiResponseError('tool_interpretation', 'A resposta da IA contém uma chamada de ferramenta inválida.', 200);
    }
    if (!aiTools.some(tool => tool.function.name === call.function.name)) {
      throw new AiResponseError('tool_interpretation', 'A resposta da IA contém uma ferramenta desconhecida.', 200);
    }
    try {
      const args = JSON.parse(call.function.arguments || '{}');
      if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Tool arguments must be an object.');
      validateToolArguments(call.function.name, args);
    } catch {
      throw new AiResponseError('tool_interpretation', 'A IA retornou argumentos inválidos para uma ferramenta.', 200);
    }
  }
}

function conversationTitle(message) {
  const title = String(message || '').replace(/\s+/g, ' ').trim();
  return title ? title.slice(0, 80) : 'Nova conversa';
}

async function migrateLegacyConversations(userId) {
  const legacy = await db.prepare('SELECT id, role, content FROM conversations WHERE thread_id IS NULL ORDER BY id ASC LIMIT 1').get();
  if (!legacy) return;
  const firstUserMessage = legacy.role === 'user'
    ? legacy.content
    : (await db.prepare("SELECT content FROM conversations WHERE thread_id IS NULL AND role='user' ORDER BY id ASC LIMIT 1").get())?.content;
  const threadId = crypto.randomUUID();
  await d1.batch([
    { sql: 'INSERT INTO ai_threads(id, user_id, title) VALUES (?, ?, ?)', params: [threadId, userId, conversationTitle(firstUserMessage)] },
    { sql: 'UPDATE conversations SET thread_id=?, user_id=? WHERE thread_id IS NULL', params: [threadId, userId] }
  ]);
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, stored) {
  const [salt, hash] = stored.split(':');
  if (!salt || !hash) return false;
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(derived, 'hex'));
}

function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const index = part.indexOf('=');
    if (index > -1) out[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return out;
}

function sessionCookie(req, token, maxAge) {
  const secure = process.env.VERCEL === '1' || req.secure;
  return `lucro_session=${token}; HttpOnly; Path=/; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

async function authRequired(req, res, next) {
  try {
    const token = cookies(req).lucro_session;
    if (!token) return res.status(401).json({ error: 'Não autenticado' });
    const session = await db.prepare('SELECT * FROM sessions WHERE token = ? AND expires_at > ?').get(token, Date.now());
    if (!session) return res.status(401).json({ error: 'Sessão inválida ou expirada' });
    req.user = await db.prepare('SELECT id, name, email, is_admin FROM users WHERE id = ?').get(session.user_id);
    if (!req.user) return res.status(401).json({ error: 'Usuário não encontrado' });
    next();
  } catch (error) {
    next(error);
  }
}

function adminRequired(req, res, next) {
  if (!req.user?.is_admin) return res.status(403).json({ error: 'Esta ação é exclusiva para administradores.' });
  next();
}

async function redisCommand(command, args = []) {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  try {
    const response = await fetch(`${url}/${encodeURIComponent(command)}${args.length ? '/' + args.map(encodeURIComponent).join('/') : ''}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(2500)
    });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

async function redisGetJson(key) {
  const response = await redisCommand('GET', [key]);
  if (!response?.result) return null;
  try { return JSON.parse(response.result); } catch { return null; }
}

async function redisSetJson(key, value, ttlSeconds = 60) {
  await redisCommand('SET', [key, JSON.stringify(value), 'EX', String(ttlSeconds)]);
}

function mutationStateKey(id) {
  return `lucro:pending:mutation:${id}`;
}

function bulkDeleteStateKey(id) {
  return `lucro:pending:bulk-delete:${id}`;
}

function formatMoney(value) {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(value || 0));
}

async function productFinancial(product) {
  const costs = await db.prepare('SELECT * FROM costs WHERE product_id = ?').all(product.id);
  const totalCost = costs.reduce((sum, cost) => sum + Number(cost.subtotal), 0);
  const financial = calculateFinancials(totalCost, product.quantity, product.desired_margin, product.manual_price);
  return {
    ...product,
    costs,
    ...financial
  };
}

async function getProducts() {
  const products = await db.prepare(`
    SELECT p.*, c.name AS category
    FROM products p LEFT JOIN categories c ON c.id = p.category_id
    WHERE p.deleted = 0
  `).all();
  return Promise.all(products.map(productFinancial));
}

async function ensureCategoryId(name) {
  await db.prepare('INSERT INTO categories(name) VALUES (?) ON CONFLICT(name) DO NOTHING').run(name);
  return (await db.prepare('SELECT id FROM categories WHERE name=?').get(name))?.id ?? null;
}

async function invalidateCache() {
  await redisCommand('DEL', ['lucro:dashboard', 'lucro:products']);
  const reportKeys = await redisCommand('KEYS', ['lucro:report:*']);
  if (Array.isArray(reportKeys?.result) && reportKeys.result.length) {
    await redisCommand('DEL', reportKeys.result);
  }
}

app.get('/api/auth/status', async (req, res) => {
  const user = await db.prepare('SELECT id, name, email, is_admin FROM users LIMIT 1').get();
  res.json({ hasUser: Boolean(user), user: user || null });
});

app.post('/api/auth/setup', async (req, res, next) => {
  const { name, email, password } = req.body;
  if (!name || !email || typeof password !== 'string' || password.length < 8) {
    return res.status(400).json({ error: 'Informe nome, e-mail válido e uma senha com pelo menos 8 caracteres.' });
  }
  if (await db.prepare('SELECT id FROM users LIMIT 1').get()) {
    return res.status(403).json({ error: 'A conta principal já foi criada.' });
  }
  try {
    const normalizedEmail = String(email).trim().toLowerCase();
    const token = crypto.randomBytes(32).toString('hex');
    await d1.batch([
      { sql: 'INSERT INTO users(name, email, password_hash, is_admin) VALUES (?, ?, ?, 1)', params: [String(name).trim(), normalizedEmail, hashPassword(password)] },
      { sql: 'INSERT INTO sessions(token, user_id, expires_at) SELECT ?, id, ? FROM users WHERE email = ?', params: [token, Date.now() + 7 * 24 * 60 * 60 * 1000, normalizedEmail] }
    ]);
    res.setHeader('Set-Cookie', sessionCookie(req, token, 7 * 24 * 60 * 60));
    res.status(201).json({ ok: true });
  } catch (error) {
    if (error instanceof D1Error) return next(error);
    res.status(400).json({ error: 'Não foi possível criar a conta.' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body;
  const user = await db.prepare('SELECT * FROM users WHERE email = ?').get(String(email || '').trim().toLowerCase());
  if (!user || !verifyPassword(String(password || ''), user.password_hash)) {
    return res.status(401).json({ error: 'E-mail ou senha inválidos.' });
  }
  const token = crypto.randomBytes(32).toString('hex');
  await db.prepare('INSERT INTO sessions(token, user_id, expires_at) VALUES (?, ?, ?)')
    .run(token, user.id, Date.now() + 7 * 24 * 60 * 60 * 1000);
  res.setHeader('Set-Cookie', sessionCookie(req, token, 7 * 24 * 60 * 60));
  res.json({ ok: true, user: { id: user.id, name: user.name, email: user.email, is_admin: user.is_admin } });
});

app.post('/api/auth/logout', authRequired, async (req, res) => {
  const token = cookies(req).lucro_session;
  await db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  res.setHeader('Set-Cookie', sessionCookie(req, '', 0));
  res.json({ ok: true });
});

app.get('/api/auth/me', authRequired, (req, res) => {
  res.json(req.user);
});

app.get('/api/categories', authRequired, async (req, res) => {
  res.json(await db.prepare('SELECT * FROM categories ORDER BY name').all());
});

app.post('/api/categories', authRequired, async (req, res, next) => {
  const name = String(req.body.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Nome da categoria obrigatório.' });
  try {
    const result = await db.prepare('INSERT INTO categories(name) VALUES (?)').run(name);
    res.status(201).json(await db.prepare('SELECT * FROM categories WHERE id = ?').get(result.lastInsertRowid));
  } catch (error) {
    if (error instanceof D1Error) return next(error);
    res.status(400).json({ error: 'Categoria já existente.' });
  }
});

app.get('/api/dashboard', authRequired, async (req, res) => {
  const products = await getProducts();
  const categories = (await db.prepare('SELECT COUNT(*) AS count FROM categories').get()).count;
  const totalCost = products.reduce((sum, p) => sum + p.totalCost, 0);
  const potentialProfit = products.reduce((sum, p) => sum + p.totalProfit, 0);
  const avgMargin = products.length ? products.reduce((sum, p) => sum + p.realMargin, 0) / products.length : 0;
  const ranked = [...products].sort((a, b) => b.totalProfit - a.totalProfit);
  res.json({
    totalProducts: products.filter(p => !p.archived).length,
    totalCategories: categories,
    totalCost: round(totalCost),
    potentialProfit: round(potentialProfit),
    avgMargin: round(avgMargin),
    mostProfitable: ranked.slice(0, 5),
    leastProfitable: ranked.slice(-5).reverse(),
    needPriceReview: products.filter(p => p.realMargin < p.desired_margin || p.realMargin < 10),
    recent: [...products].sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, 6),
    costPriceSeries: products.map(p => ({ name: p.name, cost: p.unitCost, price: p.salePrice })),
    marginDistribution: products.map(p => ({ name: p.name, margin: p.realMargin })),
    activity: await db.prepare('SELECT * FROM activity ORDER BY id DESC LIMIT 12').all()
  });
});

app.get('/api/products', authRequired, async (req, res) => {
  let products = await getProducts();
  const { search, category, sort, archived } = req.query;
  if (search) {
    const needle = String(search).toLowerCase();
    products = products.filter(p => `${p.name} ${p.identifier} ${p.description || ''}`.toLowerCase().includes(needle));
  }
  if (category) products = products.filter(p => p.category === category);
  if (archived === 'true') products = products.filter(p => p.archived);
  if (archived === 'false') products = products.filter(p => !p.archived);
  if (sort === 'cost') products.sort((a, b) => b.unitCost - a.unitCost);
  if (sort === 'price') products.sort((a, b) => b.salePrice - a.salePrice);
  if (sort === 'margin') products.sort((a, b) => b.realMargin - a.realMargin);
  res.json(products);
});

app.post('/api/products/bulk-delete/prepare', authRequired, adminRequired, async (req, res) => {
  const productIds = (await db.prepare('SELECT id FROM products ORDER BY id').all()).map(row => row.id);
  if (!productIds.length) return res.json({ count: 0, confirmationId: null });

  const confirmationId = crypto.randomUUID();
  await pendingState.save(bulkDeleteStateKey(confirmationId), {
    userId: req.user.id,
    productIds,
    expiresAt: Date.now() + 5 * 60 * 1000
  }, 5 * 60);
  res.json({ count: productIds.length, confirmationId });
});

app.get('/api/products/:id', authRequired, async (req, res) => {
  const product = await db.prepare(`
    SELECT p.*, c.name AS category FROM products p
    LEFT JOIN categories c ON c.id = p.category_id WHERE p.id = ? AND p.deleted = 0
  `).get(req.params.id);
  if (!product) return res.status(404).json({ error: 'Produto não encontrado.' });
  res.json(await productFinancial(product));
});

app.post('/api/products', authRequired, async (req, res, next) => {
  const body = req.body;
  const name = String(body.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Nome do produto obrigatório.' });
  const quantity = Number(body.quantity);
  const desiredMargin = Number(body.desired_margin);
  if (!Number.isFinite(quantity) || quantity <= 0) return res.status(400).json({ error: 'Quantidade deve ser maior que zero.' });
  if (!Number.isFinite(desiredMargin) || desiredMargin < 0 || desiredMargin >= 100) return res.status(400).json({ error: 'Margem deve estar entre 0% e menos de 100%.' });
  const manualPrice = Number(body.manual_price ?? 0);
  if (!Number.isFinite(manualPrice) || manualPrice < 0) return res.status(400).json({ error: 'Preço manual deve ser zero ou maior.' });
  if (body.costs !== undefined && !Array.isArray(body.costs)) return res.status(400).json({ error: 'A lista de custos está inválida.' });
  const costs = (body.costs || []).map(cost => ({
    name: String(cost.name || 'Custo'),
    category: String(cost.category || 'Outros'),
    value: Number(cost.value),
    quantity: Number(cost.quantity ?? 1),
    unit: String(cost.unit || 'un')
  }));
  if (costs.some(cost => !Number.isFinite(cost.value) || cost.value < 0 || !Number.isFinite(cost.quantity) || cost.quantity <= 0)) {
    return res.status(400).json({ error: 'Verifique o valor e a quantidade dos custos.' });
  }
  let categoryId = body.category_id ? Number(body.category_id) : null;
  const categoryName = String(body.category || '').trim();
  if (categoryName && !categoryId) {
    categoryId = await ensureCategoryId(categoryName);
  }
  const identifier = body.identifier || `PRD-${String(Date.now()).slice(-8)}`;
  try {
    const newProduct = { identifier: String(identifier), name, description: body.description || null, category_id: categoryId, image_url: body.image_url || null, unit: body.unit || 'un', quantity, manual_price: manualPrice, desired_margin: desiredMargin, observations: body.observations || null };
    const statements = [{
      sql: `INSERT INTO products(identifier, name, description, category_id, image_url, unit, quantity, manual_price, desired_margin, observations)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [newProduct.identifier, newProduct.name, newProduct.description, newProduct.category_id, newProduct.image_url, newProduct.unit, newProduct.quantity, newProduct.manual_price, newProduct.desired_margin, newProduct.observations]
    }];
    for (const cost of costs) {
      statements.push({
        sql: `INSERT INTO costs(product_id, name, category, value, quantity, unit, subtotal)
          SELECT id, ?, ?, ?, ?, ?, ? FROM products WHERE identifier = ?`,
        params: [cost.name, cost.category, cost.value, cost.quantity, cost.unit, cost.value * cost.quantity, newProduct.identifier]
      });
    }
    const totalCost = round(costs.reduce((sum, cost) => sum + cost.value * cost.quantity, 0));
    statements.push({
      sql: `INSERT INTO activity(product_id, operation, origin, previous_values, new_values, result)
        SELECT id, 'product_created', 'manual', NULL, ?, 'sucesso' FROM products WHERE identifier = ?`,
      params: [JSON.stringify({ ...newProduct, totalCost }), newProduct.identifier]
    });
    await d1.batch(statements);
    const product = await db.prepare('SELECT * FROM products WHERE identifier = ?').get(newProduct.identifier);
    await invalidateCache();
    const withCategory = await db.prepare('SELECT p.*, c.name AS category FROM products p LEFT JOIN categories c ON c.id=p.category_id WHERE p.id=?').get(product.id);
    res.status(201).json(await productFinancial(withCategory));
  } catch (error) {
    if (error instanceof D1Error) return next(error);
    res.status(400).json({ error: 'Não foi possível criar o produto. Verifique o identificador e os dados.' });
  }
});

app.put('/api/products/:id', authRequired, async (req, res) => {
  const id = req.params.id;
  const previous = await db.prepare('SELECT * FROM products WHERE id=?').get(id);
  if (!previous) return res.status(404).json({ error: 'Produto não encontrado.' });
  const body = req.body;
  const quantity = body.quantity !== undefined ? Number(body.quantity) : Number(previous.quantity);
  const margin = body.desired_margin !== undefined ? Number(body.desired_margin) : Number(previous.desired_margin);
  const manualPrice = body.manual_price !== undefined ? Number(body.manual_price) : Number(previous.manual_price);
  const name = body.name !== undefined ? String(body.name).trim() : previous.name;
  if (!name) return res.status(400).json({ error: 'Nome do produto obrigatório.' });
  if (!Number.isFinite(quantity) || quantity <= 0) return res.status(400).json({ error: 'Quantidade deve ser maior que zero.' });
  if (!Number.isFinite(margin) || margin < 0 || margin >= 100) return res.status(400).json({ error: 'Margem deve estar entre 0% e menos de 100%.' });
  if (!Number.isFinite(manualPrice) || manualPrice < 0) return res.status(400).json({ error: 'Preço manual deve ser zero ou maior.' });
  if (body.costs !== undefined && !Array.isArray(body.costs)) return res.status(400).json({ error: 'A lista de custos está inválida.' });
  const costs = body.costs?.map(cost => ({
    name: String(cost.name || 'Custo'),
    category: String(cost.category || 'Outros'),
    value: Number(cost.value),
    quantity: Number(cost.quantity ?? 1),
    unit: String(cost.unit || 'un')
  }));
  if (costs?.some(cost => !Number.isFinite(cost.value) || cost.value < 0 || !Number.isFinite(cost.quantity) || cost.quantity <= 0)) {
    return res.status(400).json({ error: 'Verifique o valor e a quantidade dos custos.' });
  }
  let categoryId = previous.category_id;
  if (body.category !== undefined) {
    const categoryName = String(body.category || '').trim();
    if (!categoryName) categoryId = null;
    else {
      categoryId = await ensureCategoryId(categoryName);
    }
  } else if (body.category_id !== undefined) categoryId = body.category_id ? Number(body.category_id) : null;
  const updatedFields = {
    name,
    description: body.description !== undefined ? body.description : previous.description,
    category_id: categoryId,
    image_url: body.image_url !== undefined ? body.image_url : previous.image_url,
    unit: body.unit !== undefined ? body.unit : previous.unit,
    quantity,
    manual_price: manualPrice,
    desired_margin: margin,
    observations: body.observations !== undefined ? body.observations : previous.observations,
    archived: body.archived !== undefined ? (body.archived ? 1 : 0) : previous.archived
  };
  const statements = [{
    sql: `UPDATE products SET name=?, description=?, category_id=?, image_url=?, unit=?, quantity=?,
      manual_price=?, desired_margin=?, observations=?, archived=?, updated_at=datetime('now') WHERE id=?`,
    params: [updatedFields.name, updatedFields.description, updatedFields.category_id, updatedFields.image_url, updatedFields.unit, updatedFields.quantity, updatedFields.manual_price, updatedFields.desired_margin, updatedFields.observations, updatedFields.archived, id]
  }];
  if (costs) {
    statements.push({ sql: 'DELETE FROM costs WHERE product_id=?', params: [id] });
    for (const cost of costs) {
      statements.push({
        sql: `INSERT INTO costs(product_id,name,category,value,quantity,unit,subtotal) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        params: [id, cost.name, cost.category, cost.value, cost.quantity, cost.unit, cost.value * cost.quantity]
      });
    }
  }
  const existingCosts = costs || await db.prepare('SELECT * FROM costs WHERE product_id=?').all(id);
  const costSnapshot = costs ? costs.map(cost => ({ ...cost, subtotal: cost.value * cost.quantity })) : existingCosts;
  const activityValues = { ...previous, ...updatedFields, costs: costSnapshot, totalCost: round(costSnapshot.reduce((sum, cost) => sum + Number(cost.subtotal), 0)) };
  statements.push({
    sql: `INSERT INTO activity(product_id, operation, origin, previous_values, new_values, result)
      VALUES (?, 'product_updated', 'manual', ?, ?, 'sucesso')`,
    params: [id, JSON.stringify(previous), JSON.stringify(activityValues)]
  });
  await d1.batch(statements);
  const updated = await db.prepare('SELECT p.*, c.name AS category FROM products p LEFT JOIN categories c ON c.id=p.category_id WHERE p.id=?').get(id);
  await invalidateCache();
  res.json(await productFinancial(updated));
});

app.post('/api/products/:id/duplicate', authRequired, async (req, res) => {
  const source = await db.prepare('SELECT * FROM products WHERE id=? AND deleted=0').get(req.params.id);
  if (!source) return res.status(404).json({ error: 'Produto não encontrado.' });
  const identifier = `PRD-${String(Date.now()).slice(-8)}-${crypto.randomBytes(3).toString('hex')}`;
  await d1.batch([
    { sql: `INSERT INTO products(identifier,name,description,category_id,image_url,unit,quantity,manual_price,desired_margin,observations)
      SELECT ?, name || ' (cópia)', description, category_id, image_url, unit, quantity, manual_price, desired_margin, observations
      FROM products WHERE id=?`, params: [identifier, source.id] },
    { sql: `INSERT INTO costs(product_id,name,category,value,quantity,unit,subtotal)
      SELECT (SELECT id FROM products WHERE identifier=?), name, category, value, quantity, unit, subtotal FROM costs WHERE product_id=?`,
    params: [identifier, source.id] },
    { sql: `INSERT INTO activity(product_id,operation,origin,previous_values,new_values,result)
      SELECT id,'product_duplicated','manual',NULL,?,'sucesso' FROM products WHERE identifier=?`,
    params: [JSON.stringify({ source_id: source.id }), identifier] }
  ]);
  const duplicate = await db.prepare('SELECT p.*, c.name AS category FROM products p LEFT JOIN categories c ON c.id=p.category_id WHERE p.identifier=?').get(identifier);
  await invalidateCache();
  res.status(201).json(await productFinancial(duplicate));
});

app.delete('/api/products/:id', authRequired, async (req, res) => {
  const product = await db.prepare('SELECT * FROM products WHERE id=?').get(req.params.id);
  if (!product) return res.status(404).json({ error: 'Produto não encontrado.' });
  await d1.batch([
    { sql: "UPDATE products SET deleted=1, updated_at=datetime('now') WHERE id=?", params: [req.params.id] },
    { sql: `INSERT INTO activity(product_id,operation,origin,previous_values,new_values,result)
      VALUES (?,'product_deleted','manual',?,NULL,'sucesso')`, params: [req.params.id, JSON.stringify(product)] }
  ]);
  await invalidateCache();
  res.json({ ok: true });
});

app.post('/api/products/bulk-delete/confirm/:id', authRequired, adminRequired, async (req, res) => {
  const key = bulkDeleteStateKey(req.params.id);
  const pending = await pendingState.read(key);
  if (!pending || pending.expiresAt <= Date.now()) {
    await pendingState.delete(key);
    return res.status(410).json({ error: 'Esta confirmação expirou. Gere uma nova prévia.' });
  }
  if (pending.userId !== req.user.id) {
    return res.status(404).json({ error: 'Confirmação não encontrada.' });
  }

  const consumed = await pendingState.consume(key);
  if (!consumed || consumed.userId !== req.user.id || consumed.expiresAt <= Date.now()) {
    return res.status(410).json({ error: 'Esta confirmação já foi utilizada ou expirou.' });
  }
  if (consumed.productIds.length !== pending.productIds.length ||
    consumed.productIds.some((id, index) => id !== pending.productIds[index])) {
    return res.status(409).json({ error: 'A prévia de exclusão mudou. Gere uma nova confirmação.' });
  }
  const productIds = pending.productIds;
  try {
    const deletedCount = productIds.length;
    const ids = productIds.map(Number);
    if (ids.some(id => !Number.isSafeInteger(id) || id < 1)) throw new Error('Invalid product snapshot');
    const idList = ids.join(',');
    const matchesPreview = `(SELECT COUNT(*) FROM products WHERE id IN (${idList})) = ${ids.length}`;
    await d1.batch([
      { sql: `INSERT INTO activity(product_id,operation,origin,previous_values,new_values,result)
        SELECT NULL,'products_bulk_deleted','manual',NULL,?,'sucesso' WHERE ${matchesPreview}`,
      params: [JSON.stringify({ deletedCount })] },
      { sql: `DELETE FROM costs WHERE product_id IN (${idList}) AND ${matchesPreview}` },
      { sql: `DELETE FROM products WHERE id IN (${idList}) AND ${matchesPreview}` }
    ]);
    const remaining = await db.prepare(`SELECT COUNT(*) AS count FROM products WHERE id IN (${idList})`).get();
    if (remaining.count !== 0) {
      return res.status(409).json({ error: 'O catálogo mudou desde a prévia. Gere uma nova confirmação antes de excluir.' });
    }
  } catch (error) {
    return res.status(503).json({ error: 'Não foi possível concluir a exclusão no armazenamento D1.' });
  }

  await invalidateCache();
  res.json({ ok: true, deletedCount: productIds.length });
});

app.post('/api/products/bulk-delete/cancel/:id', authRequired, adminRequired, async (req, res) => {
  const key = bulkDeleteStateKey(req.params.id);
  const pending = await pendingState.read(key);
  if (!pending || pending.userId !== req.user.id) return res.json({ ok: true });
  await pendingState.delete(key);
  res.json({ ok: true });
});

async function filterReportProducts(query) {
  let products = await getProducts();
  if (query.product) {
    const needle = String(query.product).toLowerCase();
    products = products.filter(p => p.name.toLowerCase().includes(needle) || String(p.id) === String(query.product));
  }
  if (query.category) products = products.filter(p => p.category === query.category);
  if (query.from) products = products.filter(p => String(p.updated_at).slice(0, 10) >= String(query.from));
  if (query.to) products = products.filter(p => String(p.updated_at).slice(0, 10) <= String(query.to));
  if (query.minMargin !== undefined && query.minMargin !== '') products = products.filter(p => p.realMargin >= Number(query.minMargin));
  if (query.maxMargin !== undefined && query.maxMargin !== '') products = products.filter(p => p.realMargin <= Number(query.maxMargin));
  if (query.minCost !== undefined && query.minCost !== '') products = products.filter(p => p.totalCost >= Number(query.minCost));
  if (query.maxCost !== undefined && query.maxCost !== '') products = products.filter(p => p.totalCost <= Number(query.maxCost));
  if (query.profitability === 'positive') products = products.filter(p => p.totalProfit > 0);
  if (query.profitability === 'negative') products = products.filter(p => p.totalProfit < 0);
  return products;
}

async function buildReport(query) {
  const cacheKey = `lucro:report:${JSON.stringify(query)}`;
  const cached = await redisGetJson(cacheKey);
  if (cached) return cached;

  const products = await filterReportProducts(query);
  const totalCost = round(products.reduce((sum, p) => sum + p.totalCost, 0));
  const totalProfit = round(products.reduce((sum, p) => sum + p.totalProfit, 0));
  const avgMargin = products.length ? round(products.reduce((sum, p) => sum + p.realMargin, 0) / products.length) : 0;
  const ranked = [...products].sort((a, b) => b.totalProfit - a.totalProfit);

  const eventRows = await db.prepare(`
    SELECT id, product_id, operation, previous_values, new_values, created_at
    FROM activity
    WHERE operation IN ('product_created','product_updated')
    ORDER BY created_at ASC, id ASC
  `).all();
  const parseValues = value => {
    try { return value ? JSON.parse(value) : null; } catch { return null; }
  };
  const costEvolution = [];
  const priceEvolution = [];
  for (const event of eventRows) {
    if (query.product && !String(event.product_id).includes(String(query.product))) continue;
    const values = parseValues(event.new_values);
    if (!values) continue;
    const name = values.name || (await db.prepare('SELECT name FROM products WHERE id=?').get(event.product_id))?.name || 'Produto';
    let costTotal = values.totalCost;
    if (costTotal === undefined && Array.isArray(values.costSnapshot)) {
      costTotal = values.costSnapshot.reduce((sum, cost) => sum + Number(cost.subtotal || 0), 0);
    }
    if (costTotal === undefined && Array.isArray(values.costs)) {
      costTotal = values.costs.reduce((sum, cost) => sum + Number(cost.subtotal || Number(cost.value) * Number(cost.quantity || 1)), 0);
    }
    if (costTotal !== undefined) costEvolution.push({ date: event.created_at, name, value: round(costTotal) });

    const price = values.salePrice ?? values.manual_price;
    if (price !== undefined && Number(price) > 0) {
      priceEvolution.push({ date: event.created_at, name, value: round(price) });
    }
  }

  const report = {
    generatedAt: new Date().toISOString(),
    filters: query,
    summary: {
      productCount: products.length,
      categoryCount: new Set(products.map(p => p.category).filter(Boolean)).size,
      totalCost,
      totalProfit,
      avgMargin
    },
    products: products.map(p => ({
      id: p.id,
      name: p.name,
      category: p.category || 'Sem categoria',
      quantity: p.quantity,
      unit: p.unit,
      totalCost: p.totalCost,
      unitCost: p.unitCost,
      desiredMargin: p.desired_margin,
      salePrice: p.salePrice,
      suggestedPrice: p.suggestedPrice,
      unitProfit: p.unitProfit,
      totalProfit: p.totalProfit,
      realMargin: p.realMargin,
      markup: p.markup
    })),
    costReport: ranked.map(p => ({ name: p.name, totalCost: p.totalCost, unitCost: p.unitCost })),
    profitabilityReport: ranked.map(p => ({ name: p.name, totalProfit: p.totalProfit, realMargin: p.realMargin })),
    marginReport: [...products].sort((a, b) => b.realMargin - a.realMargin).map(p => ({ name: p.name, desiredMargin: p.desired_margin, realMargin: p.realMargin })),
    costEvolution,
    priceEvolution,
    comparison: ranked.map(p => ({ name: p.name, cost: p.unitCost, price: p.salePrice, margin: p.realMargin, profit: p.totalProfit })),
    activity: (await db.prepare(`
      SELECT operation, origin, previous_values, new_values, result, created_at
      FROM activity ORDER BY id DESC LIMIT 50
    `).all()).map(row => ({
      operation: row.operation,
      origin: row.origin,
      previousValues: parseValues(row.previous_values),
      newValues: parseValues(row.new_values),
      result: row.result,
      createdAt: row.created_at
    }))
  };

  await redisSetJson(cacheKey, report, 60);
  return report;
}

app.get('/api/reports', authRequired, async (req, res) => {
  try {
    res.json(await buildReport(req.query));
  } catch (error) {
    res.status(error instanceof D1Error ? 503 : 500).json({
      error: error instanceof D1Error
        ? 'Armazenamento D1 indisponível. Não foi possível gerar o relatório.'
        : 'Não foi possível gerar o relatório.'
    });
  }
});

app.get('/api/reports/export.csv', authRequired, async (req, res) => {
  try {
    const report = await buildReport(req.query);
    const rows = [
      ['Relatorio Geral de Produtos', new Date(report.generatedAt).toLocaleString('pt-BR')],
      ['Produto', 'Categoria', 'Quantidade', 'Unidade', 'Custo total', 'Custo unitario', 'Preco', 'Margem desejada', 'Margem real', 'Lucro total', 'Markup'],
      ...report.products.map(p => [p.name, p.category, p.quantity, p.unit, p.totalCost, p.unitCost, p.salePrice, p.desiredMargin, p.realMargin, p.totalProfit, p.markup])
    ];
    const csv = '\ufeff' + rows.map(row => row.map(value => `"${String(value ?? '').replaceAll('"', '""')}"`).join(';')).join('\r\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="relatorio-lucro.csv"');
    res.send(csv);
  } catch (error) {
    res.status(error instanceof D1Error ? 503 : 500).json({
      error: error instanceof D1Error
        ? 'Armazenamento D1 indisponível. Não foi possível exportar o relatório.'
        : 'Não foi possível exportar o relatório.'
    });
  }
});

app.get('/api/reports/export.pdf', authRequired, async (req, res) => {
  try {
    const report = await buildReport(req.query);
    const pdf = new jsPDF({ unit: 'mm', format: 'a4' });
    pdf.setProperties({ title: 'Relatório de lucratividade', subject: 'Relatório Lucro' });
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(18);
    pdf.text('Lucro — Relatório de produtos', 14, 18);
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(9);
    pdf.text(`Gerado em ${new Date(report.generatedAt).toLocaleString('pt-BR')}`, 14, 25);
    pdf.setFontSize(11);
    pdf.text(`Produtos: ${report.summary.productCount}  |  Custo total: ${formatMoney(report.summary.totalCost)}  |  Lucro potencial: ${formatMoney(report.summary.totalProfit)}  |  Margem média: ${report.summary.avgMargin}%`, 14, 34);
    let y = 45;
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(10);
    pdf.text('Produto', 14, y);
    pdf.text('Custo unit.', 72, y);
    pdf.text('Preço', 105, y);
    pdf.text('Margem', 132, y);
    pdf.text('Lucro total', 158, y);
    y += 6;
    pdf.setFont('helvetica', 'normal');
    for (const product of report.products) {
      if (y > 280) {
        pdf.addPage();
        y = 18;
      }
      pdf.text(pdf.splitTextToSize(product.name, 52)[0] || '', 14, y);
      pdf.text(formatMoney(product.unitCost), 72, y);
      pdf.text(formatMoney(product.salePrice), 105, y);
      pdf.text(`${product.realMargin}%`, 132, y);
      pdf.text(formatMoney(product.totalProfit), 158, y);
      y += 7;
    }
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="relatorio-lucro.pdf"');
    res.send(Buffer.from(pdf.output('arraybuffer')));
  } catch (error) {
    res.status(error instanceof D1Error ? 503 : 500).json({
      error: error instanceof D1Error
        ? 'Armazenamento D1 indisponível. Não foi possível exportar o relatório.'
        : 'Não foi possível exportar o relatório.'
    });
  }
});

app.get('/api/activity', authRequired, async (req, res) => {
  res.json(await db.prepare('SELECT * FROM activity ORDER BY id DESC LIMIT 100').all());
});

const aiTools = [
  { type: 'function', function: { name: 'list_products', description: 'Lista os produtos cadastrados.', parameters: { type: 'object', properties: {} } } },
  { type: 'function', function: { name: 'get_product_details', description: 'Obtém detalhes financeiros de um produto.', parameters: { type: 'object', properties: { product_id: { type: 'integer' }, name: { type: 'string' } } } } },
  { type: 'function', function: { name: 'calculate_profit', description: 'Calcula lucro para uma quantidade.', parameters: { type: 'object', properties: { product_id: { type: 'integer' }, name: { type: 'string' }, quantity: { type: 'number' } } } } },
  { type: 'function', function: { name: 'compare_products', description: 'Compara os produtos por custo e margem.', parameters: { type: 'object', properties: { product_ids: { type: 'array', items: { type: 'integer' } } } } } },
  { type: 'function', function: { name: 'get_dashboard_data', description: 'Obtém indicadores do painel.', parameters: { type: 'object', properties: {} } } },
  { type: 'function', function: { name: 'update_product', description: 'Prepara a alteração de um produto identificado por product_id ou nome. Só executa após confirmação explícita na interface.', parameters: { type: 'object', properties: { product_id: { type: 'integer' }, name: { type: 'string' }, changes: { type: 'object' } } } } },
  { type: 'function', function: { name: 'delete_product', description: 'Prepara a exclusão de um produto identificado por product_id ou nome. Só executa após confirmação explícita na interface.', parameters: { type: 'object', properties: { product_id: { type: 'integer' }, name: { type: 'string' } } } } },
  { type: 'function', function: { name: 'create_product', description: 'Cria um produto, exigindo confirmação.', parameters: { type: 'object', required: ['name'], properties: { name: { type: 'string' }, description: { type: 'string' }, quantity: { type: 'number' }, desired_margin: { type: 'number' }, manual_price: { type: 'number' }, costs: { type: 'array' }, category: { type: 'string' }, unit: { type: 'string' } } } } }
];

function validateToolArguments(name, args) {
  const allowed = {
    list_products: [],
    get_product_details: ['product_id', 'name'],
    calculate_profit: ['product_id', 'name', 'quantity'],
    compare_products: ['product_ids'],
    get_dashboard_data: [],
    update_product: ['product_id', 'name', 'changes'],
    delete_product: ['product_id', 'name'],
    create_product: ['name', 'description', 'quantity', 'desired_margin', 'manual_price', 'costs', 'category', 'unit']
  }[name];
  if (!allowed || Object.keys(args).some(key => !allowed.includes(key))) {
    throw new AiResponseError('tool_interpretation', 'A resposta da IA contém argumentos incompatíveis com a ferramenta.', 200);
  }
  if (args.product_id !== undefined && (!Number.isInteger(args.product_id) || args.product_id <= 0)) {
    throw new AiResponseError('tool_interpretation', 'O identificador do produto é inválido.', 200);
  }
  if (args.name !== undefined && (typeof args.name !== 'string' || !args.name.trim())) {
    throw new AiResponseError('tool_interpretation', 'O nome do produto é inválido.', 200);
  }
  const hasProductReference = (Number.isInteger(args.product_id) && args.product_id > 0)
    || (typeof args.name === 'string' && Boolean(args.name.trim()));
  if (['get_product_details', 'calculate_profit', 'update_product', 'delete_product'].includes(name) && !hasProductReference) {
    throw new AiResponseError('tool_interpretation', 'A ferramenta exige um identificador ou nome de produto válido.', 200);
  }
  if (name === 'calculate_profit' && args.quantity !== undefined && (!Number.isFinite(args.quantity) || args.quantity <= 0)) {
    throw new AiResponseError('tool_interpretation', 'A quantidade para cálculo deve ser maior que zero.', 200);
  }
  if (name === 'compare_products' && args.product_ids !== undefined
    && (!Array.isArray(args.product_ids) || args.product_ids.some(id => !Number.isInteger(id) || id <= 0))) {
    throw new AiResponseError('tool_interpretation', 'A lista de produtos para comparação é inválida.', 200);
  }
  if (name === 'update_product') {
    const changes = args.changes;
    const validKeys = new Set(['name', 'description', 'category', 'quantity', 'manual_price', 'desired_margin']);
    if (!changes || typeof changes !== 'object' || Array.isArray(changes)
      || !Object.keys(changes).length || Object.keys(changes).some(key => !validKeys.has(key))) {
      throw new AiResponseError('tool_interpretation', 'As alterações solicitadas não são válidas.', 200);
    }
    if (['description', 'category'].some(key => changes[key] !== undefined && changes[key] !== null && typeof changes[key] !== 'string')) {
      throw new AiResponseError('tool_interpretation', 'A descrição ou categoria informada é inválida.', 200);
    }
  }
  if (name === 'create_product' && (typeof args.name !== 'string' || !args.name.trim())) {
    throw new AiResponseError('tool_interpretation', 'O nome do novo produto é obrigatório.', 200);
  }
  if (name === 'create_product'
    && ['description', 'category', 'unit'].some(key => args[key] !== undefined && args[key] !== null && typeof args[key] !== 'string')) {
    throw new AiResponseError('tool_interpretation', 'Os dados de texto do produto são inválidos.', 200);
  }
  if (['create_product', 'update_product'].includes(name)) {
    const values = name === 'create_product' ? args : args.changes;
    if (values.quantity !== undefined && (!Number.isFinite(values.quantity) || values.quantity <= 0)) {
      throw new AiResponseError('tool_interpretation', 'A quantidade deve ser maior que zero.', 200);
    }
    if (values.desired_margin !== undefined
      && (!Number.isFinite(values.desired_margin) || values.desired_margin < 0 || values.desired_margin >= 100)) {
      throw new AiResponseError('tool_interpretation', 'A margem deve estar entre 0% e menos de 100%.', 200);
    }
    if (values.manual_price !== undefined && (!Number.isFinite(values.manual_price) || values.manual_price < 0)) {
      throw new AiResponseError('tool_interpretation', 'O preço deve ser zero ou maior.', 200);
    }
    if (values.name !== undefined && (typeof values.name !== 'string' || !values.name.trim())) {
      throw new AiResponseError('tool_interpretation', 'O nome do produto não pode ficar vazio.', 200);
    }
    if (values.costs !== undefined && (name !== 'create_product' || !Array.isArray(values.costs)
      || values.costs.some(cost => !cost || typeof cost !== 'object'
        || !Number.isFinite(Number(cost.value ?? 0)) || Number(cost.value ?? 0) < 0
        || !Number.isFinite(Number(cost.quantity ?? 1)) || Number(cost.quantity ?? 1) <= 0
        || ['name', 'category', 'unit'].some(key => cost[key] !== undefined && typeof cost[key] !== 'string')))) {
      throw new AiResponseError('tool_interpretation', 'Os custos informados não são válidos.', 200);
    }
  }
}

async function findProductMatches(args) {
  const query = 'SELECT p.*, c.name AS category FROM products p LEFT JOIN categories c ON c.id=p.category_id';
  if (Number.isInteger(args.product_id)) {
    return db.prepare(`${query} WHERE p.id=? AND p.deleted=0 LIMIT 2`).all(args.product_id);
  }
  if (typeof args.name !== 'string' || !args.name.trim()) return [];
  const name = args.name.trim().toLocaleLowerCase('pt-BR');
  const exact = await db.prepare(`${query} WHERE p.deleted=0 AND lower(p.name)=? ORDER BY p.id LIMIT 10`).all(name);
  if (exact.length) return exact;
  return db.prepare(`${query} WHERE p.deleted=0 AND lower(p.name) LIKE ? ORDER BY p.name, p.id LIMIT 10`)
    .all(`%${name}%`);
}

async function findProduct(args) {
  const matches = await findProductMatches(args);
  return matches.length === 1 ? matches[0] : null;
}

async function resolveProductForTool(args) {
  const matches = await findProductMatches(args);
  if (matches.length === 1) return { product: matches[0] };
  if (matches.length > 1) {
    return { error: 'ambiguous_product', matches: matches.map(product => product.name) };
  }
  return { error: 'product_not_found' };
}

async function executeReadonlyTool(name, args) {
  if (name === 'list_products') return getProducts();
  if (name === 'get_product_details') {
    const resolved = await resolveProductForTool(args);
    return resolved.product ? productFinancial(resolved.product) : resolved;
  }
  if (name === 'calculate_profit') {
    const resolved = await resolveProductForTool(args);
    if (!resolved.product) return resolved;
    const product = resolved.product;
    const financial = await productFinancial(product);
    const quantity = args.quantity ? Number(args.quantity) : Number(product.quantity);
    return { product: product.name, quantity, unitCost: financial.unitCost, salePrice: financial.salePrice, unitProfit: financial.unitProfit, totalProfit: round(financial.unitProfit * quantity) };
  }
  if (name === 'compare_products') {
    let products = await getProducts();
    if (args.product_ids?.length) products = products.filter(p => args.product_ids.includes(p.id));
    return products.map(p => ({ id: p.id, name: p.name, unitCost: p.unitCost, salePrice: p.salePrice, realMargin: p.realMargin, totalProfit: p.totalProfit }));
  }
  if (name === 'get_dashboard_data') {
    const products = await getProducts();
    return {
      totalProducts: products.filter(p => !p.archived).length,
      totalCost: round(products.reduce((sum, p) => sum + p.totalCost, 0)),
      potentialProfit: round(products.reduce((sum, p) => sum + p.totalProfit, 0)),
      avgMargin: round(products.length ? products.reduce((sum, p) => sum + p.realMargin, 0) / products.length : 0)
    };
  }
  return { error: 'Ferramenta desconhecida.' };
}

app.get('/api/ai/history', authRequired, async (req, res) => {
  await migrateLegacyConversations(req.user.id);
  const threadId = String(req.query.conversationId || '');
  if (!threadId) return res.json([]);
  const thread = await db.prepare('SELECT id FROM ai_threads WHERE id=? AND user_id=?').get(threadId, req.user.id);
  if (!thread) return res.status(404).json({ error: 'Conversa não encontrada.' });
  res.json(await db.prepare('SELECT * FROM conversations WHERE thread_id=? AND user_id=? ORDER BY id ASC')
    .all(threadId, req.user.id));
});

app.get('/api/ai/conversations', authRequired, async (req, res) => {
  await migrateLegacyConversations(req.user.id);
  const items = await db.prepare(`
    SELECT t.id, t.title, t.created_at, t.updated_at,
      (SELECT c.content FROM conversations c WHERE c.thread_id=t.id AND c.user_id=t.user_id ORDER BY c.id DESC LIMIT 1) AS last_message
    FROM ai_threads t
    WHERE t.user_id=?
    ORDER BY t.updated_at DESC, t.created_at DESC
  `).all(req.user.id);
  res.json(items);
});

app.delete('/api/ai/conversations/:id', authRequired, async (req, res) => {
  const thread = await db.prepare('SELECT id FROM ai_threads WHERE id=? AND user_id=?').get(req.params.id, req.user.id);
  if (!thread) return res.status(404).json({ error: 'Conversa não encontrada.' });

  try {
    await d1.batch([
      { sql: 'DELETE FROM conversations WHERE thread_id=? AND user_id=?', params: [thread.id, req.user.id] },
      { sql: 'DELETE FROM ai_threads WHERE id=? AND user_id=?', params: [thread.id, req.user.id] }
    ]);
  } catch {
    return res.status(503).json({ error: 'Não foi possível excluir esta conversa do armazenamento D1.' });
  }
  res.json({ ok: true });
});

const maxAudioBytes = process.env.VERCEL === '1' ? 4 * 1024 * 1024 : MAX_AUDIO_BYTES;
app.post('/api/ai/transcribe', authRequired, (req, res, next) => {
  const maxAudioMegabytes = Math.floor(maxAudioBytes / (1024 * 1024));
  express.raw({ type: '*/*', limit: maxAudioBytes })(req, res, error => {
    if (!error) return next();
    if (error.type === 'entity.too.large') {
      return res.status(413).json({ error: `O áudio excede o limite de ${maxAudioMegabytes} MB neste ambiente.` });
    }
    return next(error);
  });
}, async (req, res) => {
  const mimeType = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  const extension = audioExtension(mimeType);
  if (!extension) return res.status(415).json({ error: 'Formato de áudio não compatível. Envie uma gravação WebM, MP4, OGG, WAV, MP3 ou FLAC.' });
  if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
    return res.status(400).json({ error: 'O áudio está vazio. Grave novamente e tente enviar.' });
  }
  if (req.body.length > maxAudioBytes) {
    const maxAudioMegabytes = Math.floor(maxAudioBytes / (1024 * 1024));
    return res.status(413).json({ error: `O áudio excede o limite de ${maxAudioMegabytes} MB neste ambiente.` });
  }
  if (!hasAudioSignature(mimeType, req.body)) {
    return res.status(415).json({ error: 'O conteúdo enviado não parece ser um áudio válido. Grave novamente e tente enviar.' });
  }
  const apiKey = process.env.GROQ_API_KEY;
  const correlationId = crypto.randomUUID();
  const transcriptionModel = process.env.GROQ_TRANSCRIPTION_MODEL || 'whisper-large-v3-turbo';
  if (!apiKey) {
    const requestId = await recordAiBackendFailure({
      feature: 'audio_transcription',
      errorType: 'missing_api_key',
      errorMessage: 'GROQ_API_KEY is not configured.',
      model: transcriptionModel,
      correlationId
    });
    return res.status(503).json({
      error: 'A transcrição está indisponível: a chave de API não está configurada.',
      errorType: 'missing_api_key',
      requestId
    });
  }

  try {
    const { data } = await trackedGroqRequest({
      endpoint: 'https://api.groq.com/openai/v1/audio/transcriptions',
      feature: 'audio_transcription',
      primaryModel: transcriptionModel,
      fallbackModels: [],
      correlationId,
      timeoutMs: process.env.VERCEL === '1' ? 25000 : 45000,
      buildRequest: model => {
        const form = new FormData();
        form.append('file', new Blob([req.body], { type: mimeType }), `mensagem.${extension}`);
        form.append('model', model);
        form.append('response_format', 'verbose_json');
        form.append('temperature', '0');
        form.append('prompt', 'Mensagem de voz para Luxus, assistente pessoal de gestão de negócio. Transcreva no idioma falado e preserve fielmente nomes de produtos, valores em reais, quantidades, margens e percentuais.');
        return { method: 'POST', body: form };
      },
      validateResponse: response => {
        if (typeof response?.text !== 'string') {
          throw new AiResponseError('invalid_response', 'The transcription response did not contain text.', 200);
        }
        if (!response.text.trim()) throw new AiResponseError('empty_response', 'No speech was detected in the audio.', 200);
      }
    });
    const transcript = data.text.trim();
    let translation = '';
    if (needsPortugueseTranslation(data.language)) {
      const { data: translated } = await trackedGroqRequest({
        feature: 'audio_translation',
        primaryModel: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile',
        fallbackModels: process.env.GROQ_FALLBACK_MODELS,
        correlationId,
        timeoutMs: process.env.VERCEL === '1' ? 20000 : 30000,
        buildRequest: model => ({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model,
            messages: [
              { role: 'system', content: 'Traduza a mensagem do usuário para português do Brasil. Preserve fielmente nomes próprios, nomes de produtos, valores, moedas, quantidades, percentuais e a intenção. Retorne somente a tradução, sem introdução, aspas ou comentários.' },
              { role: 'user', content: transcript }
            ],
            temperature: 0.1
          })
        }),
        validateResponse: response => {
          if (typeof response?.choices?.[0]?.message?.content !== 'string') {
            throw new AiResponseError('invalid_response', 'The translation response did not contain text.', 200);
          }
          if (!response.choices[0].message.content.trim()) {
            throw new AiResponseError('empty_response', 'The translation response was empty.', 200);
          }
        }
      });
      translation = typeof translated?.choices?.[0]?.message?.content === 'string'
        ? translated.choices[0].message.content.trim()
        : '';
    }
    await markAiResponseDelivered(correlationId, true);
    return res.json({ transcript, translation, language: data.language || '' });
  } catch (error) {
    if (error instanceof D1Error) {
      return res.status(503).json({
        error: 'Cloudflare D1 está indisponível; não foi possível persistir o log da chamada de áudio.',
        errorType: 'd1_unavailable',
        requestId: error.requestId || null
      });
    }
    if (error instanceof AiProviderError) {
      try {
        await markAiResponseDelivered(correlationId, false);
      } catch (logError) {
        if (!(logError instanceof D1Error)) throw logError;
        return res.status(503).json({
          error: 'Cloudflare D1 está indisponível; não foi possível atualizar o estado do log.',
          errorType: 'd1_unavailable',
          requestId: error.requestId
        });
      }
      return res.status(502).json({ error: error.message, errorType: error.errorType, requestId: error.requestId });
    }
    const requestId = await recordAiBackendFailure({
      feature: 'audio_transcription',
      errorType: 'internal_error',
      errorMessage: error.message,
      model: transcriptionModel,
      correlationId
    });
    await markAiResponseDelivered(correlationId, false);
    return res.status(500).json({
      error: 'Falha interna ao processar o áudio. Consulte o monitoramento administrativo.',
      errorType: 'internal_error',
      requestId
    });
  }
});

app.post('/api/ai/chat', authRequired, async (req, res) => {
  const message = String(req.body.message || '').trim();
  if (!message) return res.status(400).json({ error: 'Mensagem obrigatória.' });
  const inputType = req.body.inputType === 'audio' ? 'audio' : 'text';
  const originalTranscript = inputType === 'audio' && typeof req.body.originalTranscript === 'string'
    ? req.body.originalTranscript.trim()
    : null;
  const translation = inputType === 'audio' && typeof req.body.translation === 'string'
    ? req.body.translation.trim()
    : null;
  if (inputType === 'audio' && !originalTranscript) {
    return res.status(400).json({ error: 'A transcrição original do áudio é obrigatória.' });
  }
  const apiKey = process.env.GROQ_API_KEY;
  const primaryModel = process.env.GROQ_MODEL || 'llama-3.3-70b-versatile';
  const correlationId = crypto.randomUUID();
  if (!apiKey) {
    const requestId = await recordAiBackendFailure({
      feature: 'chat',
      errorType: 'missing_api_key',
      errorMessage: 'GROQ_API_KEY is not configured.',
      model: primaryModel,
      correlationId
    });
    return res.status(503).json({
      error: 'O Luxus está indisponível: a chave de API não está configurada.',
      errorType: 'missing_api_key',
      requestId
    });
  }

  await migrateLegacyConversations(req.user.id);
  let threadId = typeof req.body.conversationId === 'string' ? req.body.conversationId : '';
  const newThread = !threadId;
  if (threadId) {
    const thread = await db.prepare('SELECT id FROM ai_threads WHERE id=? AND user_id=?').get(threadId, req.user.id);
    if (!thread) return res.status(404).json({ error: 'Conversa não encontrada.' });
  } else {
    threadId = crypto.randomUUID();
  }
  const userMessageStatements = [];
  if (newThread) {
    userMessageStatements.push({
      sql: 'INSERT INTO ai_threads(id, user_id, title) VALUES (?, ?, ?)',
      params: [threadId, req.user.id, conversationTitle(message)]
    });
  }
  userMessageStatements.push(
    { sql: "UPDATE ai_threads SET updated_at=datetime('now') WHERE id=? AND user_id=?", params: [threadId, req.user.id] },
    { sql: `INSERT INTO conversations(role, content, thread_id, user_id, input_type, original_transcript, translation)
      VALUES (?, ?, ?, ?, ?, ?, ?)`,
    params: ['user', message, threadId, req.user.id, inputType, originalTranscript, translation] }
  );
  await d1.batch(userMessageStatements);
  const history = (await db.prepare('SELECT role, content FROM conversations WHERE thread_id=? AND user_id=? ORDER BY id DESC LIMIT 20')
    .all(threadId, req.user.id)).reverse();
  const messages = [
    {
      role: 'system',
      content: 'Você é Luxus, assistente pessoal de gestão do proprietário desta plataforma. Converse exclusivamente em português do Brasil, com linguagem natural, profissional e acolhedora. Consulte ferramentas para informações atuais e use os resultados reais; nunca invente dados ou sucesso. Nunca mostre JSON, nomes de ferramentas, argumentos, chamadas internas, IDs técnicos ou mensagens técnicas. Se uma ferramenta falhar, explique em linguagem natural que não foi possível concluir e não afirme sucesso. Se precisar identificar um produto antes de alterá-lo, use primeiro as ferramentas de consulta e depois solicite a alteração usando o produto identificado. Se houver mais de um produto compatível, pergunte qual deles. Para criar, editar ou excluir, prepare uma prévia usando a ferramenta de alteração; a alteração só será executada pelo botão Confirmar da interface. Nunca considere uma mensagem de chat como confirmação. Após a confirmação, a interface comunica somente uma operação concluída com sucesso real. Não repita uma alteração enquanto aguarda confirmação. Comece as respostas com uma conclusão curta; em análises financeiras, mostre produto, custo unitário, preço atual, lucro por unidade e margem; para comparações, use uma tabela enxuta.'
    },
    ...history.map(row => ({ role: row.role === 'assistant' ? 'assistant' : 'user', content: row.content }))
  ];

  let lastModel = primaryModel;
  try {
    const requestChat = () => trackedGroqRequest({
      feature: 'chat',
      primaryModel,
      fallbackModels: process.env.GROQ_FALLBACK_MODELS,
      conversationId: threadId,
      correlationId,
      timeoutMs: process.env.VERCEL === '1' ? 20000 : 30000,
      buildRequest: model => ({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, messages, tools: aiTools, tool_choice: 'auto', temperature: 0.2 })
      }),
      validateResponse: validateChatCompletion
    });
    const confirmations = [];
    let assistantContent = '';
    const maximumToolRounds = 3;
    for (let round = 0; round < maximumToolRounds; round += 1) {
      const request = await requestChat();
      lastModel = request.model;
      const choice = request.data.choices[0];
      const toolCalls = choice.message.tool_calls || [];
      if (!toolCalls.length) {
        assistantContent = naturalResponse(choice.message.content);
        break;
      }

      messages.push({
        role: 'assistant',
        content: choice.message.content || null,
        tool_calls: choice.message.tool_calls
      });

      for (const call of toolCalls) {
        const name = call.function.name;
        const args = JSON.parse(call.function.arguments || '{}');
        if (['create_product', 'update_product', 'delete_product'].includes(name)) {
          const resolved = name === 'create_product' ? { product: null } : await resolveProductForTool(args);
          const target = resolved.product;
          if (name !== 'create_product' && !target) {
            messages.push({
              role: 'tool',
              tool_call_id: call.id,
              content: JSON.stringify(resolved)
            });
            continue;
          }
          const pendingArgs = name === 'create_product'
            ? structuredClone(args)
            : { product_id: target.id, ...(name === 'update_product' ? { changes: structuredClone(args.changes) } : {}) };
          const id = crypto.randomUUID();
          await pendingState.save(mutationStateKey(id), {
            userId: req.user.id,
            conversationId: threadId,
            name,
            args: pendingArgs,
            expiresAt: Date.now() + 10 * 60 * 1000
          }, 10 * 60);
          const targetData = target ? {
            id: target.id,
            name: target.name,
            quantity: target.quantity,
            desired_margin: target.desired_margin,
            manual_price: target.manual_price,
            salePrice: (await productFinancial(target)).salePrice,
            category: target.category,
            description: target.description
          } : { name: args.name || 'Novo produto' };
          confirmations.push({
            id,
            conversationId: threadId,
            operation: name,
            title: name === 'delete_product' ? 'Confirmar exclusão' : name === 'create_product' ? 'Confirmar criação' : 'Confirmar alteração',
            target: targetData,
            changes: name === 'delete_product' ? { exclusaoLogica: true } : (name === 'update_product' ? args.changes : args),
            expiresAt: Date.now() + 10 * 60 * 1000
          });
          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: JSON.stringify({ status: 'awaiting_confirmation', operation: name })
          });
        } else {
          const result = await executeReadonlyTool(name, args);
          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: JSON.stringify(result)
          });
        }
      }

      if (confirmations.length) {
        assistantContent = confirmations.map(item =>
          item.operation === 'delete_product'
            ? `Preparei a exclusão de ${item.target.name}. Confira a prévia e confirme para concluir.`
            : item.operation === 'create_product'
              ? `Preparei a criação de ${item.target.name}. Confira a prévia e confirme para concluir.`
              : `Preparei a atualização de ${item.target.name}. Confira a prévia e confirme para concluir.`
        ).join('\n');
        break;
      }

      if (round === maximumToolRounds - 1) {
        assistantContent = 'Não consegui concluir essa consulta com segurança. Nenhuma alteração foi confirmada ou executada; tente novamente com mais detalhes.';
      }
    }

    assistantContent = naturalResponse(assistantContent);
    await d1.batch([
      { sql: 'INSERT INTO conversations(role, content, thread_id, user_id) VALUES (?, ?, ?, ?)', params: ['assistant', assistantContent, threadId, req.user.id] },
      { sql: "UPDATE ai_threads SET updated_at=datetime('now') WHERE id=? AND user_id=?", params: [threadId, req.user.id] }
    ]);
    await markAiResponseDelivered(correlationId, true);
    res.json({ reply: assistantContent, confirmations, conversationId: threadId });
  } catch (error) {
    if (error instanceof D1Error) {
      const requestId = await recordAiBackendFailure({
        feature: 'tool_execution',
        errorType: 'd1_unavailable',
        errorMessage: error.message,
        model: lastModel,
        conversationId: threadId,
        correlationId
      });
      return res.status(503).json({
        error: 'Não foi possível gravar a conversa ou o log remoto no Cloudflare D1.',
        errorType: 'd1_unavailable',
        requestId
      });
    }
    if (error instanceof AiProviderError) {
      await d1.batch([
        { sql: 'INSERT INTO conversations(role, content, thread_id, user_id) VALUES (?, ?, ?, ?)', params: ['assistant', error.message, threadId, req.user.id] },
        { sql: "UPDATE ai_threads SET updated_at=datetime('now') WHERE id=? AND user_id=?", params: [threadId, req.user.id] }
      ]);
      await markAiResponseDelivered(correlationId, false);
      return res.status(502).json({
        error: `${error.message} Código: ${error.errorType}.`,
        errorType: error.errorType,
        requestId: error.requestId
      });
    }

    const errorType = error instanceof RedisStateError
      ? 'tool_execution'
      : error instanceof AiResponseError
        ? error.errorType
        : 'internal_error';
    const userMessage = error instanceof RedisStateError
      ? 'A IA respondeu, mas não foi possível preparar a confirmação no Upstash Redis.'
      : error instanceof AiResponseError
        ? error.message
        : 'Falha interna no processamento da IA. Consulte o monitoramento administrativo.';
    const requestId = await recordAiBackendFailure({
      feature: errorType === 'tool_interpretation' ? 'tool_interpretation' : 'tool_execution',
      errorType,
      errorMessage: error.message,
      model: lastModel,
      conversationId: threadId,
      correlationId
    });
    await d1.batch([
      { sql: 'INSERT INTO conversations(role, content, thread_id, user_id) VALUES (?, ?, ?, ?)', params: ['assistant', userMessage, threadId, req.user.id] },
      { sql: "UPDATE ai_threads SET updated_at=datetime('now') WHERE id=? AND user_id=?", params: [threadId, req.user.id] }
    ]);
    await markAiResponseDelivered(correlationId, false);
    return res.status(error instanceof RedisStateError ? 503 : 500).json({
      error: `${userMessage} Código: ${errorType}.`,
      errorType,
      requestId
    });
  }
});

app.post('/api/ai/confirm/:id', authRequired, async (req, res) => {
  const key = mutationStateKey(req.params.id);
  const pending = await pendingState.read(key);
  if (!pending || pending.expiresAt < Date.now()) {
    await pendingState.delete(key);
    return res.status(410).json({ error: 'Confirmação expirada ou operação inválida.' });
  }
  if (pending.userId !== req.user.id || req.body?.conversationId !== pending.conversationId) {
    return res.status(404).json({ error: 'Confirmação não encontrada para esta conversa.' });
  }
  const conversation = await db.prepare('SELECT id FROM ai_threads WHERE id=? AND user_id=?').get(pending.conversationId, req.user.id);
  if (!conversation) {
    await pendingState.delete(key);
    return res.status(404).json({ error: 'A conversa vinculada à confirmação não existe mais.' });
  }
  try {
    validateToolArguments(pending.name, pending.args);
  } catch (error) {
    await pendingState.delete(key);
    return res.status(400).json({ error: 'A operação pendente não passou pela validação do servidor.', errorType: 'tool_interpretation' });
  }
  const consumed = await pendingState.consume(key);
  if (!consumed || consumed.userId !== req.user.id || consumed.conversationId !== pending.conversationId) {
    return res.status(410).json({ error: 'Esta confirmação já foi utilizada ou expirou.' });
  }
  try {
    let result;
    if (pending.name === 'delete_product') {
      const product = await findProduct(pending.args);
      if (!product) {
        const existing = Number.isInteger(pending.args.product_id)
          ? await db.prepare('SELECT id, name, deleted FROM products WHERE id=?').get(pending.args.product_id)
          : null;
        if (Number(existing?.deleted) === 1) {
          const message = `O produto ${existing.name} já estava excluído do catálogo; nenhuma nova alteração foi feita.`;
          await invalidateCache();
          const historySaved = await persistAiMutationOutcome({
            userId: req.user.id,
            conversationId: pending.conversationId,
            message,
            activityStatements: []
          });
          return res.json({
            ok: true,
            name: existing.name,
            message: historySaved ? message : `${message} Não foi possível salvar esta confirmação no histórico.`
          });
        }
        throw new Error('O produto não foi encontrado no catálogo. Nenhuma exclusão foi feita.');
      }
      const [mutation, verification] = await d1.batch([
        { sql: "UPDATE products SET deleted=1, updated_at=datetime('now') WHERE id=? AND deleted=0", params: [product.id] },
        { sql: 'SELECT id, deleted FROM products WHERE id=?', params: [product.id] }
      ]);
      if (Number(mutation.meta?.changes) !== 1 || Number(verification.results?.[0]?.deleted) !== 1) {
        throw new Error('A exclusão não foi concluída e verificada. Nenhuma confirmação de sucesso foi enviada.');
      }
      const message = `O produto ${product.name} foi excluído do catálogo com sucesso.`;
      const historySaved = await persistAiMutationOutcome({
        userId: req.user.id,
        conversationId: pending.conversationId,
        message,
        activityStatements: [{
          sql: `INSERT INTO activity(product_id,operation,origin,previous_values,new_values,result)
            VALUES (?,'product_deleted','ia',?,NULL,'sucesso')`,
          params: [product.id, JSON.stringify(product)]
        }]
      });
      result = {
        ok: true,
        name: product.name,
        message: historySaved ? message : `${message} Não foi possível salvar esta confirmação no histórico.`
      };
    } else if (pending.name === 'update_product') {
      const product = await findProduct(pending.args);
      if (!product) throw new Error('Produto não encontrado.');
      const changes = pending.args.changes || {};
      const supportedChanges = new Set(['name', 'description', 'category', 'quantity', 'manual_price', 'desired_margin']);
      if (Object.keys(changes).some(key => !supportedChanges.has(key))) throw new Error('Essa informação não pode ser alterada pelo assistente.');
      const margin = changes.desired_margin !== undefined ? Number(changes.desired_margin) : Number(product.desired_margin);
      const quantity = changes.quantity !== undefined ? Number(changes.quantity) : null;
      const manualPrice = changes.manual_price !== undefined ? Number(changes.manual_price) : null;
      if (!Number.isFinite(margin) || margin < 0 || margin >= 100) throw new Error('A margem deve ser entre 0% e menos de 100%.');
      if (quantity !== null && (!Number.isFinite(quantity) || quantity <= 0)) throw new Error('A quantidade deve ser maior que zero.');
      if (manualPrice !== null && (!Number.isFinite(manualPrice) || manualPrice < 0)) throw new Error('O preço deve ser zero ou maior.');
      const name = changes.name === undefined ? null : String(changes.name).trim();
      if (name !== null && !name) throw new Error('O nome do produto não pode ficar vazio.');
      let categoryId = product.category_id;
      const categoryChanged = changes.category !== undefined;
      if (categoryChanged) {
        const categoryName = changes.category == null ? '' : String(changes.category).trim();
        if (!categoryName) categoryId = null;
        else {
          categoryId = await ensureCategoryId(categoryName);
        }
      }
      const descriptionChanged = changes.description !== undefined;
      const description = changes.description == null ? null : String(changes.description);
      const costsSnapshot = await db.prepare('SELECT * FROM costs WHERE product_id=?').all(product.id);
      const activityValues = {
        ...product,
        ...(name === null ? {} : { name }),
        ...(descriptionChanged ? { description } : {}),
        ...(categoryChanged ? { category_id: categoryId } : {}),
        ...(quantity === null ? {} : { quantity }),
        ...(manualPrice === null ? {} : { manual_price: manualPrice }),
        desired_margin: margin,
        costs: costsSnapshot,
        totalCost: round(costsSnapshot.reduce((sum, cost) => sum + Number(cost.subtotal), 0))
      };
      const mutationResults = await d1.batch([
        { sql: `UPDATE products SET name=COALESCE(?, name), description=CASE WHEN ? THEN ? ELSE description END,
          category_id=CASE WHEN ? THEN ? ELSE category_id END, quantity=COALESCE(?, quantity),
          manual_price=COALESCE(?, manual_price), desired_margin=?, updated_at=datetime('now') WHERE id=? AND deleted=0`,
        params: [name, descriptionChanged ? 1 : 0, descriptionChanged ? description : null, categoryChanged ? 1 : 0, categoryId, quantity, manualPrice, margin, product.id] }
      ]);
      if (Number(mutationResults[0]?.meta?.changes) !== 1) {
        throw new Error('A alteração não foi aplicada. Nenhuma confirmação de sucesso foi enviada.');
      }
      const updatedProduct = await db.prepare('SELECT id, name, description, category_id, quantity, manual_price, desired_margin FROM products WHERE id=? AND deleted=0').get(product.id);
      if (!updatedProduct
        || updatedProduct.name !== (name ?? product.name)
        || Number(updatedProduct.quantity) !== Number(quantity ?? product.quantity)
        || Number(updatedProduct.desired_margin) !== margin
        || (manualPrice !== null && Number(updatedProduct.manual_price) !== manualPrice)
        || (descriptionChanged && updatedProduct.description !== description)
        || (categoryChanged && Number(updatedProduct.category_id || 0) !== Number(categoryId || 0))) {
        throw new Error('A alteração não pôde ser verificada. Nenhuma confirmação de sucesso foi enviada.');
      }
      const updatedName = changes.name || product.name;
      const message = `O produto ${updatedName} foi atualizado com sucesso.`;
      const historySaved = await persistAiMutationOutcome({
        userId: req.user.id,
        conversationId: pending.conversationId,
        message,
        activityStatements: [{
          sql: `INSERT INTO activity(product_id,operation,origin,previous_values,new_values,result)
            VALUES (?,'product_updated','ia',?,?, 'sucesso')`,
          params: [product.id, JSON.stringify(product), JSON.stringify({ ...activityValues, ...changes })]
        }]
      });
      result = { ok: true, name: updatedName, message: historySaved ? message : `${message} Não foi possível salvar esta confirmação no histórico.` };
    } else if (pending.name === 'create_product') {
      const args = pending.args;
      const quantity = args.quantity === undefined ? 1 : Number(args.quantity);
      const margin = args.desired_margin === undefined ? 30 : Number(args.desired_margin);
      const manualPrice = args.manual_price === undefined ? 0 : Number(args.manual_price);
      if (!String(args.name || '').trim()) throw new Error('Informe o nome do produto.');
      if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(margin) || margin < 0 || margin >= 100) throw new Error('Quantidade ou margem inválida.');
      if (!Number.isFinite(manualPrice) || manualPrice < 0) throw new Error('O preço deve ser zero ou maior.');
      const costs = Array.isArray(args.costs) ? args.costs : [];
      for (const cost of costs) {
        const value = Number(cost.value ?? 0);
        const costQuantity = Number(cost.quantity ?? 1);
        if (!Number.isFinite(value) || value < 0 || !Number.isFinite(costQuantity) || costQuantity <= 0) throw new Error('Verifique os valores dos custos informados.');
      }
      let categoryId = null;
      if (args.category) {
        categoryId = await ensureCategoryId(String(args.category).trim());
      }
      const identifier = `PRD-${String(Date.now()).slice(-8)}-${crypto.randomBytes(3).toString('hex')}`;
      const statements = [{
        sql: `INSERT INTO products(identifier,name,description,category_id,unit,quantity,manual_price,desired_margin)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        params: [identifier, String(args.name).trim(), args.description || null, categoryId, args.unit || 'un', quantity, manualPrice, margin]
      }];
      for (const cost of costs) {
        const value = Number(cost.value || 0);
        const costQuantity = Number(cost.quantity || 1);
        statements.push({
          sql: `INSERT INTO costs(product_id,name,category,value,quantity,unit,subtotal)
            SELECT id,?,?,?,?,?,? FROM products WHERE identifier=?`,
          params: [cost.name || 'Custo', cost.category || 'Outros', value, costQuantity, cost.unit || 'un', value * costQuantity, identifier]
        });
      }
      const costTotal = round(costs.reduce((sum, cost) => sum + Number(cost.value || 0) * Number(cost.quantity || 1), 0));
      const createdResults = await d1.batch(statements);
      if (Number(createdResults[0]?.meta?.changes) !== 1) {
        throw new Error('O produto não foi criado. Nenhuma confirmação de sucesso foi enviada.');
      }
      const createdProduct = await db.prepare('SELECT id, name FROM products WHERE identifier=?').get(identifier);
      if (!createdProduct || createdProduct.name !== String(args.name).trim()) {
        throw new Error('A criação não pôde ser verificada. Nenhuma confirmação de sucesso foi enviada.');
      }
      const message = `O produto ${createdProduct.name} foi criado com sucesso.`;
      const historySaved = await persistAiMutationOutcome({
        userId: req.user.id,
        conversationId: pending.conversationId,
        message,
        activityStatements: [{
          sql: `INSERT INTO activity(product_id,operation,origin,previous_values,new_values,result)
            VALUES (?,'product_created','ia',NULL,?,'sucesso')`,
          params: [createdProduct.id, JSON.stringify({ ...args, totalCost: costTotal })]
        }]
      });
      result = { ok: true, name: createdProduct.name, message: historySaved ? message : `${message} Não foi possível salvar esta confirmação no histórico.` };
    }
    await invalidateCache();
    res.json(result);
  } catch (error) {
    const errorType = error instanceof D1Error ? 'd1_unavailable' : 'tool_execution';
    const requestId = await recordAiBackendFailure({
      feature: 'tool_execution',
      errorType,
      errorMessage: error.message,
      model: process.env.GROQ_MODEL || 'not_applicable',
      conversationId: pending.conversationId
    });
    if (error instanceof D1Error) {
      try {
        const remainingSeconds = Math.max(1, Math.ceil((pending.expiresAt - Date.now()) / 1000));
        await pendingState.save(key, pending, remainingSeconds);
      } catch (restoreError) {
        reportAiMonitoringFailure(restoreError, { requestId, feature: 'tool_execution', errorType: 'confirmation_restore_failed' });
      }
    }
    res.status(error instanceof D1Error ? 503 : 400).json({
      error: error instanceof D1Error
        ? 'A operação não foi concluída: o armazenamento remoto está indisponível. Tente confirmar novamente.'
        : error.message || 'A operação não foi concluída.',
      errorType,
      requestId
    });
  }
});

async function persistAiMutationOutcome({ userId, conversationId, message, activityStatements }) {
  try {
    await d1.batch([
      ...activityStatements,
      {
        sql: 'INSERT INTO conversations(role, content, thread_id, user_id) VALUES (?, ?, ?, ?)',
        params: ['assistant', message, conversationId, userId]
      },
      { sql: "UPDATE ai_threads SET updated_at=datetime('now') WHERE id=? AND user_id=?", params: [conversationId, userId] }
    ]);
    return true;
  } catch (error) {
    await recordAiBackendFailure({
      feature: 'tool_execution',
      errorType: 'd1_unavailable',
      errorMessage: error.message,
      model: process.env.GROQ_MODEL || 'not_applicable',
      conversationId
    });
    return false;
  }
}

app.post('/api/ai/cancel/:id', authRequired, async (req, res) => {
  const key = mutationStateKey(req.params.id);
  const pending = await pendingState.read(key);
  if (!pending) return res.status(404).json({ error: 'Confirmação não encontrada.' });
  if (pending.userId !== req.user.id || req.body?.conversationId !== pending.conversationId) {
    return res.status(404).json({ error: 'Confirmação não encontrada para esta conversa.' });
  }
  await pendingState.delete(key);
  const message = 'A operação foi cancelada. Nenhuma alteração foi feita.';
  const historySaved = await persistAiMutationOutcome({
    userId: req.user.id,
    conversationId: pending.conversationId,
    message,
    activityStatements: []
  });
  res.json({ ok: true, message: historySaved ? message : `${message} Não foi possível salvar esta confirmação no histórico.` });
});

app.get('/api/admin/ai/monitoring', authRequired, adminRequired, async (req, res) => {
  await ensureAiMonitoringSchema();
  const configuredModels = getModelChain(process.env.GROQ_MODEL || 'llama-3.3-70b-versatile');
  const transcriptionModel = process.env.GROQ_TRANSCRIPTION_MODEL || 'whisper-large-v3-turbo';
  const modelStatements = [...configuredModels, transcriptionModel].map(model => ({
    sql: `SELECT model, response_model, status, error_type, created_at
      FROM ai_call_logs WHERE provider='groq' AND model=? AND created_at >= datetime('now', '-90 days')
      ORDER BY created_at DESC, attempt DESC LIMIT 1`,
    params: [model]
  }));
  const [statsResult, logsResult, dailyResult, errorResult, ...modelResults] = await d1.batch([
    {
      sql: `SELECT
        SUM(CASE WHEN provider='groq' THEN 1 ELSE 0 END) AS total_calls,
        SUM(CASE WHEN provider='groq' AND status='success' THEN 1 ELSE 0 END) AS successful_calls,
        SUM(CASE WHEN provider='groq' AND status='error' THEN 1 ELSE 0 END) AS failed_calls,
        SUM(CASE WHEN provider='groq' AND final_response_delivered=0 THEN 1 ELSE 0 END) AS undelivered_count,
        COALESCE(ROUND(100.0 * SUM(CASE WHEN provider='groq' AND status='success' THEN 1 ELSE 0 END) /
          NULLIF(SUM(CASE WHEN provider='groq' THEN 1 ELSE 0 END), 0), 1), 0) AS success_rate,
        COALESCE(SUM(CASE WHEN provider='groq' THEN COALESCE(input_tokens, 0) ELSE 0 END), 0) AS input_tokens,
        COALESCE(SUM(CASE WHEN provider='groq' THEN COALESCE(output_tokens, 0) ELSE 0 END), 0) AS output_tokens,
        COALESCE(SUM(CASE WHEN provider='groq' THEN COALESCE(input_tokens, 0) + COALESCE(output_tokens, 0) ELSE 0 END), 0) AS total_tokens,
        COALESCE(ROUND(AVG(CASE WHEN provider='groq' THEN duration_ms END)), 0) AS average_duration_ms,
        SUM(CASE WHEN provider='groq' AND fallback_used=1 THEN 1 ELSE 0 END) AS fallback_count,
        SUM(CASE WHEN provider='groq' AND feature='audio_transcription' THEN 1 ELSE 0 END) AS transcription_count,
        SUM(CASE WHEN provider='groq' AND feature='audio_transcription' AND status='error' THEN 1 ELSE 0 END) AS transcription_errors,
        COALESCE(ROUND(AVG(CASE WHEN provider='groq' AND feature='audio_transcription' THEN duration_ms END)), 0) AS transcription_average_duration_ms,
        SUM(CASE WHEN provider='groq' AND feature='audio_translation' AND status='error' THEN 1 ELSE 0 END) AS translation_errors,
        SUM(CASE WHEN provider='luxus-backend' AND status='error' THEN 1 ELSE 0 END) AS internal_error_count,
        (SELECT created_at FROM ai_call_logs WHERE provider='groq' AND status='success'
          AND created_at >= datetime('now', '-90 days') ORDER BY created_at DESC, attempt DESC LIMIT 1) AS last_success_at,
        (SELECT created_at FROM ai_call_logs WHERE status='error'
          AND created_at >= datetime('now', '-90 days') ORDER BY created_at DESC, attempt DESC LIMIT 1) AS last_failure_at,
        (SELECT error_type FROM ai_call_logs WHERE provider='luxus-backend' AND status='error'
          AND feature IN ('chat', 'tool_execution', 'tool_interpretation') AND created_at >= datetime('now', '-90 days')
          ORDER BY created_at DESC LIMIT 1) AS last_backend_error_type,
        (SELECT created_at FROM ai_call_logs WHERE provider='luxus-backend' AND status='error'
          AND feature IN ('chat', 'tool_execution', 'tool_interpretation') AND created_at >= datetime('now', '-90 days')
          ORDER BY created_at DESC LIMIT 1) AS last_backend_error_at
      FROM ai_call_logs WHERE created_at >= datetime('now', '-90 days')`
    },
    {
      sql: `SELECT operation_id, correlation_id, provider, model, response_model, feature, status, final_response_delivered, fallback_triggered,
          fallback_model, fallback_used, error_type, error_message, attempt, created_at
        FROM ai_call_logs
        WHERE provider='groq' AND created_at >= datetime('now', '-90 days')
        ORDER BY created_at DESC, attempt DESC LIMIT 300`
    },
    {
      sql: `SELECT strftime('%Y-%m-%d', created_at) AS date,
          COALESCE(SUM(COALESCE(input_tokens, 0)), 0) AS input_tokens,
          COALESCE(SUM(COALESCE(output_tokens, 0)), 0) AS output_tokens
        FROM ai_call_logs WHERE provider='groq' AND created_at >= datetime('now', '-13 days')
        GROUP BY strftime('%Y-%m-%d', created_at) ORDER BY date ASC`
    },
    {
      sql: `SELECT error_type, COUNT(*) AS count
        FROM ai_call_logs WHERE status='error' AND error_type IS NOT NULL AND created_at >= datetime('now', '-90 days')
        GROUP BY error_type ORDER BY count DESC LIMIT 10`
    },
    ...modelStatements
  ]);
  const stats = statsResult.results?.[0];
  if (!stats || !Array.isArray(logsResult.results) || !Array.isArray(dailyResult.results)
    || !Array.isArray(errorResult.results) || modelResults.length !== modelStatements.length
    || modelResults.some(result => !Array.isArray(result.results))) {
    throw new Error('Cloudflare D1 returned an incomplete result for AI monitoring.');
  }
  const rows = logsResult.results;
  const operations = new Map();
  for (const row of rows) {
    if (row.feature === 'chat') {
      if (!operations.has(row.operation_id)) operations.set(row.operation_id, []);
      operations.get(row.operation_id).push(row);
    }
  }
  const latestOperation = operations.values().next().value || [];
  const latestOperationSucceeded = latestOperation.some(row => row.status === 'success');
  const latestOperationHadFailure = latestOperation.some(row => row.status === 'error');
  const backendFailureIsLatest = Boolean(stats.last_backend_error_at
    && (!latestOperation[0]?.created_at || stats.last_backend_error_at > latestOperation[0].created_at));
  const finalResponseDelivered = latestOperation.find(row => row.final_response_delivered !== null && row.final_response_delivered !== undefined)?.final_response_delivered;
  const status = !latestOperation.length
    ? backendFailureIsLatest
      ? stats.last_backend_error_type === 'missing_api_key' || stats.last_backend_error_type === 'd1_unavailable' ? 'unavailable' : 'degraded'
      : 'unknown'
    : !latestOperationSucceeded
      ? 'unavailable'
      : finalResponseDelivered === 0
        ? 'degraded'
        : latestOperationHadFailure
          ? 'degraded'
          : backendFailureIsLatest
            ? stats.last_backend_error_type === 'missing_api_key' || stats.last_backend_error_type === 'd1_unavailable' ? 'unavailable' : 'degraded'
            : 'healthy';
  const latestFailure = latestOperation.find(row => row.status === 'error');
  const lastSuccessfulInOperation = latestOperation.find(row => row.status === 'success');
  const modelHealth = configuredModels.map((model, index) => {
    const lastCall = modelResults[index]?.results?.[0];
    return {
      model,
      role: index === 0 ? 'principal' : 'fallback',
      status: !lastCall ? 'not_called' : lastCall.status === 'success' ? 'success' : 'error',
      lastCallAt: lastCall?.created_at || null,
      lastErrorType: lastCall?.error_type || null
    };
  });
  const transcriptionHealth = modelResults[configuredModels.length]?.results?.[0];
  modelHealth.push({
    model: transcriptionModel,
    role: 'transcription',
    status: !transcriptionHealth ? 'not_called' : transcriptionHealth.status === 'success' ? 'success' : 'error',
    lastCallAt: transcriptionHealth?.created_at || null,
    lastErrorType: transcriptionHealth?.error_type || null
  });
  const alert = status === 'unavailable'
    ? {
        type: 'unavailable',
        message: backendFailureIsLatest && stats.last_backend_error_type
          ? `Falha interna mais recente: ${stats.last_backend_error_type}.`
          : latestFailure
          ? `Todas as tentativas terminaram sem resposta. Último erro: ${latestFailure.error_type || 'falha interna'}.`
          : 'Ainda não há uma chamada bem-sucedida registrada.'
      }
    : status === 'degraded'
      ? {
          type: finalResponseDelivered === 0 || backendFailureIsLatest ? 'backend_error' : 'fallback',
          message: finalResponseDelivered === 0
            ? 'O provedor respondeu, mas ocorreu uma falha no backend antes da entrega da resposta final.'
            : backendFailureIsLatest && stats.last_backend_error_type
              ? `Falha interna mais recente: ${stats.last_backend_error_type}.`
              : `A chamada mais recente precisou de fallback e foi respondida por ${lastSuccessfulInOperation?.response_model || lastSuccessfulInOperation?.model}.`
        }
      : status === 'healthy' && stats.last_failure_at && stats.last_success_at > stats.last_failure_at
        ? { type: 'recovered', message: `A IA voltou a responder em ${stats.last_success_at}.` }
        : null;

  res.json({
    summary: {
      status,
      totalCalls: Number(stats.total_calls || 0),
      successfulCalls: Number(stats.successful_calls || 0),
      failedCalls: Number(stats.failed_calls || 0),
      undeliveredResponses: Number(stats.undelivered_count || 0),
      successRate: Number(stats.success_rate || 0),
      inputTokens: Number(stats.input_tokens || 0),
      outputTokens: Number(stats.output_tokens || 0),
      totalTokens: Number(stats.total_tokens || 0),
      averageDurationMs: Number(stats.average_duration_ms || 0),
      fallbackCount: Number(stats.fallback_count || 0),
      lastSuccessfulCall: stats.last_success_at || null,
      lastFailure: stats.last_failure_at || null,
      transcriptionCount: Number(stats.transcription_count || 0),
      transcriptionErrors: Number(stats.transcription_errors || 0),
      transcriptionAverageDurationMs: Number(stats.transcription_average_duration_ms || 0),
      transcriptionModel,
      translationErrors: Number(stats.translation_errors || 0),
      internalErrors: Number(stats.internal_error_count || 0),
      provider: 'groq',
      primaryModel: configuredModels[0] || null,
      alert
    },
    models: modelHealth,
    dailyUsage: dailyResult.results,
    errorBreakdown: errorResult.results
  });
});

app.get('/api/admin/ai/logs', authRequired, adminRequired, async (req, res) => {
  await ensureAiMonitoringSchema();
  const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 50));
  const offset = Math.max(0, Number.parseInt(req.query.offset, 10) || 0);
  const filters = [];
  const params = [];
  const allowedStatuses = new Set(['success', 'error']);
  const allowedProviders = new Set(['groq', 'luxus-backend']);

  if (req.query.model) {
    filters.push('model=?');
    params.push(String(req.query.model).slice(0, 200));
  }
  if (allowedStatuses.has(req.query.status)) {
    filters.push('status=?');
    params.push(req.query.status);
  }
  if (req.query.errorType) {
    filters.push('error_type=?');
    params.push(String(req.query.errorType).slice(0, 100));
  }
  if (allowedProviders.has(req.query.provider)) {
    filters.push('provider=?');
    params.push(req.query.provider);
  }
  if (req.query.feature) {
    filters.push('feature=?');
    params.push(String(req.query.feature).slice(0, 80));
  }
  if (typeof req.query.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from)) {
    filters.push('created_at>=?');
    params.push(`${req.query.from} 00:00:00`);
  }
  if (typeof req.query.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to)) {
    filters.push('created_at<=?');
    params.push(`${req.query.to} 23:59:59.999`);
  }
  const [countResult, logsResult] = await d1.batch([
    { sql: `SELECT COUNT(*) AS total FROM ai_call_logs WHERE created_at >= datetime('now', '-90 days')${filters.length ? ` AND ${filters.join(' AND ')}` : ''}`, params },
    {
      sql: `SELECT id, operation_id, correlation_id, request_id, provider_request_id, provider, model, response_model,
          feature, status, final_response_delivered, http_status, duration_ms, input_tokens, output_tokens, total_tokens, fallback_triggered,
          fallback_used,
          fallback_model, error_type, error_message, conversation_id, attempt, created_at
        FROM ai_call_logs WHERE created_at >= datetime('now', '-90 days')${filters.length ? ` AND ${filters.join(' AND ')}` : ''} ORDER BY created_at DESC, attempt DESC LIMIT ? OFFSET ?`,
      params: [...params, limit, offset]
    }
  ]);
  if (!countResult.results?.[0] || !Array.isArray(logsResult.results)) {
    throw new Error('Cloudflare D1 returned an incomplete result for AI log history.');
  }
  res.json({
    total: Number(countResult.results[0].total || 0),
    limit,
    offset,
    logs: logsResult.results
  });
});

app.get('/api/ai/status', authRequired, (req, res) => {
  res.json({ configured: Boolean(process.env.GROQ_API_KEY) });
});

app.get('/api/integrations/status', authRequired, async (req, res) => {
  const redisTest = await redisCommand('PING');
  let d1Connected = false;
  try {
    d1Connected = (await d1.first('SELECT 1 AS ok'))?.ok === 1;
  } catch {}
  res.json({
    redis: { configured: Boolean(process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN), connected: Boolean(redisTest) },
    groq: { configured: Boolean(process.env.GROQ_API_KEY), modelConfigured: Boolean(process.env.GROQ_MODEL) },
    cloudflareD1: { configured: d1.configured, connected: d1Connected }
  });
});

app.use(express.static(path.join(__dirname, 'dist')));
app.get('/*splat', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  res.sendFile(path.join(__dirname, 'dist', 'index.html'));
});
app.use((req, res) => res.status(404).json({ error: 'Rota não encontrada.' }));

const port = Number(process.env.PORT || 3000);

app.use(async (error, req, res, next) => {
  if (res.headersSent) return next(error);
  const status = error instanceof D1Error || error instanceof RedisStateError ? 503 : 500;
  const isAiRoute = req.path.startsWith('/api/ai/') || req.path.startsWith('/api/admin/ai/');
  const isAiMonitoringRoute = req.path.startsWith('/api/admin/ai/');
  const errorType = error instanceof D1Error
    ? 'd1_unavailable'
    : error instanceof RedisStateError
      ? 'tool_execution'
      : 'internal_error';
  let requestId = error.requestId || null;
  if (isAiRoute) {
    try {
      requestId = await recordAiBackendFailure({
        feature: isAiMonitoringRoute
          ? 'monitoring'
          : req.path.includes('/transcribe')
            ? 'audio_transcription'
            : /\/api\/ai\/(confirm|cancel)\//.test(req.path)
              ? 'tool_execution'
              : 'chat',
        errorType,
        errorMessage: error.message,
        model: req.path.includes('/transcribe')
          ? process.env.GROQ_TRANSCRIPTION_MODEL || 'whisper-large-v3-turbo'
          : process.env.GROQ_MODEL || 'llama-3.3-70b-versatile'
      });
    } catch (logError) {
      if (!(logError instanceof D1Error)) return next(logError);
      console.error('AI monitor could not persist an error record:', sanitizeProviderMessage(logError.message));
    }
  }
  const message = error instanceof D1Error
    ? 'Cloudflare D1 está indisponível; não foi possível persistir a conversa ou o log.'
    : error instanceof RedisStateError
      ? 'Upstash Redis está indisponível; a ferramenta não pôde preparar a confirmação.'
    : isAiMonitoringRoute
      ? `Falha ao consultar o monitoramento da IA: ${sanitizeProviderMessage(error.message || 'erro desconhecido')}`
      : isAiRoute
        ? 'Falha interna no processamento da IA. Consulte o monitoramento administrativo.'
        : 'Não foi possível concluir esta solicitação.';
  res.status(status).json({ error: message, ...(isAiRoute ? { errorType, requestId } : {}) });
});

async function start({ listenPort = port } = {}) {
  await ensureAiMonitoringSchema();
  await d1.batch([
    'SELECT id, name, email, password_hash, is_admin, created_at FROM users LIMIT 0',
    'SELECT token, user_id, expires_at FROM sessions LIMIT 0',
    'SELECT id, name, created_at FROM categories LIMIT 0',
    'SELECT id, identifier, name, description, category_id, image_url, unit, quantity, manual_price, desired_margin, observations, archived, deleted, created_at, updated_at FROM products LIMIT 0',
    'SELECT id, product_id, name, category, value, quantity, unit, subtotal, created_at FROM costs LIMIT 0',
    'SELECT id, product_id, operation, origin, previous_values, new_values, result, created_at FROM activity LIMIT 0',
    'SELECT id, user_id, title, created_at, updated_at FROM ai_threads LIMIT 0',
    'SELECT id, role, content, created_at, thread_id, user_id, input_type, original_transcript, translation FROM conversations LIMIT 0',
    'SELECT id, operation_id, request_id, provider, model, response_model, status, final_response_delivered, duration_ms, total_tokens, created_at FROM ai_call_logs LIMIT 0'
  ].map(sql => ({ sql })));
  return app.listen(listenPort, '0.0.0.0', () => {
    console.log(`Lucro disponível em http://0.0.0.0:${listenPort}`);
  });
}

if (require.main === module) {
  start().catch(() => {
    console.error('Inicialização cancelada: configure CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_D1_DATABASE_ID e CLOUDFLARE_API_TOKEN e verifique a conexão com Cloudflare D1.');
    process.exitCode = 1;
  });
}

module.exports = { app, start, d1, pendingState };

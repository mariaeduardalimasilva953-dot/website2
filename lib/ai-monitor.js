const crypto = require('node:crypto');

const DEFAULT_FALLBACK_MODELS = [
  'openai/gpt-oss-20b',
  'openai/gpt-oss-safeguard-20b'
];

const errorMessages = {
  invalid_request: 'A Groq rejeitou a requisição como inválida.',
  model_incompatible: 'O modelo não é compatível com esta requisição.',
  invalid_api_key: 'A chave de API da Groq foi rejeitada (HTTP 401).',
  access_denied: 'A Groq negou acesso ao modelo ou endpoint (HTTP 403).',
  model_not_found: 'O modelo ou endpoint não foi encontrado (HTTP 404).',
  timeout: 'A chamada à Groq excedeu o tempo limite.',
  rate_limit: 'A Groq limitou a requisição (HTTP 429).',
  provider_error: 'A Groq retornou um erro de serviço.',
  provider_unavailable: 'A Groq está temporariamente indisponível.',
  empty_response: 'A Groq retornou uma resposta vazia.',
  invalid_response: 'A Groq retornou uma resposta inválida.',
  connection_error: 'Não foi possível conectar à Groq.',
  internal_error: 'O backend não conseguiu concluir a solicitação de IA.',
  tool_interpretation: 'A resposta da IA contém uma chamada de ferramenta inválida.'
};

class AiResponseError extends Error {
  constructor(errorType, message, statusCode = null) {
    super(message);
    this.name = 'AiResponseError';
    this.errorType = errorType;
    this.statusCode = statusCode;
  }
}

class AiProviderError extends Error {
  constructor({ errorType, providerMessage, statusCode, model, feature, requestId, operationId, attempts }) {
    const detail = sanitizeProviderMessage(providerMessage);
    super(errorMessages[errorType] || errorMessages.provider_error);
    this.name = 'AiProviderError';
    this.errorType = errorType;
    this.providerMessage = detail;
    this.statusCode = statusCode;
    this.model = model;
    this.feature = feature;
    this.requestId = requestId;
    this.operationId = operationId;
    this.attempts = attempts;
  }
}

function sanitizeProviderMessage(value) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/Bearer\s+[^\s,;]+/gi, 'Bearer [REDACTED]')
    .replace(/\b(?:gsk_[A-Za-z0-9_-]+|cfut_[A-Za-z0-9_-]+|sk-[A-Za-z0-9_-]+)\b/g, '[REDACTED]')
    .replace(/\b(authorization|api[_ -]?key|access[_ -]?token)\s*[:=]\s*["']?[^,\s"']+/gi, '$1=[REDACTED]')
    .slice(0, 1000);
}

function getModelChain(primaryModel, configuredFallbacks = process.env.GROQ_FALLBACK_MODELS) {
  const fallbackModels = Array.isArray(configuredFallbacks)
    ? configuredFallbacks
    : typeof configuredFallbacks === 'string' && configuredFallbacks.trim()
      ? configuredFallbacks.split(',').map(model => model.trim()).filter(Boolean)
      : DEFAULT_FALLBACK_MODELS;
  return [...new Set([primaryModel, ...fallbackModels].filter(Boolean))].slice(0, DEFAULT_FALLBACK_MODELS.length + 1);
}

function extractProviderMessage(data, fallback) {
  const value = data?.error?.message || data?.message || fallback;
  return sanitizeProviderMessage(typeof value === 'string' ? value : fallback);
}

function classifyHttpError(statusCode, providerMessage) {
  if (statusCode === 400) {
    const modelSpecific = /\bmodel\b.*\b(invalid|not found|unavailable|unsupported|not supported|does not support)\b|(?:unsupported|not supported).*model|tool.*unsupported/i.test(providerMessage);
    return modelSpecific ? 'model_incompatible' : 'invalid_request';
  }
  if (statusCode === 401) return 'invalid_api_key';
  if (statusCode === 403) return 'access_denied';
  if (statusCode === 404) return 'model_not_found';
  if (statusCode === 408) return 'timeout';
  if (statusCode === 429) return 'rate_limit';
  if (statusCode === 500 || statusCode === 502 || statusCode === 503 || statusCode === 504) return 'provider_unavailable';
  return 'provider_error';
}

function normalizeFailure(error) {
  if (error instanceof AiResponseError) {
    return {
      errorType: error.errorType,
      providerMessage: sanitizeProviderMessage(error.message),
      statusCode: error.statusCode
    };
  }

  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
    return { errorType: 'timeout', providerMessage: sanitizeProviderMessage(error.message), statusCode: 408 };
  }

  return {
    errorType: 'connection_error',
    providerMessage: sanitizeProviderMessage(error?.message || 'Connection failed'),
    statusCode: null
  };
}

function canFallback({ errorType, statusCode }) {
  if (['model_incompatible', 'model_not_found', 'timeout', 'rate_limit', 'provider_unavailable', 'empty_response', 'invalid_response', 'tool_interpretation', 'connection_error'].includes(errorType)) {
    return true;
  }
  return statusCode >= 500 && statusCode <= 599;
}

function readUsage(data) {
  const usage = data?.usage;
  if (!usage || typeof usage !== 'object') {
    return { inputTokens: null, outputTokens: null, totalTokens: null };
  }
  const inputTokens = Number.isFinite(Number(usage.prompt_tokens ?? usage.input_tokens))
    ? Number(usage.prompt_tokens ?? usage.input_tokens)
    : null;
  const outputTokens = Number.isFinite(Number(usage.completion_tokens ?? usage.output_tokens))
    ? Number(usage.completion_tokens ?? usage.output_tokens)
    : null;
  const totalTokens = Number.isFinite(Number(usage.total_tokens))
    ? Number(usage.total_tokens)
    : inputTokens !== null || outputTokens !== null
      ? (inputTokens || 0) + (outputTokens || 0)
      : null;
  return { inputTokens, outputTokens, totalTokens };
}

async function requestGroqWithFallback({
  endpoint,
  apiKey,
  primaryModel,
  fallbackModels,
  feature,
  conversationId = null,
  timeoutMs = 30000,
  fetchImpl = globalThis.fetch,
  buildRequest,
  validateResponse,
  recordAttempt,
  onMonitoringError
}) {
  const models = getModelChain(primaryModel, fallbackModels);
  if (!models.length) throw new TypeError('At least one Groq model must be configured.');
  if (typeof recordAttempt !== 'function') throw new TypeError('recordAttempt must be a function.');

  const operationId = crypto.randomUUID();
  const attempts = [];

  for (let index = 0; index < models.length; index += 1) {
    const model = models[index];
    const requestId = crypto.randomUUID();
    const startedAt = Date.now();
    let providerRequestId = null;
    let responseStatus = null;
    let data = null;
    let failure = null;

    try {
      const requestOptions = await buildRequest(model, index);
      const response = await fetchImpl(endpoint, {
        ...requestOptions,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          ...requestOptions.headers
        },
        signal: AbortSignal.timeout(timeoutMs)
      });
      responseStatus = response.status;
      providerRequestId = response.headers?.get?.('x-groq-request-id')
        || response.headers?.get?.('x-request-id')
        || response.headers?.get?.('request-id')
        || null;

      try {
        data = await response.json();
      } catch {
        if (response.ok) throw new AiResponseError('invalid_response', 'The provider response was not valid JSON.', response.status);
        data = null;
      }

      if (!response.ok) {
        const providerMessage = extractProviderMessage(data, `HTTP ${response.status}`);
        throw new AiResponseError(classifyHttpError(response.status, providerMessage), providerMessage, response.status);
      }
      if (typeof validateResponse === 'function') await validateResponse(data);
    } catch (error) {
      failure = normalizeFailure(error);
    }

    const nextModel = models[index + 1];
    const fallbackTriggered = Boolean(failure && nextModel && canFallback(failure));
    const usage = readUsage(data);
    const record = {
      operationId,
      requestId,
      providerRequestId,
      conversationId,
      provider: 'groq',
      model,
      responseModel: typeof data?.model === 'string' ? data.model : null,
      feature,
      status: failure ? 'error' : 'success',
      httpStatus: failure?.statusCode ?? responseStatus,
      durationMs: Math.max(0, Date.now() - startedAt),
      ...usage,
      fallbackTriggered,
      fallbackUsed: index > 0,
      fallbackModel: fallbackTriggered ? nextModel : index > 0 ? model : null,
      errorType: failure?.errorType || null,
      errorMessage: failure?.providerMessage || null,
      attempt: index + 1,
      createdAt: new Date().toISOString()
    };
    attempts.push(record);
    try {
      await recordAttempt(record);
    } catch (error) {
      try {
        await onMonitoringError?.(error, record);
      } catch {
        // Monitoring failures must never replace the provider result.
      }
    }

    if (!failure) return { data, model, operationId, requestId, attempts };
    if (!fallbackTriggered) {
      throw new AiProviderError({
        ...failure,
        model,
        feature,
        requestId,
        operationId,
        attempts
      });
    }
  }

  const last = attempts.at(-1);
  throw new AiProviderError({
    errorType: last.errorType,
    providerMessage: last.errorMessage,
    statusCode: last.httpStatus,
    model: last.model,
    feature,
    requestId: last.requestId,
    operationId,
    attempts
  });
}

module.exports = {
  DEFAULT_FALLBACK_MODELS,
  AiProviderError,
  AiResponseError,
  canFallback,
  classifyHttpError,
  getModelChain,
  readUsage,
  requestGroqWithFallback,
  sanitizeProviderMessage
};

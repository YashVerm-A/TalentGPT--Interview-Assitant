/**
 * Provider errors are deliberately small and safe to log: they never contain
 * API keys, request bodies, resume text or full provider responses.
 */
export class LlmError extends Error {
  constructor(message, { provider, status = 0, code = 'LLM_ERROR', retryable = false, cause } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = 'LlmError';
    this.provider = provider;
    this.status = status;
    this.code = code;
    this.retryable = retryable;
  }
}

export class AllProvidersFailedError extends Error {
  constructor(attempts = []) {
    super('All configured AI providers are unavailable right now. Please try again in a minute.');
    this.name = 'AllProvidersFailedError';
    this.code = 'ALL_PROVIDERS_FAILED';
    this.attempts = attempts.map((entry) => ({
      provider: entry.provider,
      code: entry.code,
      status: entry.status,
      retryable: entry.retryable
    }));
  }
}

export function isRetryableStatus(status) {
  return status === 408 || status === 409 || status === 425 || status === 429 || status >= 500;
}

export function providerErrorFromResponse(provider, status, body = '') {
  const snippet = String(body || '')
    .replace(/\s+/g, ' ')
    .slice(0, 240);
  return new LlmError(`${provider} returned HTTP ${status}${snippet ? `: ${snippet}` : ''}`, {
    provider,
    status,
    code: `HTTP_${status}`,
    retryable: isRetryableStatus(status)
  });
}

export function isAbortError(error) {
  return (
    error?.name === 'AbortError' ||
    error?.code === 'ABORT_ERR' ||
    /aborted|aborterror/i.test(String(error?.message || ''))
  );
}

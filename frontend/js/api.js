/**
 * Tiny API client for TalentGPT.
 *
 * The JWT lives in localStorage and is attached by this module only — it is
 * never rendered into the DOM or exposed to third-party scripts.
 */

const TOKEN_KEY = 'talentgpt.v2.token';

export class ApiError extends Error {
  constructor(message, { status = 0, code = 'API_ERROR', details = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function getToken() {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token) {
  try {
    localStorage.setItem(TOKEN_KEY, token);
  } catch {
    // Storage can be unavailable in private windows; the in-memory token still
    // works for the current tab.
  }
}

export function clearToken() {
  try {
    localStorage.removeItem(TOKEN_KEY);
  } catch {
    // ignore
  }
}

function authHeaders() {
  const token = getToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function readBody(response) {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export async function api(path, { method = 'GET', body, headers = {}, signal } = {}) {
  const options = {
    method,
    headers: { ...authHeaders(), ...headers },
    signal
  };

  if (body !== undefined) {
    if (body instanceof FormData) {
      options.body = body;
    } else {
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
  }

  let response;
  try {
    response = await fetch(`/api${path}`, options);
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new ApiError('Could not reach the server. Check your connection and try again.', {
      code: 'NETWORK_ERROR'
    });
  }

  const data = await readBody(response);
  if (!response.ok) {
    throw new ApiError(data?.error || `Request failed with status ${response.status}.`, {
      status: response.status,
      code: data?.code,
      details: data?.details
    });
  }
  return data;
}

/**
 * POST /api/chat and dispatch Server-Sent Events as they arrive.
 * fetch + ReadableStream is used instead of EventSource because EventSource
 * cannot send the Authorization header.
 */
export async function streamChat(message, { onEvent = () => {}, signal, requestId } = {}) {
  let response;
  try {
    response = await fetch('/api/chat', {
      method: 'POST',
      headers: {
        ...authHeaders(),
        'Content-Type': 'application/json',
        Accept: 'text/event-stream'
      },
      body: JSON.stringify({ message, ...(requestId ? { request_id: requestId } : {}) }),
      signal
    });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new ApiError('Could not reach the server. Check your connection and try again.', {
      code: 'NETWORK_ERROR'
    });
  }

  if (!response.ok) {
    const data = await readBody(response);
    throw new ApiError(data?.error || `Chat failed with status ${response.status}.`, {
      status: response.status,
      code: data?.code,
      details: data?.details
    });
  }
  if (!response.body) {
    throw new ApiError('This browser cannot stream responses.', { code: 'NO_STREAM' });
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const dispatch = (frame) => {
    if (!frame.trim()) return;
    let event = 'message';
    const dataLines = [];

    for (const line of frame.split('\n')) {
      if (line.startsWith(':')) continue;
      const colon = line.indexOf(':');
      const field = colon === -1 ? line : line.slice(0, colon);
      const rawValue = colon === -1 ? '' : line.slice(colon + 1);
      const value = rawValue.startsWith(' ') ? rawValue.slice(1) : rawValue;
      if (field === 'event') event = value.trim();
      else if (field === 'data') dataLines.push(value);
    }

    if (dataLines.length === 0) return;
    const raw = dataLines.join('\n');
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      data = { raw };
    }
    onEvent(event, data);
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let separator = buffer.indexOf('\n\n');
    while (separator !== -1) {
      const frame = buffer.slice(0, separator);
      buffer = buffer.slice(separator + 2);
      dispatch(frame);
      separator = buffer.indexOf('\n\n');
    }
  }

  buffer += decoder.decode();
  if (buffer.trim()) dispatch(buffer);
}

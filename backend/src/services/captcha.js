/**
 * Optional human-verification on registration.
 *
 * Only active when TURNSTILE_SECRET_KEY or HCAPTCHA_SECRET_KEY is set. Both
 * providers expose the same siteverify contract, so one function covers both.
 * The token is never logged.
 */
export function captchaPublicConfig(config) {
  if (config.turnstileSiteKey) {
    return {
      enabled: true,
      provider: 'turnstile',
      site_key: config.turnstileSiteKey,
      script_url: 'https://challenges.cloudflare.com/turnstile/v0/api.js'
    };
  }
  if (config.hcaptchaSiteKey) {
    return {
      enabled: true,
      provider: 'hcaptcha',
      site_key: config.hcaptchaSiteKey,
      script_url: 'https://js.hcaptcha.com/1/api.js'
    };
  }
  return { enabled: false, provider: null, site_key: null, script_url: null };
}

export async function verifyCaptcha(config, token, remoteIp, fetchImpl = globalThis.fetch) {
  const turnstile = Boolean(config.turnstileSecretKey);
  const hcaptcha = Boolean(config.hcaptchaSecretKey);
  if (!turnstile && !hcaptcha) return { ok: true, skipped: true };
  if (!token) return { ok: false, error: 'Complete the human verification challenge.' };

  const provider = turnstile ? 'turnstile' : 'hcaptcha';
  const secret = turnstile ? config.turnstileSecretKey : config.hcaptchaSecretKey;
  const url = turnstile
    ? 'https://challenges.cloudflare.com/turnstile/v0/siteverify'
    : 'https://api.hcaptcha.com/siteverify';

  const body = new URLSearchParams({ secret, response: token });
  if (remoteIp) body.set('remoteip', remoteIp);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
      signal: controller.signal
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.success !== true) {
      return { ok: false, provider, error: 'Human verification failed. Please try again.' };
    }
    return { ok: true, provider };
  } catch {
    return { ok: false, provider, error: 'Human verification is temporarily unavailable. Please try again.' };
  } finally {
    clearTimeout(timer);
  }
}

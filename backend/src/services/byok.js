/**
 * Bring-your-own-key storage.
 *
 * Keys are encrypted with AES-256-GCM before they touch SQLite. The key is
 * derived from ENCRYPTION_KEY with scrypt; the user id and provider are bound
 * as additional authenticated data, so a ciphertext cannot be moved to another
 * account or provider. Plaintext keys are never logged or returned by any API.
 */
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { createHash } from 'node:crypto';

const SALT = 'talentgpt-byok-v1';
const ALGORITHM = 'aes-256-gcm';

export function deriveEncryptionKey(secret) {
  return scryptSync(String(secret), SALT, 32);
}

export function encryptSecret(secret, encryptionKey) {
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGORITHM, deriveEncryptionKey(encryptionKey), iv);
  const aad = Buffer.from(String(secret.aad || ''), 'utf8');
  if (aad.length) cipher.setAAD(aad);
  const encrypted = Buffer.concat([cipher.update(String(secret.value), 'utf8'), cipher.final()]);
  return {
    encrypted: encrypted.toString('base64'),
    iv: iv.toString('base64'),
    authTag: cipher.getAuthTag().toString('base64')
  };
}

export function decryptSecret({ encrypted, iv, authTag, aad }, encryptionKey) {
  const decipher = createDecipheriv(
    ALGORITHM,
    deriveEncryptionKey(encryptionKey),
    Buffer.from(iv, 'base64')
  );
  const binding = Buffer.from(String(aad || ''), 'utf8');
  if (binding.length) decipher.setAAD(binding);
  decipher.setAuthTag(Buffer.from(authTag, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(encrypted, 'base64')),
    decipher.final()
  ]).toString('utf8');
}

function aadFor(userId, provider) {
  return `${userId}:${provider}`;
}

export function createByokService({ db, config }) {
  const enabled = Boolean(config.byokEnabled && config.encryptionKey);

  function assertEnabled() {
    if (!enabled) {
      const error = new Error(
        'Personal API keys are disabled because ENCRYPTION_KEY is not configured on this server.'
      );
      error.status = 503;
      error.code = 'BYOK_DISABLED';
      throw error;
    }
  }

  function saveKey(userId, provider, apiKey) {
    assertEnabled();
    const { encrypted, iv, authTag } = encryptSecret(
      { value: apiKey, aad: aadFor(userId, provider) },
      config.encryptionKey
    );
    db.prepare(
      `INSERT INTO user_provider_keys (user_id, provider, encrypted_key, iv, auth_tag, updated_at)
       VALUES (?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(user_id, provider) DO UPDATE SET
         encrypted_key = excluded.encrypted_key,
         iv = excluded.iv,
         auth_tag = excluded.auth_tag,
         updated_at = datetime('now')`
    ).run(userId, provider, encrypted, iv, authTag);
  }

  function getKey(userId, provider) {
    if (!enabled) return null;
    const row = db
      .prepare('SELECT encrypted_key, iv, auth_tag FROM user_provider_keys WHERE user_id = ? AND provider = ?')
      .get(userId, provider);
    if (!row) return null;
    try {
      return decryptSecret(
        {
          encrypted: row.encrypted_key,
          iv: row.iv,
          authTag: row.auth_tag,
          aad: aadFor(userId, provider)
        },
        config.encryptionKey
      );
    } catch {
      return null;
    }
  }

  function deleteKey(userId, provider) {
    assertEnabled();
    const result = db
      .prepare('DELETE FROM user_provider_keys WHERE user_id = ? AND provider = ?')
      .run(userId, provider);
    return result.changes > 0;
  }

  function listKeys(userId) {
    if (!enabled) return [];
    return db
      .prepare('SELECT provider, created_at, updated_at FROM user_provider_keys WHERE user_id = ? ORDER BY provider')
      .all(userId)
      .map((row) => ({
        provider: row.provider,
        configured: true,
        created_at: row.created_at,
        updated_at: row.updated_at
      }));
  }

  function keysForProviders(userId, providers) {
    const out = {};
    if (!enabled) return out;
    for (const provider of providers) {
      const key = getKey(userId, provider);
      if (key) out[provider] = key;
    }
    return out;
  }

  function fingerprint(apiKey) {
    return createHash('sha256').update(String(apiKey)).digest('hex').slice(0, 8);
  }

  return {
    enabled,
    saveKey,
    getKey,
    deleteKey,
    listKeys,
    keysForProviders,
    fingerprint
  };
}

// Encrypts the Coros tokens before they are stored, with a key derived from TOKEN_KEY.
// AES-256-GCM: a stored value that was altered, or sealed with a different key, fails to open.

import crypto from 'node:crypto';

const VERSION = 'v1';

export function createVault(secret) {
  if (!secret) return null;
  const key = Buffer.from(crypto.hkdfSync('sha256', secret, 'training-dashboard', 'coros-tokens', 32));

  return {
    seal(value) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
      return [VERSION, iv, cipher.getAuthTag(), body]
        .map(part => (typeof part === 'string' ? part : part.toString('base64url'))).join('.');
    },

    // Returns null for an empty value. Throws if the value cannot be opened with this key.
    open(sealed) {
      if (!sealed) return null;
      const [version, iv, tag, body] = String(sealed).split('.');
      if (version !== VERSION || !iv || !tag || body === undefined) {
        throw new Error('The stored value is not in a format this app can open.');
      }
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
      decipher.setAuthTag(Buffer.from(tag, 'base64url'));
      try {
        const plain = Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]);
        return JSON.parse(plain.toString('utf8'));
      } catch {
        throw new Error('The stored value could not be opened. TOKEN_KEY may have changed since it was saved.');
      }
    },
  };
}

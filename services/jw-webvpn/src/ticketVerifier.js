'use strict';

const crypto = require('crypto');

function base64UrlEncode(bufOrStr) {
  const buf = Buffer.isBuffer(bufOrStr) ? bufOrStr : Buffer.from(String(bufOrStr), 'utf8');
  return buf
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(str) {
  let base64 = String(str).replace(/-/g, '+').replace(/_/g, '/');
  while (base64.length % 4) base64 += '=';
  return Buffer.from(base64, 'base64').toString('utf8');
}

function verifyWebSessionTicket(ticket, webVpnSecret, nowMs = Date.now()) {
  if (!ticket || typeof ticket !== 'string' || !webVpnSecret) return null;
  const parts = ticket.trim().split('.');
  if (parts.length !== 2) return null;
  const [encodedPayload, sig] = parts;
  if (!encodedPayload || !sig) return null;

  const expectedSig = base64UrlEncode(
    crypto.createHmac('sha256', webVpnSecret).update(encodedPayload).digest()
  );
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }

  try {
    const payload = JSON.parse(base64UrlDecode(encodedPayload));
    if (!payload || !payload.uid || !payload.exp || Number(payload.exp) <= nowMs) {
      return null;
    }
    return payload;
  } catch (_) {
    return null;
  }
}

function signTestWebTicket(fields, webVpnSecret, ttlMs = 7200_000, nowMs = Date.now()) {
  const payload = {
    uid: String(fields.uid),
    account: fields.account || '',
    nickname: fields.nickname || '',
    monthKey: fields.monthKey || '2026-11',
    iat: nowMs,
    exp: nowMs + ttlMs,
    nonce: crypto.randomBytes(6).toString('hex'),
  };
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const sig = base64UrlEncode(
    crypto.createHmac('sha256', webVpnSecret).update(encodedPayload).digest()
  );
  return `${encodedPayload}.${sig}`;
}

module.exports = {
  base64UrlEncode,
  base64UrlDecode,
  verifyWebSessionTicket,
  signTestWebTicket,
};

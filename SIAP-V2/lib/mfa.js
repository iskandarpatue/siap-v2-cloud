'use strict';

const crypto = require('node:crypto');
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32(bytes) {
  let n = 0,
    bits = 0,
    out = '';
  for (const b of bytes) {
    n = n << 8 | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += alphabet[n >>> bits & 31];
    }
  }
  if (bits) out += alphabet[n << 5 - bits & 31];
  return out;
}
function totp(secret, step, digits = 6) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', secret).update(counter).digest();
  const o = h[h.length - 1] & 15;
  return ((h.readUInt32BE(o) & 0x7fffffff) % 10 ** digits).toString().padStart(digits, '0');
}
function matchStep(secret, code, now = Date.now(), last = -1) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return null;
  const step = Math.floor(now / 30000);
  for (const s of [step, step - 1, step + 1]) {
    if (s < 0 || s <= last) continue;
    if (crypto.timingSafeEqual(Buffer.from(totp(secret, s)), Buffer.from(code))) return s;
  }
  return null;
}
function aad(id) {
  return Buffer.from('SIAP-CLOUD-V2-MFA:' + id);
}
function encrypt(key, id, secret) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(aad(id));
  return {
    iv: iv.toString('base64'),
    ciphertext: Buffer.concat([c.update(secret), c.final()]).toString('base64'),
    tag: c.getAuthTag().toString('base64')
  };
}
function decrypt(key, id, row) {
  const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(row.iv, 'base64'));
  d.setAAD(aad(id));
  d.setAuthTag(Buffer.from(row.tag, 'base64'));
  const secret = Buffer.concat([d.update(Buffer.from(row.ciphertext, 'base64')), d.final()]);
  if (secret.length !== 20) throw Error('Pendaftaran MFA tidak valid.');
  return secret;
}
async function enrollment(db, id) {
  return await db.prepare('SELECT * FROM mfa_accounts WHERE user_id=?').get(id);
}
async function enroll(db, key, id, secret, step) {
  if (secret.length !== 20 || !Number.isSafeInteger(step) || step < 0) throw Error('Pendaftaran MFA tidak valid.');
  const e = encrypt(key, id, secret);
  await db.prepare(`INSERT INTO mfa_accounts(user_id,iv,ciphertext,tag,last_step,enrolled_at) VALUES(?,?,?,?,?,?)
 ON CONFLICT(user_id) DO UPDATE SET iv=excluded.iv,ciphertext=excluded.ciphertext,tag=excluded.tag,last_step=excluded.last_step,enrolled_at=excluded.enrolled_at`).run(id, e.iv, e.ciphertext, e.tag, step, new Date().toISOString());
}
async function verify(db, key, id, code, now = Date.now()) {
  const row = await enrollment(db, id);
  if (!row) return false;
  let secret;
  try {
    secret = decrypt(key, id, row);
    const step = matchStep(secret, code, now, row.last_step);
    if (step === null) return false;
    return (await db.prepare('UPDATE mfa_accounts SET last_step=? WHERE user_id=? AND last_step<? AND ciphertext=?').run(step, id, step, row.ciphertext)).changes === 1;
  } finally {
    if (secret) secret.fill(0);
  }
}
module.exports = {
  base32,
  totp,
  matchStep,
  enroll,
  enrollment,
  verify,
  encrypt,
  decrypt
};

'use strict';
/* FR-011 — the passphrase-protected backup.
   The file is the same JSON backup the app already writes, encrypted with AES-GCM under a key derived
   from the passphrase with PBKDF2-SHA256. Everything here uses the platform's own crypto
   (WebCrypto), which exists both in the browser and in node, so the browser and the tests run the
   same code.
   The envelope is JSON so a person can see what it is, and it carries the KDF parameters it was
   written with, so a file written today can still be opened if the defaults change later. */

const FORMAT = 'minibra-pos-enc';
const FORMAT_VERSION = 1;
const KDF = { name: 'PBKDF2', hash: 'SHA-256', iterations: 310000 };
const SALT_BYTES = 16;
const IV_BYTES = 12;

const enc = new TextEncoder();
const dec = new TextDecoder();

function subtle() {
  const c = globalThis.crypto;
  if (!c || !c.subtle) throw new Error('المتصفح ده مش بيدعم التشفير');
  return c.subtle;
}

function toB64(bytes) {
  let s = '';
  const b = new Uint8Array(bytes);
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s);
}

function fromB64(text) {
  const bin = atob(String(text || ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function deriveKey(passphrase, salt, iterations) {
  const base = await subtle().importKey('raw', enc.encode(String(passphrase)), 'PBKDF2', false, ['deriveKey']);
  return subtle().deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: KDF.hash },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/* text -> envelope. The passphrase is never stored anywhere in the result. */
async function encryptText(text, passphrase) {
  const pass = String(passphrase || '');
  if (pass.length < 8) return { ok: false, code: 'weak_passphrase', error: 'كلمة سر النسخة لازم ٨ حروف على الأقل' };
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const key = await deriveKey(pass, salt, KDF.iterations);
  const cipher = await subtle().encrypt({ name: 'AES-GCM', iv, tagLength: 128 }, key, enc.encode(String(text)));
  return {
    ok: true,
    envelope: {
      format: FORMAT,
      format_version: FORMAT_VERSION,
      kdf: { name: KDF.name, hash: KDF.hash, iterations: KDF.iterations, salt: toB64(salt) },
      cipher: { name: 'AES-GCM', iv: toB64(iv) },
      payload: toB64(cipher),
      created_at: new Date().toISOString(),
    },
  };
}

/* envelope -> text. A wrong passphrase and a tampered file both fail here, and both are reported the
   same way, because AES-GCM cannot tell them apart and guessing which one it was would be a lie. */
async function decryptText(envelope, passphrase) {
  const v = validateEnvelope(envelope);
  if (!v.ok) return v;
  const iterations = Number(envelope.kdf.iterations);
  let key;
  try {
    key = await deriveKey(String(passphrase || ''), fromB64(envelope.kdf.salt), iterations);
  } catch (e) {
    return { ok: false, code: 'crypto_failed', error: 'مش قادر أفك التشفير في المتصفح ده' };
  }
  try {
    const plain = await subtle().decrypt({ name: 'AES-GCM', iv: fromB64(envelope.cipher.iv), tagLength: 128 }, key, fromB64(envelope.payload));
    return { ok: true, text: dec.decode(plain) };
  } catch (e) {
    return { ok: false, code: 'bad_passphrase', error: 'كلمة سر النسخة غلط، أو الملف اتعدل' };
  }
}

function validateEnvelope(doc) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return { ok: false, code: 'not_encrypted_backup', error: 'الملف ده مش نسخة مشفرة من البرنامج' };
  }
  if (doc.format !== FORMAT) return { ok: false, code: 'not_encrypted_backup', error: 'الملف ده مش نسخة مشفرة من البرنامج' };
  const fv = Number(doc.format_version);
  if (!Number.isInteger(fv) || fv < 1) return { ok: false, code: 'bad_version', error: 'الملف مش مكتوب فيه إصدار صحيح' };
  if (fv > FORMAT_VERSION) return { ok: false, code: 'newer', error: 'الملف ده من إصدار أحدث من البرنامج اللي عندك. حدّث البرنامج الأول وبعدين استورده.' };
  if (!doc.kdf || typeof doc.kdf !== 'object' || !doc.kdf.salt || !doc.kdf.iterations) {
    return { ok: false, code: 'bad_kdf', error: 'الملف ناقصه بيانات التشفير' };
  }
  if (doc.kdf.name !== KDF.name || doc.kdf.hash !== KDF.hash) {
    return { ok: false, code: 'bad_kdf', error: 'الملف متشفر بطريقة البرنامج مش بيعرفها' };
  }
  const it = Number(doc.kdf.iterations);
  if (!Number.isInteger(it) || it < 10000 || it > 5000000) return { ok: false, code: 'bad_kdf', error: 'الملف مكتوب فيه عدد تكرارات غير معقول' };
  if (!doc.cipher || doc.cipher.name !== 'AES-GCM' || !doc.cipher.iv) return { ok: false, code: 'bad_cipher', error: 'الملف متشفر بطريقة البرنامج مش بيعرفها' };
  if (!doc.payload || typeof doc.payload !== 'string') return { ok: false, code: 'bad_payload', error: 'الملف مفيهوش بيانات' };
  return { ok: true };
}

module.exports = {
  FORMAT, FORMAT_VERSION, KDF, SALT_BYTES, IV_BYTES,
  encryptText, decryptText, validateEnvelope, toB64, fromB64,
};

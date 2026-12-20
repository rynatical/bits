import crypto from 'node:crypto';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import { x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';

const DOMAIN_SESSION = new TextEncoder().encode('bits-pqc-hybrid-mlkem768-x25519-v1');
const DOMAIN_AT_REST = new TextEncoder().encode('bits-pqc-at-rest-envelope-v1');

export interface HybridKeyPair {
  keyId: string;
  mlkemPublicKey: Uint8Array;
  mlkemSecretKey: Uint8Array;
  x25519PublicKey: Uint8Array;
  x25519SecretKey: Uint8Array;
}

export interface HybridPublicKey {
  keyId: string;
  mlkemPublicKey: Uint8Array;
  x25519PublicKey: Uint8Array;
}

export interface SerializedHybridPublicKey {
  algorithm: 'ML-KEM-768+X25519';
  keyId: string;
  mlkemPublicKey: string;
  x25519PublicKey: string;
}

export interface SerializedHybridKeyPair extends SerializedHybridPublicKey {
  mlkemSecretKey: string;
  x25519SecretKey: string;
}

export interface HybridEncapsulationResult {
  mlkemCiphertext: Uint8Array;
  x25519EphemeralPublicKey: Uint8Array;
  salt: Uint8Array;
  sharedSecret: Uint8Array;
}

export interface SealedAeadPayload {
  iv: string;
  ciphertext: string;
  tag: string;
}

export interface AtRestPqEnvelope {
  algorithm: 'ML-KEM-768+X25519+AES-256-GCM';
  keyId: string;
  mlkemCiphertext: string;
  x25519EphemeralPublicKey: string;
  salt: string;
  iv: string;
  tag: string;
  ciphertext: string;
}

function toB64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url');
}

function fromB64Url(str: string): Uint8Array {
  return new Uint8Array(Buffer.from(str, 'base64url'));
}

function assertNonZeroSharedSecret(secret: Uint8Array) {
  let acc = 0;
  for (let i = 0; i < secret.length; i++) acc |= secret[i];
  if (acc === 0) {
    throw new Error('Rejected low-order X25519 public key (all-zero shared secret)');
  }
}

/**
 * Transcript-bound hybrid KDF combiner (binds public keys + ciphertexts into HKDF info,
 * matching IETF CFRG / NIST hybrid KEM combiner recommendations).
 */
function deriveHybridKey(params: {
  mlkemShared: Uint8Array;
  x25519Shared: Uint8Array;
  mlkemPublicKey: Uint8Array;
  x25519PublicKey: Uint8Array;
  mlkemCiphertext: Uint8Array;
  x25519EphemeralPublicKey: Uint8Array;
  salt: Uint8Array;
  domain: Uint8Array;
}): Uint8Array {
  assertNonZeroSharedSecret(params.x25519Shared);

  const ikm = new Uint8Array(params.mlkemShared.length + params.x25519Shared.length);
  ikm.set(params.mlkemShared, 0);
  ikm.set(params.x25519Shared, params.mlkemShared.length);

  // Hash transcript into 32-byte context binding all public keys and ciphertexts
  const transcriptHash = crypto
    .createHash('sha256')
    .update(params.domain)
    .update(params.mlkemPublicKey)
    .update(params.x25519PublicKey)
    .update(params.mlkemCiphertext)
    .update(params.x25519EphemeralPublicKey)
    .digest();

  const info = new Uint8Array(params.domain.length + transcriptHash.length);
  info.set(params.domain, 0);
  info.set(transcriptHash, params.domain.length);

  const derived = hkdf(sha256, ikm, params.salt, info, 32);
  ikm.fill(0);
  return derived;
}

export function generateHybridKeyPair(): HybridKeyPair {
  const mlkem = ml_kem768.keygen();
  const x25519SecretKey = x25519.utils.randomSecretKey();
  const x25519PublicKey = x25519.getPublicKey(x25519SecretKey);

  const fp = crypto
    .createHash('sha256')
    .update(mlkem.publicKey)
    .update(x25519PublicKey)
    .digest('hex')
    .slice(0, 16);

  return {
    keyId: fp,
    mlkemPublicKey: mlkem.publicKey,
    mlkemSecretKey: mlkem.secretKey,
    x25519PublicKey,
    x25519SecretKey,
  };
}

export function serializeHybridPublicKey(kp: HybridPublicKey): SerializedHybridPublicKey {
  return {
    algorithm: 'ML-KEM-768+X25519',
    keyId: kp.keyId,
    mlkemPublicKey: toB64Url(kp.mlkemPublicKey),
    x25519PublicKey: toB64Url(kp.x25519PublicKey),
  };
}

export function deserializeHybridPublicKey(raw: SerializedHybridPublicKey): HybridPublicKey {
  const mlkemPublicKey = fromB64Url(raw.mlkemPublicKey);
  const x25519PublicKey = fromB64Url(raw.x25519PublicKey);
  if (mlkemPublicKey.byteLength !== 1184) throw new Error('Invalid ML-KEM-768 public key length');
  if (x25519PublicKey.byteLength !== 32) throw new Error('Invalid X25519 public key length');
  return { keyId: raw.keyId, mlkemPublicKey, x25519PublicKey };
}

export function serializeHybridKeyPair(kp: HybridKeyPair): SerializedHybridKeyPair {
  return {
    ...serializeHybridPublicKey(kp),
    mlkemSecretKey: toB64Url(kp.mlkemSecretKey),
    x25519SecretKey: toB64Url(kp.x25519SecretKey),
  };
}

export function deserializeHybridKeyPair(raw: SerializedHybridKeyPair): HybridKeyPair {
  const pub = deserializeHybridPublicKey(raw);
  const mlkemSecretKey = fromB64Url(raw.mlkemSecretKey);
  const x25519SecretKey = fromB64Url(raw.x25519SecretKey);
  if (mlkemSecretKey.byteLength !== 2400 || x25519SecretKey.byteLength !== 32) {
    throw new Error('Invalid hybrid secret key lengths');
  }
  return { ...pub, mlkemSecretKey, x25519SecretKey };
}

export function hybridEncapsulate(
  recipientPub: HybridPublicKey,
  domain: Uint8Array = DOMAIN_SESSION
): HybridEncapsulationResult {
  const { cipherText: mlkemCiphertext, sharedSecret: mlkemShared } = ml_kem768.encapsulate(
    recipientPub.mlkemPublicKey
  );
  const ephSecret = x25519.utils.randomSecretKey();
  const x25519EphemeralPublicKey = x25519.getPublicKey(ephSecret);
  const x25519Shared = x25519.getSharedSecret(ephSecret, recipientPub.x25519PublicKey);
  ephSecret.fill(0);

  const salt = new Uint8Array(crypto.randomBytes(32));
  const sharedSecret = deriveHybridKey({
    mlkemShared,
    x25519Shared,
    mlkemPublicKey: recipientPub.mlkemPublicKey,
    x25519PublicKey: recipientPub.x25519PublicKey,
    mlkemCiphertext,
    x25519EphemeralPublicKey,
    salt,
    domain,
  });

  return { mlkemCiphertext, x25519EphemeralPublicKey, salt, sharedSecret };
}

export function hybridDecapsulate(
  recipientKeyPair: HybridKeyPair,
  mlkemCiphertext: Uint8Array,
  x25519EphemeralPublicKey: Uint8Array,
  salt: Uint8Array,
  domain: Uint8Array = DOMAIN_SESSION
): Uint8Array {
  if (mlkemCiphertext.byteLength !== 1088) throw new Error('Invalid ML-KEM-768 ciphertext length');
  if (x25519EphemeralPublicKey.byteLength !== 32) throw new Error('Invalid X25519 ephemeral key length');
  if (salt.byteLength !== 32) throw new Error('Invalid HKDF salt length');

  const mlkemShared = ml_kem768.decapsulate(mlkemCiphertext, recipientKeyPair.mlkemSecretKey);
  const x25519Shared = x25519.getSharedSecret(
    recipientKeyPair.x25519SecretKey,
    x25519EphemeralPublicKey
  );

  return deriveHybridKey({
    mlkemShared,
    x25519Shared,
    mlkemPublicKey: recipientKeyPair.mlkemPublicKey,
    x25519PublicKey: recipientKeyPair.x25519PublicKey,
    mlkemCiphertext,
    x25519EphemeralPublicKey,
    salt,
    domain,
  });
}

export function encryptPayloadAead(
  key32: Uint8Array,
  plaintext: Uint8Array,
  aad = 'bits-v1'
): SealedAeadPayload {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(key32), iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const encrypted = Buffer.concat([cipher.update(Buffer.from(plaintext)), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString('base64url'),
    ciphertext: encrypted.toString('base64url'),
    tag: tag.toString('base64url'),
  };
}

export function decryptPayloadAead(
  key32: Uint8Array,
  sealed: SealedAeadPayload,
  aad = 'bits-v1'
): Uint8Array {
  const iv = Buffer.from(sealed.iv, 'base64url');
  const tag = Buffer.from(sealed.tag, 'base64url');
  const ct = Buffer.from(sealed.ciphertext, 'base64url');
  if (iv.length !== 12 || tag.length !== 16) throw new Error('Invalid AES-256-GCM parameters');
  const decipher = crypto.createDecipheriv('aes-256-gcm', Buffer.from(key32), iv);
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(tag);
  return new Uint8Array(Buffer.concat([decipher.update(ct), decipher.final()]));
}

export function encryptAtRest(
  masterPub: HybridPublicKey,
  data: Uint8Array,
  contextAad: string
): AtRestPqEnvelope {
  const enc = hybridEncapsulate(masterPub, DOMAIN_AT_REST);
  const sealed = encryptPayloadAead(enc.sharedSecret, data, contextAad);
  enc.sharedSecret.fill(0);
  return {
    algorithm: 'ML-KEM-768+X25519+AES-256-GCM',
    keyId: masterPub.keyId,
    mlkemCiphertext: toB64Url(enc.mlkemCiphertext),
    x25519EphemeralPublicKey: toB64Url(enc.x25519EphemeralPublicKey),
    salt: toB64Url(enc.salt),
    iv: sealed.iv,
    tag: sealed.tag,
    ciphertext: sealed.ciphertext,
  };
}

export function decryptAtRest(
  masterKeyPair: HybridKeyPair,
  envelope: AtRestPqEnvelope,
  contextAad: string
): Uint8Array {
  if (envelope.algorithm !== 'ML-KEM-768+X25519+AES-256-GCM') {
    throw new Error('Unsupported PQ envelope algorithm');
  }
  const key = hybridDecapsulate(
    masterKeyPair,
    fromB64Url(envelope.mlkemCiphertext),
    fromB64Url(envelope.x25519EphemeralPublicKey),
    fromB64Url(envelope.salt),
    DOMAIN_AT_REST
  );
  try {
    return decryptPayloadAead(
      key,
      { iv: envelope.iv, tag: envelope.tag, ciphertext: envelope.ciphertext },
      contextAad
    );
  } finally {
    key.fill(0);
  }
}

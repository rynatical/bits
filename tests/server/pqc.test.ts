import { describe, expect, it } from 'vitest';
import {
  generateHybridKeyPair,
  hybridEncapsulate,
  hybridDecapsulate,
  encryptPayloadAead,
  decryptPayloadAead,
  encryptAtRest,
  decryptAtRest,
  serializeHybridPublicKey,
  deserializeHybridPublicKey,
} from '../../server/crypto/pqc.ts';

describe('Hybrid Post-Quantum Cryptography (ML-KEM-768 + X25519 + AES-256-GCM)', () => {
  it('generates FIPS-203 ML-KEM-768 + X25519 keypairs with exact standard byte lengths', () => {
    const kp = generateHybridKeyPair();
    expect(kp.mlkemPublicKey.byteLength).toBe(1184);
    expect(kp.mlkemSecretKey.byteLength).toBe(2400);
    expect(kp.x25519PublicKey.byteLength).toBe(32);
    expect(kp.x25519SecretKey.byteLength).toBe(32);
    expect(kp.keyId).toMatch(/^[a-f0-9]{16}$/);
  });

  it('round-trips hybrid encapsulation and decapsulation to identical 32-byte shared secrets', () => {
    const serverKp = generateHybridKeyPair();
    const wirePub = serializeHybridPublicKey(serverKp);
    const parsedPub = deserializeHybridPublicKey(wirePub);

    const enc = hybridEncapsulate(parsedPub);
    expect(enc.mlkemCiphertext.byteLength).toBe(1088);
    expect(enc.x25519EphemeralPublicKey.byteLength).toBe(32);
    expect(enc.sharedSecret.byteLength).toBe(32);

    const serverSecret = hybridDecapsulate(
      serverKp,
      enc.mlkemCiphertext,
      enc.x25519EphemeralPublicKey,
      enc.salt
    );
    expect(Buffer.from(serverSecret).equals(Buffer.from(enc.sharedSecret))).toBe(true);
  });

  it('derives a completely different secret if ML-KEM ciphertext is tampered (PQ defense holds)', () => {
    const serverKp = generateHybridKeyPair();
    const enc = hybridEncapsulate(serverKp);
    const tampered = new Uint8Array(enc.mlkemCiphertext);
    tampered[0] ^= 0xff;

    // ML-KEM uses implicit rejection: decapsulation yields pseudorandom secret, NOT matching sharedSecret
    const serverSecret = hybridDecapsulate(
      serverKp,
      tampered,
      enc.x25519EphemeralPublicKey,
      enc.salt
    );
    expect(Buffer.from(serverSecret).equals(Buffer.from(enc.sharedSecret))).toBe(false);
  });

  it('derives a completely different secret if X25519 ephemeral key is tampered (classical defense holds)', () => {
    const serverKp = generateHybridKeyPair();
    const enc = hybridEncapsulate(serverKp);
    const tamperedX = new Uint8Array(enc.x25519EphemeralPublicKey);
    tamperedX[10] ^= 0x01;

    const serverSecret = hybridDecapsulate(serverKp, enc.mlkemCiphertext, tamperedX, enc.salt);
    expect(Buffer.from(serverSecret).equals(Buffer.from(enc.sharedSecret))).toBe(false);
  });

  it('encrypts and decrypts payloads with AES-256-GCM + AAD and rejects tampering', () => {
    const serverKp = generateHybridKeyPair();
    const enc = hybridEncapsulate(serverKp);
    const plaintext = new TextEncoder().encode(JSON.stringify({ msg: 'hello quantum world' }));

    const sealed = encryptPayloadAead(enc.sharedSecret, plaintext, 'bits-session-aad');
    const opened = decryptPayloadAead(enc.sharedSecret, sealed, 'bits-session-aad');
    expect(new TextDecoder().decode(opened)).toBe('{"msg":"hello quantum world"}');

    // Wrong AAD must fail
    expect(() => decryptPayloadAead(enc.sharedSecret, sealed, 'wrong-aad')).toThrow();

    // Tampered ciphertext must fail
    const badSealed = { ...sealed, ciphertext: sealed.ciphertext.slice(0, -2) + 'AA' };
    expect(() => decryptPayloadAead(enc.sharedSecret, badSealed, 'bits-session-aad')).toThrow();
  });

  it('wraps and unwraps binary media/vault payloads at rest with hybrid PQ envelope', () => {
    const masterKp = generateHybridKeyPair();
    const data = Buffer.from('authentic-720p-bytes-sample-0123456789');
    const envelope = encryptAtRest(masterKp, data, 'media:abc123');
    expect(envelope.algorithm).toBe('ML-KEM-768+X25519+AES-256-GCM');

    const restored = decryptAtRest(masterKp, envelope, 'media:abc123');
    expect(Buffer.from(restored).equals(data)).toBe(true);
    expect(() => decryptAtRest(masterKp, envelope, 'media:wrong')).toThrow();
  });
});

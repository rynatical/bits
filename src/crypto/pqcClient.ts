import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import { x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';

const DOMAIN_SESSION = new TextEncoder().encode('bits-pqc-hybrid-mlkem768-x25519-v1');

export interface ClientPqcSession {
  pqcSessionId: string;
  keyId: string;
  algorithm: string;
  sharedKey: Uint8Array;
  expiresAt: number;
  verified: boolean;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(b64u: string): Uint8Array {
  const b64 = b64u.replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
  const bin = atob(b64 + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((acc, c) => acc + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return copy.buffer;
}

/**
 * Executes a real Hybrid Post-Quantum (FIPS-203 ML-KEM-768 + X25519 -> transcript-bound HKDF-SHA256 -> AES-256-GCM)
 * handshake with the Bits host server directly from the mobile browser (fixes C-P2-3!).
 */
export async function establishPqcSession(fetchFn: typeof fetch = fetch): Promise<ClientPqcSession> {
  const pubRes = await fetchFn('/api/pqc/public-key', {
    cache: 'no-store',
    credentials: 'same-origin',
  });
  if (!pubRes.ok) throw new Error('Failed to fetch server PQ public key');
  const pub = (await pubRes.json()) as {
    keyId: string;
    mlkemPublicKey: string;
    x25519PublicKey: string;
  };

  const mlkemPub = base64UrlToBytes(pub.mlkemPublicKey);
  const x25519Pub = base64UrlToBytes(pub.x25519PublicKey);

  // Encapsulate against BOTH ML-KEM-768 and X25519
  const { cipherText: mlkemCiphertext, sharedSecret: mlkemShared } = ml_kem768.encapsulate(mlkemPub);
  const ephSecret = x25519.utils.randomSecretKey();
  const ephPublic = x25519.getPublicKey(ephSecret);
  const x25519Shared = x25519.getSharedSecret(ephSecret, x25519Pub);

  const salt = new Uint8Array(32);
  crypto.getRandomValues(salt);

  // Identical transcript-bound HKDF combiner matching server/crypto/pqc.ts!
  const combined = concatBytes(mlkemShared, x25519Shared);
  const transcriptHash = sha256(
    concatBytes(DOMAIN_SESSION, mlkemPub, x25519Pub, mlkemCiphertext, ephPublic)
  );
  const info = concatBytes(DOMAIN_SESSION, transcriptHash);
  const sharedKey = hkdf(sha256, combined, salt, info, 32);

  // Zero intermediate secret material immediately
  ephSecret.fill(0);
  mlkemShared.fill(0);
  x25519Shared.fill(0);
  combined.fill(0);

  const hsRes = await fetchFn('/api/pqc/handshake', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      'X-Bits-Client': '1',
    },
    body: JSON.stringify({
      mlkemCiphertext: bytesToBase64Url(mlkemCiphertext),
      x25519EphemeralPublicKey: bytesToBase64Url(ephPublic),
      salt: bytesToBase64Url(salt),
    }),
  });
  if (!hsRes.ok) throw new Error('PQ hybrid handshake rejected');
  const hs = (await hsRes.json()) as {
    pqcSessionId: string;
    algorithm: string;
    keyId: string;
    expiresAt: number;
    confirm?: { iv: string; ciphertext: string; tag: string };
  };

  // Cryptographically verify server's AES-256-GCM confirmation when WebCrypto subtle is available
  let verified = false;
  if (hs.confirm && typeof crypto !== 'undefined' && crypto.subtle) {
    const iv = base64UrlToBytes(hs.confirm.iv);
    const ct = base64UrlToBytes(hs.confirm.ciphertext);
    const tag = base64UrlToBytes(hs.confirm.tag);
    const ctWithTag = concatBytes(ct, tag);
    const aesKey = await crypto.subtle.importKey(
      'raw',
      toArrayBuffer(sharedKey),
      { name: 'AES-GCM' },
      false,
      ['decrypt']
    );
    const plainBuf = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBuffer(iv),
        additionalData: toArrayBuffer(new TextEncoder().encode(hs.pqcSessionId)),
      },
      aesKey,
      toArrayBuffer(ctWithTag)
    );
    const decoded = JSON.parse(new TextDecoder().decode(plainBuf)) as { status?: string; keyId?: string };
    if (decoded.status !== 'quantum-ready' || decoded.keyId !== hs.keyId) {
      throw new Error('PQ handshake confirmation mismatch');
    }
    verified = true;
  }

  return {
    pqcSessionId: hs.pqcSessionId,
    keyId: hs.keyId,
    algorithm: hs.algorithm,
    sharedKey,
    expiresAt: hs.expiresAt,
    verified,
  };
}

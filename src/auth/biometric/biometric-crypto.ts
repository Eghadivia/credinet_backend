import { createPublicKey, randomBytes, verify, type KeyObject } from 'crypto';

/** Key types the mobile app can create (@sbaiahmed1/react-native-biometrics). */
export const BIOMETRIC_KEY_TYPES = ['ec256', 'rsa2048'] as const;
export type BiometricKeyType = (typeof BIOMETRIC_KEY_TYPES)[number];

/**
 * Parses a base64 X.509 SubjectPublicKeyInfo DER key and checks it matches
 * the declared type. Returns null when the key is malformed or of another type.
 */
export function parseBiometricPublicKey(
  publicKeyBase64: string,
  keyType: BiometricKeyType,
): KeyObject | null {
  let key: KeyObject;
  try {
    key = createPublicKey({
      key: Buffer.from(publicKeyBase64, 'base64'),
      format: 'der',
      type: 'spki',
    });
  } catch {
    return null;
  }

  const details = key.asymmetricKeyDetails;
  if (keyType === 'ec256') {
    return key.asymmetricKeyType === 'ec' &&
      details?.namedCurve === 'prime256v1'
      ? key
      : null;
  }

  return key.asymmetricKeyType === 'rsa' && details?.modulusLength === 2048
    ? key
    : null;
}

/**
 * Verifies a device signature over the challenge.
 *
 * Matches the app library: SHA256withECDSA (DER-encoded signature) for EC keys,
 * SHA256withRSA (PKCS#1 v1.5) for RSA keys, over the UTF-8 bytes of the
 * challenge string, signature in base64.
 */
export function verifyBiometricSignature(
  publicKeyBase64: string,
  keyType: BiometricKeyType,
  challenge: string,
  signatureBase64: string,
): boolean {
  const key = parseBiometricPublicKey(publicKeyBase64, keyType);
  if (!key) {
    return false;
  }

  try {
    return verify(
      'sha256',
      Buffer.from(challenge, 'utf8'),
      { key, dsaEncoding: 'der' },
      Buffer.from(signatureBase64, 'base64'),
    );
  } catch {
    return false;
  }
}

/** A random 32-byte, URL-safe challenge for the device to sign. */
export function generateBiometricChallenge(): string {
  return randomBytes(32).toString('base64url');
}

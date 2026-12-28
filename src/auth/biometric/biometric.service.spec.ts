import { generateKeyPairSync, sign, type KeyObject } from 'crypto';
import { HttpException } from '@nestjs/common';

import {
  BIOMETRIC_MAX_FAILED_ATTEMPTS,
  BiometricErrorCode,
  BiometricService,
} from './biometric.service';
import { verifyBiometricSignature } from './biometric-crypto';

type Credential = {
  id: string;
  userId: string;
  deviceId: string;
  publicKey: string;
  keyType: string;
  failedAttempts: number;
  lockedUntil: Date | null;
  lastUsedAt: Date | null;
  [key: string]: unknown;
};
type Challenge = {
  id: string;
  credentialId: string;
  challenge: string;
  expiresAt: Date;
  usedAt: Date | null;
};

const user = {
  id: 'user-1',
  email: 'a@example.com',
  isVerified: true,
  status: 'ACTIVE',
  rememberMe: true,
};

/** Makes a device key pair in the same formats the Android library uses. */
function deviceKeys(type: 'ec' | 'rsa' = 'ec') {
  const { publicKey, privateKey } =
    type === 'ec'
      ? generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
      : generateKeyPairSync('rsa', { modulusLength: 2048 });
  return {
    publicKey: publicKey
      .export({ type: 'spki', format: 'der' })
      .toString('base64'),
    /** SHA256withECDSA / SHA256withRSA over the UTF-8 challenge, base64. */
    sign: (data: string, key: KeyObject = privateKey) =>
      sign('sha256', Buffer.from(data, 'utf8'), key).toString('base64'),
  };
}

/** A jest mock that resolves with what `fn` returns, like a Prisma call. */
const resolved = (fn: (...args: any[]) => unknown) =>
  jest.fn((...args: any[]) => Promise.resolve(fn(...args)));

/** A small in-memory stand-in for the Prisma calls the service makes. */
function setup() {
  const credentials: Credential[] = [];
  let challenges: Challenge[] = [];
  let seq = 0;

  const prisma: any = {
    biometricCredential: {
      findUnique: resolved(({ where }) => {
        const key = where.userId_deviceId;
        return (
          credentials.find(
            (c) => c.userId === key.userId && c.deviceId === key.deviceId,
          ) ?? null
        );
      }),
      create: resolved(({ data }) => {
        const row = {
          id: `cred-${++seq}`,
          failedAttempts: 0,
          lockedUntil: null,
          lastUsedAt: null,
          ...data,
        };
        credentials.push(row);
        return row;
      }),
      update: resolved(({ where, data }) => {
        const row = credentials.find((c) => c.id === where.id)!;
        Object.assign(row, data);
        return row;
      }),
      deleteMany: resolved(({ where }) => {
        const before = credentials.length;
        for (let i = credentials.length - 1; i >= 0; i--) {
          const c = credentials[i];
          if (c.userId === where.userId && c.deviceId === where.deviceId) {
            credentials.splice(i, 1);
          }
        }
        return { count: before - credentials.length };
      }),
    },
    biometricChallenge: {
      create: resolved(({ data }) => {
        const row = { id: `ch-${++seq}`, usedAt: null, ...data };
        challenges.push(row);
        return row;
      }),
      deleteMany: resolved(({ where }) => {
        challenges = challenges.filter(
          (c) => c.credentialId !== where.credentialId,
        );
        return {};
      }),
      updateMany: resolved(({ where, data }) => {
        const match = challenges.filter(
          (c) =>
            c.credentialId === where.credentialId &&
            c.challenge === where.challenge &&
            c.usedAt === null &&
            c.expiresAt > where.expiresAt.gt,
        );
        match.forEach((c) => Object.assign(c, data));
        return { count: match.length };
      }),
    },
    $transaction: resolved((arg) =>
      typeof arg === 'function' ? arg(prisma) : Promise.all(arg),
    ),
  };

  const auth: any = {
    findUserByEmailOrPhone: resolved((value: string) =>
      value === user.email ? user : null,
    ),
    assertCanSignIn: jest.fn(),
    completeLogin: resolved(() => ({
      success: true,
      accessToken: 'access',
      refreshToken: 'refresh',
    })),
  };

  const service = new BiometricService(prisma, auth);
  return { service, auth, credentials, challenges: () => challenges };
}

const deviceId = 'device-1';
const ask = { emailOrPhone: user.email, deviceId };

/** Asserts a call fails with the given app-facing error code. */
async function expectCode(promise: Promise<unknown>, code: string) {
  await expect(promise).rejects.toBeInstanceOf(HttpException);
  await promise.catch((err: HttpException) => {
    expect((err.getResponse() as { code: string }).code).toBe(code);
  });
}

describe('BiometricService', () => {
  it('enrolls a device and signs in with a signed challenge', async () => {
    const { service, auth } = setup();
    const keys = deviceKeys();

    await service.register(user.id, { deviceId, publicKey: keys.publicKey });
    const { challenge } = await service.createChallenge(ask);

    const result = await service.login({
      ...ask,
      challenge,
      signature: keys.sign(challenge),
    });

    expect(result).toMatchObject({ success: true, accessToken: 'access' });
    expect(auth.completeLogin).toHaveBeenCalledWith(user, true);
  });

  it('rejects a challenge that was already used', async () => {
    const { service } = setup();
    const keys = deviceKeys();
    await service.register(user.id, { deviceId, publicKey: keys.publicKey });
    const { challenge } = await service.createChallenge(ask);
    const body = { ...ask, challenge, signature: keys.sign(challenge) };

    await service.login(body);
    await expectCode(service.login(body), BiometricErrorCode.CHALLENGE_EXPIRED);
  });

  it('rejects a signature made by another key and locks after repeated failures', async () => {
    const { service, credentials } = setup();
    const keys = deviceKeys();
    const attacker = deviceKeys();
    await service.register(user.id, { deviceId, publicKey: keys.publicKey });

    for (let i = 0; i < BIOMETRIC_MAX_FAILED_ATTEMPTS; i++) {
      const { challenge } = await service.createChallenge(ask);
      await expectCode(
        service.login({
          ...ask,
          challenge,
          signature: attacker.sign(challenge),
        }),
        BiometricErrorCode.INVALID_SIGNATURE,
      );
    }

    expect(credentials[0].lockedUntil).toBeInstanceOf(Date);
    await expectCode(
      service.createChallenge(ask),
      BiometricErrorCode.TOO_MANY_ATTEMPTS,
    );
  });

  it('reports BIOMETRIC_NOT_ENROLLED for unknown devices and after revoke', async () => {
    const { service } = setup();
    const keys = deviceKeys();

    await expectCode(
      service.createChallenge(ask),
      BiometricErrorCode.NOT_ENROLLED,
    );

    await service.register(user.id, { deviceId, publicKey: keys.publicKey });
    await service.revoke(user.id, deviceId);

    await expectCode(
      service.createChallenge(ask),
      BiometricErrorCode.NOT_ENROLLED,
    );
  });

  it('re-enrolling a device replaces its key and drops pending challenges', async () => {
    const { service, credentials, challenges } = setup();
    const oldKeys = deviceKeys();
    const newKeys = deviceKeys();

    await service.register(user.id, { deviceId, publicKey: oldKeys.publicKey });
    await service.createChallenge(ask);
    await service.register(user.id, { deviceId, publicKey: newKeys.publicKey });

    expect(credentials).toHaveLength(1);
    expect(credentials[0].publicKey).toBe(newKeys.publicKey);
    expect(challenges()).toHaveLength(0);
  });

  it('rejects a public key that does not match the declared key type', async () => {
    const { service } = setup();

    await expectCode(
      service.register(user.id, {
        deviceId,
        publicKey: deviceKeys('rsa').publicKey,
        keyType: 'ec256',
      }),
      BiometricErrorCode.INVALID_PUBLIC_KEY,
    );
    await expectCode(
      service.register(user.id, { deviceId, publicKey: 'bm90LWEta2V5' }),
      BiometricErrorCode.INVALID_PUBLIC_KEY,
    );
  });
});

describe('verifyBiometricSignature', () => {
  it('accepts RSA-2048 PKCS#1 v1.5 signatures', () => {
    const keys = deviceKeys('rsa');
    expect(
      verifyBiometricSignature(
        keys.publicKey,
        'rsa2048',
        'abc',
        keys.sign('abc'),
      ),
    ).toBe(true);
  });

  it('returns false for a garbage signature instead of throwing', () => {
    const keys = deviceKeys();
    expect(
      verifyBiometricSignature(keys.publicKey, 'ec256', 'abc', 'AAAA'),
    ).toBe(false);
  });
});

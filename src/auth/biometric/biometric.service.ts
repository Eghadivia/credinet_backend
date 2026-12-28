import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
} from '@nestjs/common';

import { PrismaService } from 'src/prisma/prisma.service';
import { AuthService } from '../auth.service';
import {
  type BiometricKeyType,
  generateBiometricChallenge,
  parseBiometricPublicKey,
  verifyBiometricSignature,
} from './biometric-crypto';
import type {
  BiometricChallengeDto,
  BiometricLoginDto,
  RegisterBiometricDto,
} from './biometric.dto';

/** How long the device has to sign a challenge. */
export const BIOMETRIC_CHALLENGE_TTL_MS = 2 * 60 * 1000;
/** Failed signatures allowed before the device is locked out. */
export const BIOMETRIC_MAX_FAILED_ATTEMPTS = 5;
/** How long a device stays locked after too many failed signatures. */
export const BIOMETRIC_LOCKOUT_MS = 15 * 60 * 1000;

/** Error codes the mobile app acts on (see credinetapp biometrics types). */
export const BiometricErrorCode = {
  NOT_ENROLLED: 'BIOMETRIC_NOT_ENROLLED',
  CHALLENGE_EXPIRED: 'CHALLENGE_EXPIRED',
  INVALID_SIGNATURE: 'INVALID_SIGNATURE',
  TOO_MANY_ATTEMPTS: 'TOO_MANY_ATTEMPTS',
  INVALID_PUBLIC_KEY: 'INVALID_PUBLIC_KEY',
} as const;

/** An HTTP error whose body carries a machine-readable `code` for the app. */
function biometricError(status: HttpStatus, code: string, message: string) {
  return new HttpException({ statusCode: status, code, message }, status);
}

const notEnrolled = () =>
  biometricError(
    HttpStatus.UNAUTHORIZED,
    BiometricErrorCode.NOT_ENROLLED,
    'Biometric login is not set up on this device. Please sign in with your password.',
  );

/**
 * Passwordless sign-in with a device key pair: the app enrolls a public key
 * while signed in, then later proves possession of the private key (unlocked
 * by fingerprint/face) by signing a one-time server challenge.
 */
@Injectable()
export class BiometricService {
  private readonly logger = new Logger(BiometricService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
  ) {}

  /** Binds this device's public key to the signed-in user (replaces any old key). */
  async register(userId: string, dto: RegisterBiometricDto) {
    const keyType: BiometricKeyType = dto.keyType ?? 'ec256';
    const publicKey = dto.publicKey.trim();
    const deviceId = dto.deviceId.trim();

    if (!parseBiometricPublicKey(publicKey, keyType)) {
      throw biometricError(
        HttpStatus.BAD_REQUEST,
        BiometricErrorCode.INVALID_PUBLIC_KEY,
        `Public key is not a valid ${keyType} key`,
      );
    }

    const data = {
      publicKey,
      keyType,
      deviceName: dto.deviceName?.trim() || null,
      biometryType: dto.biometryType?.trim() || null,
      failedAttempts: 0,
      lockedUntil: null,
      lastUsedAt: null,
    };

    await this.prisma.$transaction(async (tx) => {
      const existing = await tx.biometricCredential.findUnique({
        where: { userId_deviceId: { userId, deviceId } },
        select: { id: true },
      });

      if (existing) {
        // New key: challenges issued for the old one must not be usable.
        await tx.biometricChallenge.deleteMany({
          where: { credentialId: existing.id },
        });
        await tx.biometricCredential.update({
          where: { id: existing.id },
          data,
        });
        return;
      }

      await tx.biometricCredential.create({
        data: { userId, deviceId, ...data },
      });
    });

    this.logger.log(`[BIOMETRIC] enrolled user=${userId}`);
    return { success: true, message: 'Biometric login enabled' };
  }

  /** Issues a one-time challenge for an enrolled device. */
  async createChallenge(dto: BiometricChallengeDto) {
    const { credential } = await this.findCredential(dto);
    this.assertNotLocked(credential.lockedUntil);

    const challenge = generateBiometricChallenge();
    const expiresAt = new Date(Date.now() + BIOMETRIC_CHALLENGE_TTL_MS);

    // Only the newest challenge for a device is valid.
    await this.prisma.$transaction([
      this.prisma.biometricChallenge.deleteMany({
        where: { credentialId: credential.id },
      }),
      this.prisma.biometricChallenge.create({
        data: { credentialId: credential.id, challenge, expiresAt },
      }),
    ]);

    return {
      success: true,
      challenge,
      expiresAt: expiresAt.toISOString(),
    };
  }

  /** Verifies the signed challenge and signs the user in. */
  async login(dto: BiometricLoginDto) {
    const { user, credential } = await this.findCredential(dto);
    this.assertNotLocked(credential.lockedUntil);
    this.auth.assertCanSignIn(user);

    // Consume the challenge atomically so it can never be replayed.
    const now = new Date();
    const consumed = await this.prisma.biometricChallenge.updateMany({
      where: {
        credentialId: credential.id,
        challenge: dto.challenge,
        usedAt: null,
        expiresAt: { gt: now },
      },
      data: { usedAt: now },
    });

    if (consumed.count !== 1) {
      throw biometricError(
        HttpStatus.UNAUTHORIZED,
        BiometricErrorCode.CHALLENGE_EXPIRED,
        'Biometric request expired. Please try again.',
      );
    }

    const valid = verifyBiometricSignature(
      credential.publicKey,
      credential.keyType as BiometricKeyType,
      dto.challenge,
      dto.signature,
    );

    if (!valid) {
      await this.recordFailedAttempt(credential.id, credential.failedAttempts);
      throw biometricError(
        HttpStatus.UNAUTHORIZED,
        BiometricErrorCode.INVALID_SIGNATURE,
        'Biometric verification failed. Please sign in with your password.',
      );
    }

    await this.prisma.biometricCredential.update({
      where: { id: credential.id },
      data: { failedAttempts: 0, lockedUntil: null, lastUsedAt: now },
    });

    const result = await this.auth.completeLogin(user, user.rememberMe);
    return { message: 'Login successfully', ...result };
  }

  /** Removes this device's enrollment for the signed-in user. */
  async revoke(userId: string, deviceId: unknown) {
    const trimmed = typeof deviceId === 'string' ? deviceId.trim() : '';
    if (!trimmed) {
      throw new BadRequestException('deviceId is required');
    }

    await this.prisma.biometricCredential.deleteMany({
      where: { userId, deviceId: trimmed },
    });

    this.logger.log(`[BIOMETRIC] revoked user=${userId}`);
    return { success: true, message: 'Biometric login disabled' };
  }

  private async findCredential(dto: BiometricChallengeDto) {
    const user = await this.auth.findUserByEmailOrPhone(dto.emailOrPhone);
    if (!user) {
      throw notEnrolled();
    }

    const credential = await this.prisma.biometricCredential.findUnique({
      where: {
        userId_deviceId: { userId: user.id, deviceId: dto.deviceId.trim() },
      },
    });
    if (!credential) {
      throw notEnrolled();
    }

    return { user, credential };
  }

  private assertNotLocked(lockedUntil: Date | null) {
    if (lockedUntil && lockedUntil.getTime() > Date.now()) {
      throw biometricError(
        HttpStatus.TOO_MANY_REQUESTS,
        BiometricErrorCode.TOO_MANY_ATTEMPTS,
        'Too many failed biometric attempts. Please sign in with your password or try again later.',
      );
    }
  }

  private async recordFailedAttempt(credentialId: string, previous: number) {
    const failedAttempts = previous + 1;
    const locked = failedAttempts >= BIOMETRIC_MAX_FAILED_ATTEMPTS;

    await this.prisma.biometricCredential.update({
      where: { id: credentialId },
      data: locked
        ? {
            failedAttempts: 0,
            lockedUntil: new Date(Date.now() + BIOMETRIC_LOCKOUT_MS),
          }
        : { failedAttempts },
    });

    this.logger.warn(
      `[BIOMETRIC] invalid signature credential=${credentialId} attempts=${failedAttempts}${locked ? ' (locked)' : ''}`,
    );
  }
}

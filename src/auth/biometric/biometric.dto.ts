import { ApiProperty } from '@nestjs/swagger';
import {
  IsBase64,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

import { BIOMETRIC_KEY_TYPES, type BiometricKeyType } from './biometric-crypto';

export class RegisterBiometricDto {
  @ApiProperty({ description: 'Stable device id from the app' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  deviceId!: string;

  @ApiProperty({
    description: 'Base64 X.509 SubjectPublicKeyInfo DER public key',
  })
  @IsString()
  @IsBase64()
  @MaxLength(1024)
  publicKey!: string;

  @ApiProperty({ required: false, example: 'Pixel 8' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  deviceName?: string;

  @ApiProperty({ required: false, example: 'Biometrics' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  biometryType?: string;

  @ApiProperty({ required: false, enum: BIOMETRIC_KEY_TYPES, default: 'ec256' })
  @IsOptional()
  @IsIn(BIOMETRIC_KEY_TYPES)
  keyType?: BiometricKeyType;
}

export class BiometricChallengeDto {
  @ApiProperty({ example: 'user@example.com' })
  @IsString()
  @IsNotEmpty()
  emailOrPhone!: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  deviceId!: string;
}

export class BiometricLoginDto extends BiometricChallengeDto {
  @ApiProperty({ description: 'The challenge returned by /challenge' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  challenge!: string;

  @ApiProperty({ description: 'Base64 signature of the challenge' })
  @IsString()
  @IsBase64()
  @MaxLength(1024)
  signature!: string;
}

export class RevokeBiometricDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  deviceId!: string;
}

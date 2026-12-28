import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { ConfigModule, ConfigService } from '@nestjs/config';

import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { JwtStrategy } from 'src/jwt/jwt.strategy';
import { AdminSeedService } from './admin-seed.service';
import { CloudinaryModule } from 'src/cloudinary/cloudinary.module';
import { MailModule } from 'src/mail/mail.module';
import { WalletModule } from 'src/wallet/wallet.module';
import { AccountDeletionService } from './account-deletion.service';
import { BiometricController } from './biometric/biometric.controller';
import { BiometricService } from './biometric/biometric.service';
import {
  ACCESS_TOKEN_EXPIRY,
  JWT_DEFAULT_SECRET,
} from './auth-tokens.constants';

@Module({
  imports: [
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        secret: configService.get<string>('JWT_SECRET') || JWT_DEFAULT_SECRET,
        signOptions: { expiresIn: ACCESS_TOKEN_EXPIRY },
      }),
    }),
    CloudinaryModule,
    MailModule,
    WalletModule,
  ],
  providers: [
    AuthService,
    JwtStrategy,
    AdminSeedService,
    AccountDeletionService,
    BiometricService,
  ],
  controllers: [AuthController, BiometricController],
  exports: [JwtModule, AuthService],
})
export class AuthModule {}

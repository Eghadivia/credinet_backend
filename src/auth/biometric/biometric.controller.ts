import {
  Body,
  Controller,
  Delete,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiCookieAuth,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';

import { JwtAuthGuard } from 'src/guard/jwt-auth.guard';
import {
  BiometricChallengeDto,
  BiometricLoginDto,
  RegisterBiometricDto,
  RevokeBiometricDto,
} from './biometric.dto';
import { BiometricService } from './biometric.service';

@ApiTags('Auth - Biometric')
@Controller('auth/biometric')
export class BiometricController {
  constructor(private readonly biometric: BiometricService) {}

  @Post('register')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiCookieAuth('accessToken')
  @ApiOperation({ summary: "Enroll this device's biometric public key" })
  @ApiBody({ type: RegisterBiometricDto })
  register(
    @Req() req: Request & { user?: any },
    @Body() dto: RegisterBiometricDto,
  ) {
    return this.biometric.register(req.user.id, dto);
  }

  @Post('challenge')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get a one-time challenge for biometric login' })
  @ApiBody({ type: BiometricChallengeDto })
  challenge(@Body() dto: BiometricChallengeDto) {
    return this.biometric.createChallenge(dto);
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Sign in with a biometric signature of the challenge',
  })
  @ApiBody({ type: BiometricLoginDto })
  login(@Body() dto: BiometricLoginDto) {
    return this.biometric.login(dto);
  }

  @Delete('revoke')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiCookieAuth('accessToken')
  @ApiOperation({
    summary: 'Disable biometric login for a device (deviceId in body or query)',
  })
  @ApiBody({ type: RevokeBiometricDto, required: false })
  @ApiQuery({ name: 'deviceId', required: false })
  revoke(
    @Req() req: Request & { user?: any },
    @Body() dto: Partial<RevokeBiometricDto>,
    @Query('deviceId') deviceIdQuery?: string,
  ) {
    return this.biometric.revoke(req.user.id, dto?.deviceId ?? deviceIdQuery);
  }
}

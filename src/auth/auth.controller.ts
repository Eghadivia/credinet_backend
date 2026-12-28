import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Put,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { AuthService } from './auth.service';
import { AccountDeletionService } from './account-deletion.service';
import { DeleteAccountDto } from './dto/delete-account.dto/delete-account.dto';
import { RegisterDto } from './dto/register.dto/register.dto';
import {
  VerifyOtpDto,
  VerifyRegistrationOtpDto,
} from './dto/verify-otp.dto/verify-otp.dto';
import { LoginDto } from './dto/login.dto/login.dto';
import type { CookieOptions, Response, Express } from 'express';
import { JwtAuthGuard } from 'src/guard/jwt-auth.guard';
import { ResponseMessage } from 'src/common/decorators/response.decorators';
import { ChangePasswordDto } from './dto/change-password.dto';
import { UpdateProfileDto } from './dto/update-profile.dto/update-profile.dto';
import {
  ForgotPasswordDto,
  ResendOtpDto,
  ResendResetOtpDto,
  ResetPasswordDto,
  VerifyResetOtpDto,
} from './dto/password-flow.dto';
import {
  ApiBearerAuth,
  ApiBody,
  ApiCookieAuth,
  ApiExcludeEndpoint,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { FileInterceptor } from '@nestjs/platform-express';
import { RefreshTokenDto } from './dto/refresh-token.dto/refresh-token.dto';
import {
  ACCESS_TOKEN_COOKIE_MAX_AGE_MS,
  REFRESH_TOKEN_COOKIE_MAX_AGE_MS,
} from './auth-tokens.constants';

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  constructor(
    private auth: AuthService,
    private accountDeletion: AccountDeletionService,
  ) {}

  private cookieOptions(kind: 'access' | 'refresh'): CookieOptions {
    const isProd = process.env.NODE_ENV === 'production';
    const sameSite: CookieOptions['sameSite'] = isProd ? 'none' : 'lax';
    const domain = process.env.COOKIE_DOMAIN?.trim() || undefined;
    const maxAge =
      kind === 'access'
        ? ACCESS_TOKEN_COOKIE_MAX_AGE_MS
        : REFRESH_TOKEN_COOKIE_MAX_AGE_MS;

    return {
      // Keep accessToken readable if your frontend relies on it.
      // Consider switching to httpOnly:true + Authorization header if possible.
      httpOnly: kind === 'refresh',
      secure: true,
      sameSite,
      path: '/',
      ...(domain ? { domain } : {}),
      maxAge,
    };
  }

  @Post('register')
  @ApiOperation({ summary: 'Register a new user account' })
  @ApiBody({ type: RegisterDto })
  @ResponseMessage('User registered successfully and OTP sent to your email')
  register(@Body() dto: RegisterDto) {
    return this.auth.register(dto);
  }

  @ApiExcludeEndpoint()
  @Post('verify-otp')
  // @ApiOperation({ summary: 'Verify registration OTP and receive auth tokens' })
  // @ApiBody({ type: VerifyOtpDto })
  async verifyOtp(
    @Body() body: VerifyRegistrationOtpDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { accessToken, refreshToken, message, success, ...tokenMeta } =
      await this.auth.verifyOtp(body.email, body.code);

    // ✅ set cookies
    res.cookie('accessToken', accessToken, this.cookieOptions('access'));
    res.cookie('refreshToken', refreshToken, this.cookieOptions('refresh'));

    return {
      success,
      message,
      accessToken,
      refreshToken,
      ...tokenMeta,
    };
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Login with email/phone and password' })
  @ApiBody({
    description: 'Login credentials. rememberMe defaults to true when omitted.',
    schema: {
      type: 'object',
      required: ['emailOrPhone', 'password'],
      properties: {
        emailOrPhone: {
          type: 'string',
          example: 'user@example.com',
          description: 'Email or phone number',
        },
        password: {
          type: 'string',
          example: 'StrongPass1!',
        },
        rememberMe: {
          type: 'boolean',
          example: true,
          default: true,
          description:
            'Remember me preference. Defaults to true when omitted; send false to persist false.',
        },
      },
    },
    examples: {
      withRememberMeTrue: {
        summary: 'Remember me true (default)',
        value: {
          emailOrPhone: 'user@example.com',
          password: 'StrongPass1!',
          rememberMe: true,
        },
      },
      withRememberMeFalse: {
        summary: 'Remember me false',
        value: {
          emailOrPhone: 'user@example.com',
          password: 'StrongPass1!',
          rememberMe: false,
        },
      },
    },
  })
  async login(
    @Body() dto: LoginDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.auth.login(dto);

    const {
      accessToken,
      refreshToken,
      user,
      accessTokenCreatedAt,
      accessTokenExpiresAt,
      refreshTokenCreatedAt,
      refreshTokenExpiresAt,
    } = result;
    res.cookie('accessToken', accessToken, this.cookieOptions('access'));
    res.cookie('refreshToken', refreshToken, this.cookieOptions('refresh'));

    return {
      success: true,
      message: 'Login successfully',
      accessToken,
      refreshToken,
      accessTokenCreatedAt,
      accessTokenExpiresAt,
      refreshTokenCreatedAt,
      refreshTokenExpiresAt,
      role: user.role,
      rememberMe: user.rememberMe,
    };
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Refresh access token using refresh token (cookie or body)',
  })
  @ApiBody({ type: RefreshTokenDto, required: false })
  @ApiCookieAuth('refreshToken')
  async refresh(
    @Body() dto: RefreshTokenDto,
    @Req() req: Request & { cookies?: Record<string, string> },
    @Res({ passthrough: true }) res: Response,
  ) {
    const refreshToken = dto?.refreshToken?.trim() || req.cookies?.refreshToken;

    const result = await this.auth.refresh(refreshToken);

    res.cookie('accessToken', result.accessToken, this.cookieOptions('access'));
    res.cookie(
      'refreshToken',
      result.refreshToken,
      this.cookieOptions('refresh'),
    );

    return result;
  }

  @Post('forgot-password')
  @ApiOperation({ summary: 'Request password reset OTP' })
  @ApiBody({ type: ForgotPasswordDto })
  forgotPassword(@Body() dto: ForgotPasswordDto) {
    return this.auth.forgotPassword(dto.emailOrPhone);
  }

  @ApiExcludeEndpoint()
  @Post('verify-reset-otp')
  // @ApiOperation({ summary: 'Verify password reset OTP' })
  // @ApiBody({ type: VerifyResetOtpDto })
  verifyResetOtp(@Body() dto: VerifyResetOtpDto) {
    return this.auth.verifyResetOtp(dto.email, dto.code);
  }

  @Post('otp-verification')
  @ApiOperation({
    summary: 'Verify OTP for registration or password reset',
  })
  @ApiBody({
    type: VerifyOtpDto,
  })
  OtpVerification(@Body() dto: VerifyOtpDto) {
    return this.auth.OtpVerification(dto);
  }

  @Post('reset-password')
  @ApiOperation({ summary: 'Reset password after OTP verification' })
  @ApiBody({ type: ResetPasswordDto })
  resetPassword(@Body() dto: ResetPasswordDto) {
    return this.auth.resetPassword(dto.email, dto.newPassword);
  }

  @Post('change-password')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiCookieAuth('accessToken')
  @ApiOperation({ summary: 'Change password for authenticated user' })
  @ApiBody({ type: ChangePasswordDto })
  changePassword(
    @Req() req: Request & { user?: any },
    @Body() dto: ChangePasswordDto,
  ) {
    return this.auth.changePassword(req.user.id, dto);
  }

  @Post('resend-otp')
  @ApiOperation({ summary: 'Resend registration OTP' })
  @ApiBody({ type: ResendOtpDto })
  resendOtp(@Body() dto: ResendOtpDto) {
    return this.auth.resendOtp(dto.email);
  }

  @Post('resend-reset-otp')
  @ApiOperation({ summary: 'Resend password reset OTP' })
  @ApiBody({ type: ResendResetOtpDto })
  resendResetOtp(@Body() dto: ResendResetOtpDto) {
    return this.auth.resendResetOtp(dto.email);
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiCookieAuth('accessToken')
  @ApiOperation({ summary: 'Get current authenticated user profile' })
  getMe(@Req() req: Request & { user?: any }) {
    return req.user;
  }

  @Post('delete-account')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiCookieAuth('accessToken')
  @ApiOperation({
    summary:
      'Permanently delete the logged-in customer account (password required)',
  })
  @ApiBody({ type: DeleteAccountDto })
  async deleteAccount(
    @Req() req: Request & { user?: any },
    @Body() dto: DeleteAccountDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.accountDeletion.deleteOwnAccount(
      req.user.id,
      dto.password,
    );
    res.clearCookie('refreshToken', this.cookieOptions('refresh'));
    res.clearCookie('accessToken', this.cookieOptions('access'));
    return result;
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Logout and clear auth cookies' })
  logout(@Res({ passthrough: true }) res: Response) {
    // clearCookie must match domain/path/samesite/secure used when setting
    res.clearCookie('refreshToken', this.cookieOptions('refresh'));
    res.clearCookie('accessToken', this.cookieOptions('access'));

    return { message: 'Logged out successfully' };
  }

  @UseGuards(JwtAuthGuard)
  @Put('update-profile')
  @ApiBearerAuth('JWT-auth')
  @ApiCookieAuth('accessToken')
  @ApiOperation({ summary: 'Update authenticated user profile' })
  @UseInterceptors(FileInterceptor('profileImage'))
  updateProfile(
    @Req() req: Request & { user?: any },
    @UploadedFile() profileImage: any,
    @Body() dto: UpdateProfileDto,
  ) {
    return this.auth.updateProfile(req.user.id, dto, profileImage);
  }
}

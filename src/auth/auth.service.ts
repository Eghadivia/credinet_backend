import {
  Injectable,
  BadRequestException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { existsSync } from 'fs';
import { join } from 'path';
import { PrismaService } from '../prisma/prisma.service';
import * as bcrypt from 'bcrypt';
import { JwtService } from '@nestjs/jwt';
import { RegisterDto } from './dto/register.dto/register.dto';
import axios, { AxiosError } from 'axios';
import { UpdateProfileDto } from './dto/update-profile.dto/update-profile.dto';
import { OtpType, VerifyOtpDto } from './dto/verify-otp.dto/verify-otp.dto';
import { CloudinaryService } from 'src/cloudinary/cloudinary.service';
import { MailService } from 'src/mail/mail.service';
import {
  ACCESS_TOKEN_EXPIRY,
  REFRESH_TOKEN_EXPIRY,
} from './auth-tokens.constants';
import { AdminInvitationStatus, User, UserStatus } from '@prisma/client';

export type AuthTokenPair = {
  accessToken: string;
  refreshToken: string;
  accessTokenCreatedAt: string;
  accessTokenExpiresAt: string;
  refreshTokenCreatedAt: string;
  refreshTokenExpiresAt: string;
};

@Injectable()
export class AuthService {
  constructor(
    private prisma: PrismaService,
    private jwt: JwtService,
    private readonly cloudinaryService: CloudinaryService,
    private readonly mailService: MailService,
  ) {}

  private assertAccountActive(status: UserStatus) {
    if (status === UserStatus.SUSPENDED) {
      throw new ForbiddenException('Your account is suspended by admin');
    }

    if (status === UserStatus.RESTRICTED) {
      throw new ForbiddenException('Your account is restricted by admin');
    }
  }

  private signAccessToken(user: {
    id: string;
    email: string;
    role?: string | null;
  }) {
    return this.jwt.sign(
      {
        userId: user.id,
        email: user.email,
        role: user.role,
        type: 'access',
      },
      { expiresIn: ACCESS_TOKEN_EXPIRY },
    );
  }

  private signRefreshToken(user: { id: string; role?: string | null }) {
    return this.jwt.sign(
      {
        userId: user.id,
        role: user.role,
        type: 'refresh',
      },
      { expiresIn: REFRESH_TOKEN_EXPIRY },
    );
  }

  private decodeTokenTimestamps(token: string): {
    createdAt: string;
    expiresAt: string;
  } {
    const decoded = this.jwt.decode(token);

    if (!decoded?.iat || !decoded?.exp) {
      const now = new Date();
      return {
        createdAt: now.toISOString(),
        expiresAt: now.toISOString(),
      };
    }

    return {
      createdAt: new Date(decoded.iat * 1000).toISOString(),
      expiresAt: new Date(decoded.exp * 1000).toISOString(),
    };
  }

  private createAuthTokenPair(user: {
    id: string;
    email: string;
    role?: string | null;
  }): AuthTokenPair {
    const accessToken = this.signAccessToken(user);
    const refreshToken = this.signRefreshToken(user);
    const accessTimes = this.decodeTokenTimestamps(accessToken);
    const refreshTimes = this.decodeTokenTimestamps(refreshToken);

    return {
      accessToken,
      refreshToken,
      accessTokenCreatedAt: accessTimes.createdAt,
      accessTokenExpiresAt: accessTimes.expiresAt,
      refreshTokenCreatedAt: refreshTimes.createdAt,
      refreshTokenExpiresAt: refreshTimes.expiresAt,
    };
  }

  // REGISTER

  async register(dto: RegisterDto) {
    if (!dto.termsAccepted) {
      throw new BadRequestException('You must accept terms & conditions');
    }

    this.assertStrongPassword(dto.password);

    if (dto.password !== dto.confirmPassword) {
      throw new BadRequestException('Passwords do not match');
    }

    const existingEmail = await this.prisma.user.findFirst({
      where: { email: dto.email },
    });

    if (existingEmail) {
      throw new BadRequestException('Email already exists');
    }

    const existingPhone = await this.prisma.user.findFirst({
      where: { phone: dto.phone },
    });

    if (existingPhone) {
      throw new BadRequestException('Phone number already exists');
    }

    const hashed = await bcrypt.hash(dto.password, 10);

    const user = await this.prisma.user.create({
      data: {
        firstName: dto.firstName,
        lastName: dto.lastName,
        email: dto.email,
        phone: dto.phone,
        password: hashed,
        isVerified: false,
      },
    });

    const otp = this.generateOtp();

    await this.prisma.otp.create({
      data: {
        code: otp,
        email: dto.email,
        phone: dto.phone,
        userId: user.id,
        type: 'REGISTER',
        expiresAt: this.getOtpExpiry(),
        used: false,
        verified: false,
      },
    });

    // await this.sendOtpSms(dto.phone, otp);
    await Promise.all([
      //   this.sendOtpSms(dto.phone, otp),
      this.sendOtpEmail(dto.email, otp),
    ]);

    return {
      message: 'User created. OTP sent to your registered email.',
    };
  }

  // VERIFY REGISTER OTP
  async verifyOtp(email: string, code: string) {
    const otpRecord = await this.prisma.otp.findFirst({
      where: {
        email,
        type: 'REGISTER',
        used: false,
        verified: false,
      },
      orderBy: {
        createdAt: 'desc',
      },
    });

    if (!otpRecord || otpRecord.code !== code.trim()) {
      throw new BadRequestException('Invalid OTP');
    }

    if (otpRecord.expiresAt < new Date()) {
      throw new BadRequestException('OTP expired');
    }

    const user = await this.prisma.user.update({
      where: { id: otpRecord.userId! },
      data: { isVerified: true },
    });

    await this.prisma.otp.update({
      where: { id: otpRecord.id },
      data: {
        verified: true,
        used: true,
      },
    });

    const tokens = this.createAuthTokenPair(user);

    await this.prisma.adminInvitation.updateMany({
      where: {
        email: { equals: user.email, mode: 'insensitive' },
        status: AdminInvitationStatus.PENDING,
      },
      data: {
        status: AdminInvitationStatus.ACCEPTED,
        acceptedAt: new Date(),
      },
    });

    return {
      success: true,
      message: 'Account verified successfully',
      role: user.role,
      ...tokens,
    };
  }

  async issueAdminInviteOtp(userId: string, email: string) {
    const otp = this.generateOtp();
    await this.prisma.otp.updateMany({
      where: { email, type: 'REGISTER', used: false },
      data: { used: true },
    });
    await this.prisma.otp.create({
      data: {
        code: otp,
        email,
        userId,
        type: 'REGISTER',
        expiresAt: this.getOtpExpiry(),
        used: false,
        verified: false,
      },
    });
    await this.sendOtpEmail(email, otp, 'verify');
  }

  async OtpVerification(dto: VerifyOtpDto) {
    const { email, code, type } = dto;

    const otpRecord = await this.prisma.otp.findFirst({
      where: {
        email,
        type,
        used: false,
        verified: false,
      },
      orderBy: {
        createdAt: 'desc',
      },
    });

    if (!otpRecord || otpRecord.code !== code.trim()) {
      throw new BadRequestException('Invalid OTP');
    }

    if (otpRecord.expiresAt < new Date()) {
      throw new BadRequestException('OTP expired');
    }

    await this.prisma.otp.update({
      where: { id: otpRecord.id },
      data: {
        verified: true,
        used: true,
      },
    });

    if (type === OtpType.REGISTER) {
      const user = await this.prisma.user.update({
        where: { id: otpRecord.userId! },
        data: {
          isVerified: true,
        },
      });

      const tokens = this.createAuthTokenPair(user);

      return {
        success: true,
        type,
        message: 'Account verified successfully.',
        ...tokens,
      };
    }

    return {
      success: true,
      type,
      message: 'OTP verified successfully.',
    };
  }
  async updateProfile(
    userId: string,
    dto: UpdateProfileDto,
    profileImage?: any,
  ) {
    if (dto.phone?.trim()) {
      const trimmedPhone = dto.phone.trim();
      const existingPhone = await this.prisma.user.findFirst({
        where: {
          phone: trimmedPhone,
          NOT: { id: userId },
        },
      });

      if (existingPhone) {
        throw new BadRequestException('Phone number is already in use');
      }
    }

    let imageUrl: string | undefined;

    if (profileImage) {
      const uploaded: any =
        await this.cloudinaryService.uploadImage(profileImage);

      imageUrl = uploaded.secure_url;
    }

    try {
      const updatedUser = await this.prisma.user.update({
        where: { id: userId },
        data: {
          ...(dto.firstName !== undefined && {
            firstName: dto.firstName.trim(),
          }),
          ...(dto.lastName !== undefined && { lastName: dto.lastName.trim() }),
          ...(dto.phone !== undefined && { phone: dto.phone.trim() }),
          ...(imageUrl && { profileImage: imageUrl }),
        },
      });

      return {
        success: true,
        message: 'Profile updated successfully',
        data: updatedUser,
      };
    } catch (error: any) {
      if (error?.code === 'P2002') {
        const target = String(error.meta?.target || '');
        if (target.includes('phone')) {
          throw new BadRequestException('Phone number is already in use');
        }
        if (target.includes('email')) {
          throw new BadRequestException('Email is already in use');
        }
        throw new BadRequestException('A user with this detail already exists');
      }
      throw error;
    }
  }
  /** Finds a user by email (case-insensitive) or phone. */
  findUserByEmailOrPhone(value: string) {
    const emailOrPhone = String(value ?? '').trim();
    const emailLower = emailOrPhone.toLowerCase();

    return this.prisma.user.findFirst({
      where: {
        OR: [
          { email: { equals: emailLower, mode: 'insensitive' } },
          { phone: emailOrPhone },
        ],
      },
    });
  }

  /** Throws when the account is not verified, suspended or restricted. */
  assertCanSignIn(user: Pick<User, 'isVerified' | 'status'>) {
    if (!user.isVerified) {
      throw new BadRequestException('Account not verified');
    }

    this.assertAccountActive(user.status);
  }

  async login(dto: any) {
    // ✅ FIND USER (email match is case-insensitive)
    const user = await this.findUserByEmailOrPhone(dto.emailOrPhone);

    if (!user) {
      throw new BadRequestException('User not found');
    }

    // ✅ CHECK ACCOUNT VERIFIED
    if (!user.isVerified) {
      throw new BadRequestException('Account not verified');
    }

    // ✅ CHECK PASSWORD
    const match = await bcrypt.compare(dto.password, user.password);

    if (!match) {
      throw new BadRequestException('Invalid credentials');
    }

    this.assertAccountActive(user.status);

    // Default true when omitted; persist explicit true/false from frontend
    return this.completeLogin(user, dto.rememberMe ?? true);
  }

  /**
   * Records the sign-in and issues tokens. Shared by password and biometric
   * login so both return the same response shape.
   */
  async completeLogin(user: User, rememberMe: boolean) {
    const updatedUser = await this.prisma.user.update({
      where: { id: user.id },
      data: { rememberMe, lastLoginAt: new Date() },
    });

    const tokens = this.createAuthTokenPair(user);

    // ✅ RETURN RESPONSE
    return {
      success: true,
      ...tokens,
      role: user.role,
      user: {
        id: updatedUser.id,
        firstName: updatedUser.firstName,
        lastName: updatedUser.lastName,
        email: updatedUser.email,
        phone: updatedUser.phone,
        role: updatedUser.role,
        isVerified: updatedUser.isVerified,
        rememberMe: updatedUser.rememberMe,
      },
    };
  }
  // FORGOT PASSWORD

  async forgotPassword(emailOrPhone: string) {
    const user = await this.prisma.user.findFirst({
      where: {
        OR: [{ email: emailOrPhone }, { phone: emailOrPhone }],
      },
    });

    if (!user) {
      throw new BadRequestException('User not found');
    }

    const otp = this.generateOtp();

    await this.prisma.otp.create({
      data: {
        code: otp,
        email: user.email,
        userId: user.id,
        type: 'RESET',
        expiresAt: this.getOtpExpiry(),
        used: false,
        verified: false,
      },
    });

    // await this.sendOtpSms(user.phone, otp);
    await Promise.all([
      //   this.sendOtpSms(user.phone, otp),
      this.sendOtpEmail(user.email, otp, 'forgot'),
    ]);

    return {
      success: true,
      message: 'Reset OTP sent successfully',
    };
  }

  // VERIFY RESET OTP

  async verifyResetOtp(email: string, code: string) {
    const otpRecord = await this.prisma.otp.findFirst({
      where: {
        email,
        code,
        type: 'RESET',
        used: false,
        verified: false,
      },
    });

    if (!otpRecord) {
      throw new BadRequestException('Invalid OTP');
    }

    if (otpRecord.expiresAt < new Date()) {
      throw new BadRequestException('OTP expired');
    }

    await this.prisma.otp.update({
      where: { id: otpRecord.id },
      data: {
        verified: true,
        used: true,
      },
    });

    return {
      success: true,
      message: 'OTP verified. You can now reset password.',
    };
  }

  // RESET PASSWORD

  async resetPassword(email: string, newPassword: string) {
    this.assertStrongPassword(newPassword);

    const user = await this.prisma.user.findFirst({
      where: { email },
    });

    if (!user) {
      throw new BadRequestException('User not found');
    }

    const validOtp = await this.prisma.otp.findFirst({
      where: {
        email,
        type: 'RESET',
        userId: user.id,
        used: true,
        verified: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    if (!validOtp) {
      throw new BadRequestException('OTP not verified');
    }

    const hashed = await bcrypt.hash(newPassword, 10);

    await this.prisma.user.update({
      where: { id: user.id },
      data: { password: hashed },
    });

    // A password reset may follow a lost or stolen phone: drop biometric sign-in.
    await this.prisma.biometricCredential.deleteMany({
      where: { userId: user.id },
    });

    // invalidate all RESET OTPs
    await this.prisma.otp.updateMany({
      where: {
        email,
        type: 'RESET',
      },
      data: {
        used: true,
        verified: false,
      },
    });

    return {
      success: true,
      message: 'Password reset successful',
    };
  }

  async changePassword(
    userId: string,
    dto: { currentPassword: string; newPassword: string },
  ) {
    this.assertStrongPassword(dto.newPassword);

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new BadRequestException('User not found');
    }

    // ✅ check current password
    const isMatch = await bcrypt.compare(dto.currentPassword, user.password);

    if (!isMatch) {
      throw new BadRequestException('Current password is incorrect');
    }

    // ✅ prevent same password reuse
    const isSame = await bcrypt.compare(dto.newPassword, user.password);

    if (isSame) {
      throw new BadRequestException(
        'New password must be different from current password',
      );
    }

    const hashed = await bcrypt.hash(dto.newPassword, 10);

    await this.prisma.user.update({
      where: { id: userId },
      data: { password: hashed },
    });

    // Devices must re-enroll biometric sign-in after a password change.
    await this.prisma.biometricCredential.deleteMany({ where: { userId } });

    return {
      success: true,
      message: 'Password changed successfully',
    };
  }

  // OTP SMS SENDER

  private async sendOtpSms(phone: string, otp: string) {
    try {
      await axios.post('https://api.ng.termii.com/api/sms/send', {
        api_key: process.env.TERMII_API_KEY,
        to: phone,
        from: process.env.TERMII_SENDER_ID || 'VTUPAY',
        sms: `Your OTP is ${otp}. It expires in 10 minutes.`,
        type: 'plain',
        channel: 'generic',
      });
    } catch (error) {
      const err = error as AxiosError;
      console.error('Termii SMS Error:', err.response?.data || err.message);
      throw new BadRequestException('Failed to send OTP SMS');
    }
  }

  //email otp
  private async sendOtpEmail(
    email: string,
    otp: string,
    type: 'verify' | 'forgot' = 'verify',
  ) {
    const isVerify = type === 'verify';
    const subject = isVerify
      ? 'Your CrediNet verification code'
      : 'Your CrediNet password reset code';
    const html = this.buildOtpEmailHtml(otp, isVerify ? 'verify' : 'forgot');
    const logoPath = this.resolveLogoPath();
    const envelopePath = this.resolveEnvelopePath();
    const inlineAttachments: Array<{
      filename: string;
      path: string;
      cid: string;
    }> = [];
    if (logoPath) {
      inlineAttachments.push({
        filename: 'credinet-logo.png',
        path: logoPath,
        cid: 'credinet-logo',
      });
    }
    if (envelopePath) {
      inlineAttachments.push({
        filename: 'otp-envelope.png',
        path: envelopePath,
        cid: 'otp-envelope',
      });
    }

    await this.mailService.sendHtmlEmail({
      to: email,
      subject,
      html,
      text: `Your CrediNet code is ${otp}. It expires in 10 minutes.`,
      inlineAttachments,
    });
  }

  private resolveLogoPath(): string | undefined {
    const candidates = [
      join(process.cwd(), 'public/assets/images/newlogo.png'),
      join(
        process.cwd(),
        '../credinetfrontend/public/assets/images/home-2/newlogo.png',
      ),
      join(
        process.cwd(),
        'credinetfrontend/public/assets/images/home-2/newlogo.png',
      ),
      join(
        process.cwd(),
        '../credinetfrontend/public/assets/images/newlogo.png',
      ),
      join(process.cwd(), 'credinetfrontend/public/assets/images/newlogo.png'),
    ];
    return candidates.find((path) => existsSync(path));
  }

  private resolveEnvelopePath(): string | undefined {
    const candidates = [
      join(process.cwd(), 'public/assets/images/otp-envelope.png'),
      join(
        process.cwd(),
        '../credinetfrontend/public/assets/images/otp-envelope.png',
      ),
      join(
        process.cwd(),
        'credinetfrontend/public/assets/images/otp-envelope.png',
      ),
    ];
    return candidates.find((path) => existsSync(path));
  }

  private buildOtpEmailHtml(otp: string, type: 'verify' | 'forgot'): string {
    const isVerify = type === 'verify';
    const year = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Africa/Lagos',
      year: 'numeric',
    }).format(new Date());
    const intro = isVerify
      ? 'Thanks for joining CrediNet! Enter the verification code below in the app to activate your account.'
      : 'We received a request to reset your CrediNet password. Enter the code below in the app to continue.';
    const badge = isVerify ? 'EMAIL VERIFICATION' : 'PASSWORD RESET';
    const titleHtml = isVerify
      ? 'Confirm your<br /><span style="color:#E11D8F;">email address</span>'
      : 'Reset your<br /><span style="color:#E11D8F;">password</span>';
    const headerLogoImg =
      '<img src="cid:credinet-logo" width="110" height="55" alt="CrediNet" style="display:block;border:0;outline:none;text-decoration:none;width:110px;height:auto;max-width:110px;" />';
    const footerLogoImg =
      '<img src="cid:credinet-logo" width="88" height="44" alt="CrediNet" style="display:block;border:0;outline:none;text-decoration:none;width:88px;height:auto;max-width:88px;" />';
    const envelopeImg =
      '<img src="cid:otp-envelope" width="148" height="116" alt="" style="display:block;border:0;outline:none;width:148px;height:auto;" />';

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="X-UA-Compatible" content="IE=edge" />
  <title>${isVerify ? 'Confirm your email address' : 'Reset your password'}</title>
</head>
<body style="margin:0;padding:0;background-color:#F4ECFF;font-family:Arial,Helvetica,sans-serif;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">Your CrediNet code is ${otp}. It expires in 10 minutes.</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#F4ECFF" style="background-color:#F4ECFF;margin:0;padding:0;">
    <tr>
      <td align="center" style="padding:32px 12px;">
        <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" bgcolor="#FFFFFF" style="width:100%;max-width:600px;background-color:#FFFFFF;border-radius:24px;">
          <tr>
            <td style="padding:28px 36px 12px 36px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td align="left" valign="middle">${headerLogoImg}</td>
                  <td align="right" valign="middle" style="font-size:11px;line-height:16px;color:#94A3B8;font-style:italic;padding-left:12px;">
                    Smarter Payments.<br />A Brighter Future.
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:8px 36px 0 36px;">
              <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td bgcolor="#F3E8FF" style="background-color:#F3E8FF;border-radius:999px;padding:8px 14px;">
                    <span style="font-size:11px;font-weight:700;letter-spacing:1.4px;color:#A855F7;">${badge}</span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:18px 36px 0 36px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td valign="top" style="padding-right:8px;">
                    <h1 style="margin:0 0 12px 0;font-size:32px;line-height:1.2;font-weight:800;color:#1E1B4B;">
                      ${titleHtml}
                    </h1>
                    <p style="margin:0;font-size:14px;line-height:1.7;color:#64748B;">
                      ${intro}
                    </p>
                  </td>
                  <td width="160" valign="middle" align="right">${envelopeImg}</td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:24px 36px 8px 36px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#F7F5FF" style="background-color:#F7F5FF;border-radius:18px;">
                <tr>
                  <td align="center" style="padding:22px 16px 6px 16px;">
                    <p style="margin:0;font-size:11px;font-weight:700;letter-spacing:1.8px;text-transform:uppercase;color:#94A3B8;">Verification code</p>
                  </td>
                </tr>
                <tr>
                  <td align="center" style="padding:8px 16px 4px 16px;">
                    <p style="margin:0;font-size:36px;line-height:1.1;font-weight:800;letter-spacing:6px;color:#111827;font-family:Arial,Helvetica,sans-serif;">
                      ${otp}
                    </p>
                  </td>
                </tr>
                <tr>
                  <td align="center" style="padding:6px 16px 22px 16px;">
                    <p style="margin:0;font-size:13px;color:#64748B;">This code is valid for <strong style="color:#111827;">10 minutes</strong> only.</p>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:12px 36px 8px 36px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#F5F3FF" style="background-color:#F5F3FF;border-radius:16px;">
                <tr>
                  <td width="56" valign="middle" align="center" style="padding:18px 8px 18px 16px;">
                    <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                      <tr>
                        <td width="40" height="40" align="center" valign="middle" bgcolor="#EDE9FE" style="background-color:#EDE9FE;border-radius:20px;font-size:18px;color:#7C3AED;font-weight:800;">✓</td>
                      </tr>
                    </table>
                  </td>
                  <td valign="middle" style="padding:18px 20px 18px 8px;border-left:2px solid #DDD6FE;">
                    <p style="margin:0 0 4px 0;font-size:15px;font-weight:800;color:#1E1B4B;">For your security</p>
                    <p style="margin:0;font-size:13px;line-height:1.6;color:#64748B;">Never share this code with anyone. Our team will never ask for your OTP.</p>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:16px 36px 8px 36px;">
              <div style="border-top:1px solid #EDE9FE;line-height:0;font-size:0;">&nbsp;</div>
            </td>
          </tr>
          <tr>
            <td style="padding:4px 36px 28px 36px;">
              ${footerLogoImg}
              <p style="margin:10px 0 0 0;font-size:11px;color:#94A3B8;">© ${year} CrediNet. All rights reserved.</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
  }

  // HELPERS

  private generateOtp(): string {
    return Math.floor(100000 + Math.random() * 900000).toString();
  }

  private assertStrongPassword(password: string) {
    if (!password || password.length < 12) {
      throw new BadRequestException('Password must be at least 12 characters');
    }

    if (
      !/[A-Za-z]/.test(password) ||
      !/[0-9]/.test(password) ||
      !/[^A-Za-z0-9]/.test(password)
    ) {
      throw new BadRequestException(
        'Password must include letters, numbers & symbols',
      );
    }
  }

  private getOtpExpiry(): Date {
    return new Date(Date.now() + 10 * 60 * 1000);
  }

  async resendOtp(email: string) {
    const user = await this.prisma.user.findFirst({
      where: { email },
    });

    if (!user) {
      throw new BadRequestException('User not found');
    }

    if (user.isVerified) {
      throw new BadRequestException('Account is already verified');
    }

    const lastOtp = await this.prisma.otp.findFirst({
      where: {
        email,
        type: 'REGISTER',
      },
      orderBy: {
        createdAt: 'desc',
      },
    });

    if (lastOtp) {
      const diff = Date.now() - new Date(lastOtp.createdAt).getTime();
      const twoMinutes = 2 * 60 * 1000;

      if (diff < twoMinutes) {
        const remaining = Math.ceil((twoMinutes - diff) / 1000);

        throw new BadRequestException(
          `Please wait ${remaining}s before requesting another OTP`,
        );
      }
    }

    const otp = this.generateOtp();

    await this.prisma.otp.create({
      data: {
        code: otp,
        email: user.email,
        phone: user.phone,
        userId: user.id,
        type: 'REGISTER',
        expiresAt: this.getOtpExpiry(),
        used: false,
        verified: false,
      },
    });

    await this.sendOtpEmail(user.email, otp);

    return {
      success: true,
      message: 'OTP resent successfully',
    };
  }

  async resendResetOtp(email: string) {
    const user = await this.prisma.user.findFirst({
      where: { email },
    });

    if (!user) {
      throw new BadRequestException('User not found');
    }

    // ✅ get last OTP
    const lastOtp = await this.prisma.otp.findFirst({
      where: {
        email,
        type: 'RESET',
      },
      orderBy: {
        createdAt: 'desc',
      },
    });

    // ✅ check 2 minutes restriction
    if (lastOtp) {
      const diff = Date.now() - new Date(lastOtp.createdAt).getTime();
      const twoMinutes = 2 * 60 * 1000;

      if (diff < twoMinutes) {
        const remaining = Math.ceil((twoMinutes - diff) / 1000);

        throw new BadRequestException(
          `Please wait ${remaining}s before requesting another OTP`,
        );
      }
    }

    const otp = this.generateOtp();

    await this.prisma.otp.create({
      data: {
        code: otp,
        email: user.email,
        userId: user.id,
        type: 'RESET',
        expiresAt: this.getOtpExpiry(),
        used: false,
        verified: false,
      },
    });

    await this.sendOtpEmail(user.email, otp, 'forgot');

    return {
      success: true,
      message: 'OTP resent successfully',
    };
  }

  async refresh(token?: string) {
    if (!token?.trim()) {
      throw new UnauthorizedException('Refresh token is required');
    }

    let payload: { userId?: string; type?: string };

    try {
      payload = this.jwt.verify(token.trim());
    } catch {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    if (payload.type && payload.type !== 'refresh') {
      throw new UnauthorizedException('Invalid refresh token');
    }

    if (!payload.userId) {
      throw new UnauthorizedException('Invalid refresh token payload');
    }

    const user = await this.prisma.user.findUnique({
      where: { id: payload.userId },
    });

    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    this.assertAccountActive(user.status);

    const tokens = this.createAuthTokenPair(user);

    return {
      success: true,
      message: 'Token refreshed successfully',
      ...tokens,
    };
  }
}

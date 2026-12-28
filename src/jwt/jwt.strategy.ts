import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { Request } from 'express';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from 'src/prisma/prisma.service';
import { JWT_DEFAULT_SECRET } from 'src/auth/auth-tokens.constants';
import { UserStatus } from '@prisma/client';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    private prisma: PrismaService,
    private configService: ConfigService,
  ) {
    super({
      jwtFromRequest: (req: Request) => {
        // 1. Try Authorization header first (explicit client token)
        let token = ExtractJwt.fromAuthHeaderAsBearerToken()(req);

        // 2. Fallback to cookie
        if (!token && req?.cookies?.accessToken) {
          token = req.cookies.accessToken;
        }

        return token;
      },
      ignoreExpiration: false,
      secretOrKey:
        configService.get<string>('JWT_SECRET') || JWT_DEFAULT_SECRET,
    });
  }

  async validate(payload: {
    userId?: string;
    sub?: string;
    id?: string;
    type?: string;
  }) {
    const userId = payload?.userId || payload?.sub || payload?.id;

    if (!userId) {
      throw new UnauthorizedException('Invalid token payload');
    }

    if (payload.type === 'refresh') {
      throw new UnauthorizedException(
        'Refresh token cannot be used for API access',
      );
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        phone: true,
        role: true,
        status: true,
        profileImage: true,
      },
    });

    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    if (user.status === UserStatus.SUSPENDED) {
      throw new UnauthorizedException('Your account is suspended by admin');
    }

    if (user.status === UserStatus.RESTRICTED) {
      throw new UnauthorizedException('Your account is restricted by admin');
    }

    return user;
  }
}

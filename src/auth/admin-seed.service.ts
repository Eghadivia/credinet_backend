import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import * as bcrypt from 'bcrypt';
import { UserRole } from '@prisma/client';

@Injectable()
export class AdminSeedService implements OnModuleInit {
  private readonly logger = new Logger(AdminSeedService.name);

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit() {
    await this.upsertAdminUsers();
  }

  private async upsertAdminUsers() {
    // NOTE: These are intentionally fixed credentials per requirements.
    // Emails are lowercase so they match frontend normalizeEmail() on login.
    const users = [
      {
        email: 'admin@yopmail.com',
        password: 'Admin@123#',
        role: UserRole.ADMIN,
        firstName: 'Admin',
        lastName: 'User',
        phone: '09000000001',
      },
      {
        email: 'superadmin@yopmail.com',
        password: 'super@123#',
        role: UserRole.SUPER_ADMIN,
        firstName: 'Super',
        lastName: 'Admin',
        phone: '09000000002',
      },
    ] as const;

    for (const u of users) {
      const hashed = await bcrypt.hash(u.password, 10);

      // Migrate older mixed-case seed emails (e.g. superAdmin@...) to lowercase.
      const existingByCase = await this.prisma.user.findFirst({
        where: {
          email: { equals: u.email, mode: 'insensitive' },
        },
      });

      if (existingByCase && existingByCase.email !== u.email) {
        await this.prisma.user.update({
          where: { id: existingByCase.id },
          data: {
            email: u.email,
            password: hashed,
            role: u.role,
            isVerified: true,
            status: 'ACTIVE',
          },
        });
        continue;
      }

      await this.prisma.user.upsert({
        where: { email: u.email },
        create: {
          email: u.email,
          password: hashed,
          role: u.role,
          firstName: u.firstName,
          lastName: u.lastName,
          phone: u.phone,
          isVerified: true,
          termsAccepted: true,
          status: 'ACTIVE',
        },
        update: {
          password: hashed,
          role: u.role,
          isVerified: true,
          status: 'ACTIVE',
        },
      });
    }

    this.logger.log('Admin users ensured in DB');
  }
}

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AdminInvitationStatus,
  Prisma,
  UserRole,
  UserStatus,
} from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { existsSync } from 'fs';
import { join } from 'path';
import { MailService } from 'src/mail/mail.service';
import { AuthService } from 'src/auth/auth.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { formatLagosDateTime } from 'src/time/lagos-time';
import {
  adminRoleLabel,
  INVITABLE_ADMIN_ROLES,
  STAFF_ROLES,
} from './admin-roles';
import {
  createInvitationToken,
  DEFAULT_INVITATION_HOURS,
  effectiveInvitationStatus,
  hashInvitationToken,
  invitationExpiry,
  splitPersonName,
} from './admin-invitation.util';
import { AcceptAdminInvitationDto } from './dto/accept-admin-invitation.dto';
import { CreateAdminInvitationDto } from './dto/create-admin-invitation.dto';

const invitationPublicSelect = {
  id: true,
  name: true,
  email: true,
  role: true,
  invitedById: true,
  expiresAt: true,
  status: true,
  acceptedAt: true,
  createdAt: true,
  updatedAt: true,
  invitedBy: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
    },
  },
} satisfies Prisma.AdminInvitationSelect;

type InvitationRecord = Prisma.AdminInvitationGetPayload<{
  select: typeof invitationPublicSelect;
}>;

@Injectable()
export class AdminInvitationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly auth: AuthService,
  ) {}

  async create(actorId: string, dto: CreateAdminInvitationDto) {
    await this.assertSuperAdmin(actorId);
    const email = this.normalizeEmail(dto.email);
    const role = dto.role;
    if (!INVITABLE_ADMIN_ROLES.includes(role)) {
      throw new BadRequestException(
        'Only CrediNet Admin and Executive Admin can be invited',
      );
    }

    const existingUser = await this.prisma.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
      select: { id: true, role: true },
    });
    if (
      existingUser &&
      existingUser.id !== actorId &&
      (existingUser.role === UserRole.CREDINET_ADMIN ||
        existingUser.role === UserRole.EXEC_ADMIN)
    ) {
      await this.deleteInvitedAdminAccount(existingUser.id);
    } else if (existingUser && STAFF_ROLES.includes(existingUser.role)) {
      throw new ConflictException(
        'An admin account already exists for this email',
      );
    }

    await this.expireStalePending(email);
    const active = await this.prisma.adminInvitation.findFirst({
      where: {
        email,
        status: AdminInvitationStatus.PENDING,
        expiresAt: { gt: new Date() },
      },
      select: { id: true },
    });
    if (active) {
      throw new ConflictException(
        'An active invitation already exists for this email',
      );
    }

    const rawToken = createInvitationToken();
    const hours = dto.expiresInHours ?? DEFAULT_INVITATION_HOURS;
    const created = await this.prisma.adminInvitation.create({
      data: {
        name: this.invitationName(dto),
        email,
        role,
        tokenHash: hashInvitationToken(rawToken),
        invitedById: actorId,
        expiresAt: invitationExpiry(hours),
        status: AdminInvitationStatus.PENDING,
      },
      select: invitationPublicSelect,
    });

    try {
      await this.sendInvitationEmail(created, rawToken);
    } catch (error) {
      await this.prisma.adminInvitation.delete({ where: { id: created.id } });
      throw error;
    }

    return {
      message: 'Invitation sent',
      invitation: this.toPublic(created),
    };
  }

  async list(actorId: string) {
    await this.assertSuperAdmin(actorId);
    await this.prisma.adminInvitation.updateMany({
      where: {
        status: AdminInvitationStatus.PENDING,
        expiresAt: { lte: new Date() },
      },
      data: { status: AdminInvitationStatus.EXPIRED },
    });
    const rows = await this.prisma.adminInvitation.findMany({
      orderBy: { createdAt: 'desc' },
      select: invitationPublicSelect,
    });
    return { items: rows.map((row) => this.toPublic(row)) };
  }

  async resend(actorId: string, id: string) {
    await this.assertSuperAdmin(actorId);
    const invitation = await this.requireInvitation(id);
    const status = effectiveInvitationStatus(invitation);
    if (
      status === AdminInvitationStatus.ACCEPTED ||
      status === AdminInvitationStatus.REVOKED
    ) {
      throw new BadRequestException(
        'Only pending or expired invitations can be resent',
      );
    }

    const rawToken = createInvitationToken();
    const updated = await this.prisma.adminInvitation.update({
      where: { id },
      data: {
        tokenHash: hashInvitationToken(rawToken),
        status: AdminInvitationStatus.PENDING,
        expiresAt: invitationExpiry(DEFAULT_INVITATION_HOURS),
        acceptedAt: null,
      },
      select: invitationPublicSelect,
    });
    await this.sendInvitationEmail(updated, rawToken);
    return {
      message: 'Invitation resent',
      invitation: this.toPublic(updated),
    };
  }

  async remove(actorId: string, id: string) {
    await this.assertSuperAdmin(actorId);
    const invitation = await this.requireInvitation(id);
    const account = await this.prisma.user.findFirst({
      where: { email: { equals: invitation.email, mode: 'insensitive' } },
      select: { id: true, role: true },
    });
    await this.prisma.adminInvitation.delete({ where: { id } });
    if (
      account &&
      account.id !== actorId &&
      (account.role === UserRole.CREDINET_ADMIN ||
        account.role === UserRole.EXEC_ADMIN)
    ) {
      await this.deleteInvitedAdminAccount(account.id);
    }
    return { message: 'Invitation deleted' };
  }

  async revoke(actorId: string, id: string) {
    await this.assertSuperAdmin(actorId);
    const invitation = await this.requireInvitation(id);
    const status = effectiveInvitationStatus(invitation);
    if (status === AdminInvitationStatus.ACCEPTED) {
      throw new BadRequestException('An accepted invitation cannot be revoked');
    }
    if (status === AdminInvitationStatus.REVOKED) {
      throw new BadRequestException('This invitation is already revoked');
    }
    const updated = await this.prisma.adminInvitation.update({
      where: { id },
      data: { status: AdminInvitationStatus.REVOKED },
      select: invitationPublicSelect,
    });
    return { invitation: this.toPublic(updated) };
  }

  async accept(token: string, dto: AcceptAdminInvitationDto) {
    this.assertPassword(dto);
    const tokenHash = hashInvitationToken(token.trim());
    const current = await this.prisma.adminInvitation.findUnique({
      where: { tokenHash },
    });
    if (!current) {
      throw new NotFoundException('Invitation not found');
    }
    await this.assertInvitationAcceptable(current);

    const activated = await this.prisma.$transaction(async (tx) => {
      const invitation = await tx.adminInvitation.findUnique({
        where: { tokenHash },
      });
      if (!invitation) {
        throw new NotFoundException('Invitation not found');
      }
      await this.assertInvitationAcceptable(invitation, tx);

      const existing = await tx.user.findFirst({
        where: { email: { equals: invitation.email, mode: 'insensitive' } },
      });
      if (
        existing &&
        STAFF_ROLES.includes(existing.role) &&
        existing.isVerified
      ) {
        throw new ConflictException(
          'An admin account already exists for this email',
        );
      }

      const password = await bcrypt.hash(dto.password, 10);
      const names = splitPersonName(invitation.name);
      const phone = dto.phone?.trim() || this.placeholderPhone(invitation.email);
      let user: { id: string; email: string; role: UserRole };
      if (existing) {
        if (dto.phone?.trim()) {
          await this.assertPhoneAvailable(tx, dto.phone.trim(), existing.id);
        }
        user = await tx.user.update({
          where: { id: existing.id },
          data: {
            firstName: names.firstName,
            lastName: names.lastName,
            role: invitation.role,
            password,
            isVerified: false,
            status: UserStatus.ACTIVE,
            termsAccepted: true,
            ...(dto.phone?.trim() ? { phone: dto.phone.trim() } : {}),
          },
          select: { id: true, email: true, role: true },
        });
      } else {
        await this.assertPhoneAvailable(tx, phone);
        user = await tx.user.create({
          data: {
            firstName: names.firstName,
            lastName: names.lastName,
            email: invitation.email,
            phone,
            password,
            role: invitation.role,
            isVerified: false,
            status: UserStatus.ACTIVE,
            termsAccepted: true,
          },
          select: { id: true, email: true, role: true },
        });
      }

      return user;
    });

    try {
      await this.auth.issueAdminInviteOtp(activated.id, activated.email);
    } catch (error) {
      throw error;
    }

    const accepted = await this.prisma.adminInvitation.updateMany({
      where: {
        tokenHash,
        status: AdminInvitationStatus.PENDING,
        expiresAt: { gt: new Date() },
      },
      data: {
        status: AdminInvitationStatus.ACCEPTED,
        acceptedAt: new Date(),
      },
    });
    if (accepted.count !== 1) {
      throw new BadRequestException('This invitation has already been accepted');
    }

    return {
      message: 'Verification code sent',
      email: activated.email,
      role: activated.role,
    };
  }

  async preview(token: string) {
    const tokenHash = hashInvitationToken(token.trim());
    const invitation = await this.prisma.adminInvitation.findUnique({
      where: { tokenHash },
    });
    if (!invitation) {
      throw new NotFoundException('Invitation not found');
    }
    await this.assertInvitationAcceptable(invitation);
    return {
      name: invitation.name,
      email: invitation.email,
      role: invitation.role,
      expiresAt: invitation.expiresAt,
    };
  }

  private async assertInvitationAcceptable(
    invitation: {
      id: string;
      email: string;
      role: UserRole;
      status: AdminInvitationStatus;
      expiresAt: Date;
    },
    tx?: Prisma.TransactionClient,
  ) {
    const status = effectiveInvitationStatus(invitation);
    const db = tx ?? this.prisma;
    if (status === AdminInvitationStatus.EXPIRED) {
      if (invitation.status === AdminInvitationStatus.PENDING) {
        await db.adminInvitation.update({
          where: { id: invitation.id },
          data: { status: AdminInvitationStatus.EXPIRED },
        });
      }
      throw new BadRequestException('This invitation has expired');
    }
    if (status === AdminInvitationStatus.REVOKED) {
      throw new BadRequestException('This invitation has been revoked');
    }
    if (status === AdminInvitationStatus.ACCEPTED) {
      throw new BadRequestException(
        'This invitation has already been accepted',
      );
    }
    if (
      !INVITABLE_ADMIN_ROLES.includes(
        invitation.role as (typeof INVITABLE_ADMIN_ROLES)[number],
      )
    ) {
      throw new BadRequestException('This invitation role cannot be accepted');
    }
    if (!this.isEmail(invitation.email)) {
      throw new BadRequestException('Invitation email is invalid');
    }
  }

  private async deleteInvitedAdminAccount(userId: string) {
    await this.prisma.$transaction(async (tx) => {
      await tx.otp.deleteMany({ where: { userId } });
      await tx.transaction.deleteMany({ where: { userId } });
      await tx.supportTicket.deleteMany({ where: { userId } });
      await tx.user.delete({ where: { id: userId } });
    });
  }

  private invitationName(dto: CreateAdminInvitationDto) {
    const name = `${dto.firstName.trim()} ${dto.lastName.trim()}`
      .replace(/\s+/g, ' ')
      .trim();
    if (name.length < 2) {
      throw new BadRequestException('Enter a first and last name');
    }
    return name;
  }

  private async assertSuperAdmin(actorId: string) {
    const actor = await this.prisma.user.findUnique({
      where: { id: actorId },
      select: { role: true },
    });
    if (!actor || actor.role !== UserRole.SUPER_ADMIN) {
      throw new ForbiddenException(
        'Only a super admin can manage admin invitations',
      );
    }
  }

  private async expireStalePending(email: string) {
    await this.prisma.adminInvitation.updateMany({
      where: {
        email,
        status: AdminInvitationStatus.PENDING,
        expiresAt: { lte: new Date() },
      },
      data: { status: AdminInvitationStatus.EXPIRED },
    });
  }

  private async requireInvitation(id: string) {
    const invitation = await this.prisma.adminInvitation.findUnique({
      where: { id },
      select: invitationPublicSelect,
    });
    if (!invitation) {
      throw new NotFoundException('Invitation not found');
    }
    return invitation;
  }

  private placeholderPhone(email: string) {
    const digest = hashInvitationToken(email).replace(/\D/g, '');
    const digits = `${digest}8472916350`.slice(0, 9);
    return `09${digits}`;
  }

  private async assertPhoneAvailable(
    tx: Prisma.TransactionClient,
    phone: string,
    exceptUserId?: string,
  ) {
    const taken = await tx.user.findFirst({
      where: { phone },
      select: { id: true },
    });
    if (taken && taken.id !== exceptUserId) {
      throw new BadRequestException('Phone number is already in use');
    }
  }

  private assertPassword(dto: AcceptAdminInvitationDto) {
    if (!dto.termsAccepted) {
      throw new BadRequestException('You must accept terms & conditions');
    }
    if (dto.password !== dto.confirmPassword) {
      throw new BadRequestException('Passwords do not match');
    }
    if (!dto.password || dto.password.length < 12) {
      throw new BadRequestException('Password must be at least 12 characters');
    }
    if (
      !/[A-Za-z]/.test(dto.password) ||
      !/[0-9]/.test(dto.password) ||
      !/[^A-Za-z0-9]/.test(dto.password)
    ) {
      throw new BadRequestException(
        'Password must include letters, numbers & symbols',
      );
    }
  }

  private normalizeEmail(email: string) {
    const normalized = email.trim().toLowerCase();
    if (!this.isEmail(normalized)) {
      throw new BadRequestException('Invitation email is invalid');
    }
    return normalized;
  }

  private isEmail(email: string) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  }

  private toPublic(invitation: InvitationRecord) {
    return {
      id: invitation.id,
      name: invitation.name,
      email: invitation.email,
      role: invitation.role,
      status: effectiveInvitationStatus(invitation),
      invitedBy: {
        id: invitation.invitedBy.id,
        name: `${invitation.invitedBy.firstName} ${invitation.invitedBy.lastName}`.trim(),
        email: invitation.invitedBy.email,
      },
      expiresAt: invitation.expiresAt,
      acceptedAt: invitation.acceptedAt,
      createdAt: invitation.createdAt,
      updatedAt: invitation.updatedAt,
    };
  }

  private frontendBase() {
    const raw = (
      process.env.FRONTEND_URL ||
      process.env.APP_FRONTEND_URL ||
      process.env.CLIENT_URL ||
      'https://www.credinet.net'
    )
      .trim()
      .replace(/\/$/, '');
    if (!/^https?:\/\//i.test(raw)) {
      return 'https://www.credinet.net';
    }
    return raw;
  }

  private async sendInvitationEmail(
    invitation: InvitationRecord,
    rawToken: string,
  ) {
    const link = `${this.frontendBase()}/admin-invitation/${rawToken}`;
    const roleLabel = adminRoleLabel(invitation.role);
    const expires = formatLagosDateTime(invitation.expiresAt);
    const subject = `You're invited to CrediNet as ${roleLabel}`;
    const text = [
      `Hello ${invitation.name},`,
      '',
      `You have been invited to CrediNet as ${roleLabel}.`,
      'Accept the invitation from the button in this email.',
      'You will confirm your email, choose a password, and enter the verification code we send you.',
      `This invitation expires on ${expires} (Africa/Lagos).`,
    ].join('\n');
    const logoPath = this.resolveLogoPath();
    const year = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Africa/Lagos',
      year: 'numeric',
    }).format(new Date());
    const headerLogo = logoPath
      ? '<img src="cid:credinet-logo" width="148" height="48" alt="CrediNet" style="display:block;border:0;outline:none;text-decoration:none;width:148px;height:auto;max-width:160px;" />'
      : '<span style="font-size:22px;font-weight:800;color:#1E1B4B;">CrediNet</span>';
    const footerLogo = logoPath
      ? '<img src="cid:credinet-logo" width="120" height="40" alt="CrediNet" style="display:block;border:0;outline:none;text-decoration:none;width:120px;height:auto;max-width:120px;" />'
      : headerLogo;

    await this.mail.sendHtmlEmail({
      to: invitation.email,
      subject,
      text,
      failureMessage: 'Failed to send invitation email',
      inlineAttachments: logoPath
        ? [{ filename: 'credinet-logo.png', path: logoPath, cid: 'credinet-logo' }]
        : undefined,
      html: `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>CrediNet admin invitation</title>
</head>
<body style="margin:0;padding:0;background-color:#F4ECFF;font-family:Arial,Helvetica,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#F4ECFF" style="background-color:#F4ECFF;margin:0;padding:0;">
    <tr>
      <td align="center" style="padding:32px 12px;">
        <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" bgcolor="#FFFFFF" style="width:100%;max-width:600px;background-color:#FFFFFF;border-radius:24px;">
          <tr>
            <td style="padding:28px 36px 8px 36px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td align="left" valign="middle">${headerLogo}</td>
                  <td align="right" valign="middle" style="font-size:11px;line-height:16px;color:#94A3B8;font-style:italic;padding-left:12px;">
                    Smarter Payments.<br />A Brighter Future.
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:12px 36px 0 36px;">
              <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td bgcolor="#F3E8FF" style="background-color:#F3E8FF;border-radius:999px;padding:8px 14px;">
                    <span style="font-size:11px;font-weight:700;letter-spacing:1.4px;color:#A855F7;">ADMIN INVITATION</span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:18px 36px 0 36px;">
              <h1 style="margin:0 0 12px 0;font-size:30px;line-height:1.2;font-weight:800;color:#1E1B4B;">You're invited to<br /><span style="color:#E11D8F;">CrediNet</span></h1>
              <p style="margin:0 0 8px 0;font-size:15px;line-height:1.7;color:#334155;">Hello ${this.escapeHtml(invitation.name)},</p>
              <p style="margin:0;font-size:15px;line-height:1.7;color:#64748B;">You have been invited to join CrediNet as <strong style="color:#1E1B4B;">${this.escapeHtml(roleLabel)}</strong>. Accept the invitation, choose a password, then enter the verification code we email you.</p>
            </td>
          </tr>
          <tr>
            <td align="center" style="padding:28px 36px 8px 36px;">
              <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td align="center" bgcolor="#7C3AED" style="background-color:#7C3AED;border-radius:999px;">
                    <a href="${link}" style="display:inline-block;padding:14px 28px;font-size:15px;font-weight:700;color:#FFFFFF;text-decoration:none;">Accept invitation</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:8px 36px 0 36px;">
              <p style="margin:0;font-size:13px;line-height:1.6;color:#64748B;">This invitation expires on <strong style="color:#111827;">${this.escapeHtml(expires)}</strong> (Africa/Lagos).</p>
            </td>
          </tr>
          <tr>
            <td style="padding:16px 36px 28px 36px;">
              <div style="border-top:1px solid #EDE9FE;line-height:0;font-size:0;margin:0 0 18px 0;">&nbsp;</div>
              ${footerLogo}
              <p style="margin:10px 0 0 0;font-size:11px;color:#94A3B8;">© ${year} CrediNet. All rights reserved.</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`,
    });
  }

  private resolveLogoPath() {
    const candidates = [
      join(process.cwd(), 'public/assets/images/newlogo.png'),
      join(process.cwd(), '../credinetfrontend/public/assets/images/home-2/newlogo.png'),
      join(process.cwd(), 'credinetfrontend/public/assets/images/home-2/newlogo.png'),
      join(process.cwd(), '../credinetfrontend/public/logo.png'),
      join(process.cwd(), 'credinetfrontend/public/logo.png'),
    ];
    return candidates.find((path) => existsSync(path));
  }

  private escapeHtml(value: string) {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
}

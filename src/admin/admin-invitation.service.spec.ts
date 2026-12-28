/* eslint-disable @typescript-eslint/require-await */
import { ValidationPipe } from '@nestjs/common';
import { AdminInvitationStatus, UserRole, UserStatus } from '@prisma/client';
import { AdminInvitationService } from './admin-invitation.service';
import { hashInvitationToken } from './admin-invitation.util';
import { AcceptAdminInvitationDto } from './dto/accept-admin-invitation.dto';
import { CreateAdminInvitationDto } from './dto/create-admin-invitation.dto';

type UserRow = {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  password: string;
  role: UserRole;
  status: UserStatus;
  isVerified: boolean;
  termsAccepted: boolean;
};

type InviteRow = {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  tokenHash: string;
  invitedById: string;
  expiresAt: Date;
  status: AdminInvitationStatus;
  acceptedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

const acceptBody = {
  password: 'StrongPass1!x',
  confirmPassword: 'StrongPass1!x',
  phone: '08030000001',
  termsAccepted: true,
};

function createHarness() {
  const users: UserRow[] = [
    {
      id: 'super-1',
      firstName: 'Super',
      lastName: 'Admin',
      email: 'super@credinet.test',
      phone: '08010000001',
      password: 'hashed',
      role: UserRole.SUPER_ADMIN,
      status: UserStatus.ACTIVE,
      isVerified: true,
      termsAccepted: true,
    },
    {
      id: 'credinet-1',
      firstName: 'Credi',
      lastName: 'Admin',
      email: 'credinet@credinet.test',
      phone: '08010000002',
      password: 'hashed',
      role: UserRole.CREDINET_ADMIN,
      status: UserStatus.ACTIVE,
      isVerified: true,
      termsAccepted: true,
    },
    {
      id: 'exec-1',
      firstName: 'Exec',
      lastName: 'Admin',
      email: 'exec@credinet.test',
      phone: '08010000003',
      password: 'hashed',
      role: UserRole.EXEC_ADMIN,
      status: UserStatus.ACTIVE,
      isVerified: true,
      termsAccepted: true,
    },
  ];
  const invitations: InviteRow[] = [];
  let userSeq = 1;
  let inviteSeq = 1;
  const sent: Array<{ to: string; html: string; text?: string }> = [];

  const withInviter = (row: InviteRow) => {
    const invitedBy = users.find((user) => user.id === row.invitedById);
    return {
      ...row,
      invitedBy: invitedBy
        ? {
            id: invitedBy.id,
            firstName: invitedBy.firstName,
            lastName: invitedBy.lastName,
            email: invitedBy.email,
          }
        : {
            id: row.invitedById,
            firstName: 'Unknown',
            lastName: 'Admin',
            email: 'unknown@credinet.test',
          },
    };
  };

  const matchesEmail = (rowEmail: string, whereEmail: any) => {
    if (!whereEmail) {
      return true;
    }
    if (typeof whereEmail === 'string') {
      return rowEmail.toLowerCase() === whereEmail.toLowerCase();
    }
    if (whereEmail.equals) {
      return rowEmail.toLowerCase() === String(whereEmail.equals).toLowerCase();
    }
    if (whereEmail.in) {
      return whereEmail.in.some(
        (email: string) => email.toLowerCase() === rowEmail.toLowerCase(),
      );
    }
    return true;
  };

  const invitationMatches = (row: InviteRow, where: any = {}) => {
    if (where.id && row.id !== where.id) {
      return false;
    }
    if (where.tokenHash && row.tokenHash !== where.tokenHash) {
      return false;
    }
    if (where.email && !matchesEmail(row.email, where.email)) {
      return false;
    }
    if (where.status && row.status !== where.status) {
      return false;
    }
    if (where.expiresAt?.gt && !(row.expiresAt > where.expiresAt.gt)) {
      return false;
    }
    if (where.expiresAt?.lte && !(row.expiresAt <= where.expiresAt.lte)) {
      return false;
    }
    return true;
  };

  const prisma = {
    user: {
      findUnique: async ({ where }: any) =>
        users.find((user) => user.id === where.id) ?? null,
      findFirst: async ({ where }: any) =>
        users.find((user) => {
          if (where.phone && user.phone !== where.phone) {
            return false;
          }
          if (where.email && !matchesEmail(user.email, where.email)) {
            return false;
          }
          if (where.OR) {
            return where.OR.some((clause: any) => {
              if (clause.phone) {
                return user.phone === clause.phone;
              }
              if (clause.email) {
                return matchesEmail(user.email, clause.email);
              }
              return false;
            });
          }
          return true;
        }) ?? null,
      create: async ({ data, select }: any) => {
        const row: UserRow = {
          id: `user-${userSeq++}`,
          status: UserStatus.ACTIVE,
          isVerified: false,
          termsAccepted: false,
          ...data,
        };
        users.push(row);
        return select ? { id: row.id, email: row.email, role: row.role } : row;
      },
      update: async ({ where, data, select }: any) => {
        const row = users.find((user) => user.id === where.id);
        if (!row) {
          throw new Error('missing user');
        }
        Object.assign(row, data);
        return select ? { id: row.id, email: row.email, role: row.role } : row;
      },
      delete: async ({ where }: any) => {
        const index = users.findIndex((user) => user.id === where.id);
        if (index >= 0) {
          users.splice(index, 1);
        }
      },
    },
    otp: { deleteMany: async () => ({ count: 0 }) },
    transaction: { deleteMany: async () => ({ count: 0 }) },
    supportTicket: { deleteMany: async () => ({ count: 0 }) },
    adminInvitation: {
      findUnique: async ({ where }: any) => {
        const row = invitations.find((invite) =>
          invitationMatches(invite, where),
        );
        return row ? withInviter(row) : null;
      },
      findFirst: async ({ where }: any) => {
        const row = invitations.find((invite) =>
          invitationMatches(invite, where),
        );
        return row ? withInviter(row) : null;
      },
      findMany: async ({ where }: any = {}) =>
        invitations
          .filter((invite) => invitationMatches(invite, where))
          .map(withInviter),
      create: async ({ data }: any) => {
        const row: InviteRow = {
          id: `invite-${inviteSeq++}`,
          acceptedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          status: AdminInvitationStatus.PENDING,
          ...data,
        };
        invitations.push(row);
        return withInviter(row);
      },
      update: async ({ where, data }: any) => {
        const row = invitations.find((invite) => invite.id === where.id);
        if (!row) {
          throw new Error('missing invitation');
        }
        Object.assign(row, data, { updatedAt: new Date() });
        return withInviter(row);
      },
      updateMany: async ({ where, data }: any) => {
        const matched = invitations.filter((invite) =>
          invitationMatches(invite, where),
        );
        for (const row of matched) {
          Object.assign(row, data, { updatedAt: new Date() });
        }
        return { count: matched.length };
      },
      delete: async ({ where }: any) => {
        const index = invitations.findIndex((invite) => invite.id === where.id);
        if (index >= 0) {
          invitations.splice(index, 1);
        }
      },
    },
    $transaction: async (callback: (tx: any) => Promise<unknown>) =>
      callback(prisma),
  };

  const mail = {
    sendHtmlEmail: jest.fn(
      async (options: { to: string; html: string; text?: string }) => {
        sent.push(options);
      },
    ),
  };

  const auth = { issueAdminInviteOtp: jest.fn(async () => undefined) };
  const service = new AdminInvitationService(
    prisma as never,
    mail as never,
    auth as never,
  );
  return { service, users, invitations, sent, mail };
}

function tokenFromEmail(sent: Array<{ html: string }>) {
  const match = sent.at(-1)?.html.match(/admin-invitation\/([a-f0-9]+)/);
  if (!match) {
    throw new Error('invitation link missing');
  }
  return match[1];
}

describe('AdminInvitationService', () => {
  it('lets a super admin invite a CrediNet Admin', async () => {
    const { service, invitations, sent } = createHarness();
    const result = await service.create('super-1', {
      firstName: 'John',
      lastName: 'Doe',
      email: 'john@example.com',
      role: UserRole.CREDINET_ADMIN,
      expiresInHours: 48,
    });

    expect(result.invitation.role).toBe(UserRole.CREDINET_ADMIN);
    expect(result.invitation.status).toBe(AdminInvitationStatus.PENDING);
    expect(result.invitation).not.toHaveProperty('tokenHash');
    expect(JSON.stringify(result)).not.toContain(invitations[0].tokenHash);
    expect(sent[0].html).toContain('CrediNet');
    expect(sent[0].html).toContain('John Doe');
    expect(sent[0].html).toContain('CrediNet Admin');
    expect(tokenFromEmail(sent)).toHaveLength(64);
    expect(invitations[0].tokenHash).toBe(
      hashInvitationToken(tokenFromEmail(sent)),
    );
  });

  it('lets a super admin invite an Executive Admin', async () => {
    const { service } = createHarness();
    const result = await service.create('super-1', {
      firstName: 'Jane',
      lastName: 'Doe',
      email: 'jane@example.com',
      role: UserRole.EXEC_ADMIN,
    });
    expect(result.invitation.role).toBe(UserRole.EXEC_ADMIN);
  });

  it('rejects an invitation for Super Admin', async () => {
    const { service } = createHarness();
    await expect(
      service.create('super-1', {
        firstName: 'Other',
        lastName: 'Super',
        email: 'other@example.com',
        role: UserRole.SUPER_ADMIN,
      } as unknown as CreateAdminInvitationDto),
    ).rejects.toThrow('Only CrediNet Admin and Executive Admin can be invited');
  });

  it('forbids a CrediNet Admin from creating invitations', async () => {
    const { service } = createHarness();
    await expect(
      service.create('credinet-1', {
        firstName: 'John',
        lastName: 'Doe',
        email: 'john@example.com',
        role: UserRole.CREDINET_ADMIN,
      }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('forbids an Executive Admin from creating invitations', async () => {
    const { service } = createHarness();
    await expect(
      service.create('exec-1', {
        firstName: 'John',
        lastName: 'Doe',
        email: 'john@example.com',
        role: UserRole.EXEC_ADMIN,
      }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('rejects an expired invitation', async () => {
    const { service, invitations } = createHarness();
    await service.create('super-1', {
      firstName: 'John',
      lastName: 'Doe',
      email: 'john@example.com',
      role: UserRole.CREDINET_ADMIN,
    });
    invitations[0].expiresAt = new Date(Date.now() - 60_000);
    const token = 'expired-token';
    invitations[0].tokenHash = hashInvitationToken(token);

    await expect(service.accept(token, acceptBody)).rejects.toThrow(
      'This invitation has expired',
    );
    expect(invitations[0].status).toBe(AdminInvitationStatus.EXPIRED);
  });

  it('rejects a revoked invitation', async () => {
    const { service, invitations } = createHarness();
    const created = await service.create('super-1', {
      firstName: 'John',
      lastName: 'Doe',
      email: 'john@example.com',
      role: UserRole.EXEC_ADMIN,
    });
    await service.revoke('super-1', created.invitation.id);
    const token = 'revoked-token';
    invitations[0].tokenHash = hashInvitationToken(token);

    await expect(service.accept(token, acceptBody)).rejects.toThrow(
      'This invitation has been revoked',
    );
  });

  it('rejects a reused invitation and assigns the invited role once', async () => {
    const { service, sent, users } = createHarness();
    await service.create('super-1', {
      firstName: 'John',
      lastName: 'Doe',
      email: 'john@example.com',
      role: UserRole.CREDINET_ADMIN,
    });
    const token = tokenFromEmail(sent);

    const accepted = await service.accept(token, acceptBody);
    expect(accepted.role).toBe(UserRole.CREDINET_ADMIN);
    expect(users.find((user) => user.email === 'john@example.com')?.role).toBe(
      UserRole.CREDINET_ADMIN,
    );

    await expect(
      service.accept(token, { ...acceptBody, phone: '08030000099' }),
    ).rejects.toThrow('This invitation has already been accepted');
    expect(
      users.filter((user) => user.email === 'john@example.com'),
    ).toHaveLength(1);
  });

  it('does not let the invitee choose a role during acceptance', async () => {
    const pipe = new ValidationPipe({ whitelist: true, transform: true });
    const result = (await pipe.transform(
      {
        ...acceptBody,
        role: UserRole.SUPER_ADMIN,
      },
      { type: 'body', metatype: AcceptAdminInvitationDto },
    )) as AcceptAdminInvitationDto & { role?: string };

    expect(result.role).toBeUndefined();
  });

  it('can invite the same email again after the previous admin account is cleared', async () => {
    const { service, sent, users } = createHarness();
    await service.create('super-1', {
      firstName: 'John',
      lastName: 'Doe',
      email: 'john@example.com',
      role: UserRole.CREDINET_ADMIN,
    });
    await service.accept(tokenFromEmail(sent), acceptBody);
    expect(users.some((user) => user.email === 'john@example.com')).toBe(true);

    const again = await service.create('super-1', {
      firstName: 'John',
      lastName: 'Doe',
      email: 'john@example.com',
      role: UserRole.EXEC_ADMIN,
    });
    expect(again.invitation.role).toBe(UserRole.EXEC_ADMIN);
    expect(
      users.filter((user) => user.email === 'john@example.com'),
    ).toHaveLength(0);
  });

  it('lets a super admin delete any invitation record', async () => {
    const { service, invitations } = createHarness();
    const created = await service.create('super-1', {
      firstName: 'John',
      lastName: 'Doe',
      email: 'john@example.com',
      role: UserRole.CREDINET_ADMIN,
    });
    await service.remove('super-1', created.invitation.id);
    expect(invitations).toHaveLength(0);
  });
});

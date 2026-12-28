import { ForbiddenException } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import {
  MARKUP_ADMIN_ROLES,
  OPERATIONAL_ADMIN_ROLES,
  PROFIT_ADMIN_ROLES,
} from 'src/admin/admin-roles';
import { RolesGuard } from './role.guard';

function guardFor(required: readonly string[], role?: string) {
  const reflector = {
    getAllAndOverride: () => [...required],
  };
  const context = {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({
      getRequest: () => ({ user: role ? { role } : undefined }),
    }),
  };
  return new RolesGuard(reflector as never).canActivate(context as never);
}

describe('RolesGuard admin permissions', () => {
  it('lets CrediNet Admin open operational admin routes', () => {
    expect(guardFor(OPERATIONAL_ADMIN_ROLES, UserRole.CREDINET_ADMIN)).toBe(
      true,
    );
  });

  it('forbids CrediNet Admin from profit and markup', () => {
    expect(() => guardFor(PROFIT_ADMIN_ROLES, UserRole.CREDINET_ADMIN)).toThrow(
      ForbiddenException,
    );
    expect(() => guardFor(MARKUP_ADMIN_ROLES, UserRole.CREDINET_ADMIN)).toThrow(
      ForbiddenException,
    );
  });

  it('lets Executive Admin open profit and markup', () => {
    expect(guardFor(PROFIT_ADMIN_ROLES, UserRole.EXEC_ADMIN)).toBe(true);
    expect(guardFor(MARKUP_ADMIN_ROLES, UserRole.EXEC_ADMIN)).toBe(true);
  });

  it('forbids CrediNet Admin and Executive Admin from super-admin routes', () => {
    for (const role of [UserRole.CREDINET_ADMIN, UserRole.EXEC_ADMIN]) {
      try {
        guardFor([UserRole.SUPER_ADMIN], role);
        throw new Error(`expected ${role} to be forbidden`);
      } catch (error) {
        expect(error).toBeInstanceOf(ForbiddenException);
        expect((error as ForbiddenException).getStatus()).toBe(403);
      }
    }
  });

  it('lets Super Admin open super-admin routes', () => {
    expect(guardFor([UserRole.SUPER_ADMIN], UserRole.SUPER_ADMIN)).toBe(true);
  });
});

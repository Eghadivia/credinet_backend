import { UserRole } from '@prisma/client';

/**
 * Existing ADMIN stays a legacy operational admin.
 * CREDINET_ADMIN is the same operational tier and must be listed explicitly.
 * EXEC_ADMIN also satisfies routes marked ADMIN (see RolesGuard) so profit
 * routes that include ADMIN stay available to executive admins.
 * Routes that must stay closed to CrediNet Admin omit ADMIN and list
 * EXEC_ADMIN or SUPER_ADMIN directly.
 */
export const OPERATIONAL_ADMIN_ROLES = [
  UserRole.ADMIN,
  UserRole.CREDINET_ADMIN,
  UserRole.EXEC_ADMIN,
  UserRole.SUPER_ADMIN,
] as const;

export const PROFIT_ADMIN_ROLES = [
  UserRole.ADMIN,
  UserRole.EXEC_ADMIN,
  UserRole.SUPER_ADMIN,
] as const;

export const MARKUP_ADMIN_ROLES = [
  UserRole.EXEC_ADMIN,
  UserRole.SUPER_ADMIN,
] as const;

export const INVITABLE_ADMIN_ROLES = [
  UserRole.CREDINET_ADMIN,
  UserRole.EXEC_ADMIN,
] as const;

export const STAFF_ROLES: UserRole[] = [
  UserRole.ADMIN,
  UserRole.CREDINET_ADMIN,
  UserRole.EXEC_ADMIN,
  UserRole.SUPER_ADMIN,
];

export function adminRoleLabel(role: string): string {
  switch (role) {
    case UserRole.CREDINET_ADMIN:
      return 'CrediNet Admin';
    case UserRole.EXEC_ADMIN:
      return 'Executive Admin';
    case UserRole.SUPER_ADMIN:
      return 'Super Admin';
    case UserRole.ADMIN:
      return 'Admin';
    default:
      return String(role);
  }
}

import { createHash, randomBytes } from 'crypto';
import { AdminInvitationStatus } from '@prisma/client';

export const DEFAULT_INVITATION_HOURS = 48;

export function createInvitationToken() {
  return randomBytes(32).toString('hex');
}

export function hashInvitationToken(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

export function invitationExpiry(
  hours = DEFAULT_INVITATION_HOURS,
  from = new Date(),
) {
  return new Date(from.getTime() + hours * 60 * 60 * 1000);
}

export function effectiveInvitationStatus(
  invitation: {
    status: AdminInvitationStatus;
    expiresAt: Date;
  },
  now = new Date(),
): AdminInvitationStatus {
  if (
    invitation.status === AdminInvitationStatus.PENDING &&
    invitation.expiresAt.getTime() <= now.getTime()
  ) {
    return AdminInvitationStatus.EXPIRED;
  }
  return invitation.status;
}

export function splitPersonName(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const firstName = parts[0] || 'Admin';
  const lastName = parts.slice(1).join(' ') || 'Admin';
  return { firstName, lastName };
}

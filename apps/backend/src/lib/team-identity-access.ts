import type { Prisma } from '@/generated/prisma/client';
import { getPrismaClientForTenancy, type PrismaClientTransaction } from '@/prisma-client';
import type { SmartRequestAuth } from '@/route-handlers/smart-request';
import { KnownErrors } from '@hexclave/shared';
import { StatusError } from '@hexclave/shared/dist/utils/errors';
import { isUuid } from '@hexclave/shared/dist/utils/uuids';
import { createHash } from 'node:crypto';
import { getOidcFingerprint } from './team-identity-policy';
import type { Tenancy } from './tenancies';
import type { PrismaTransaction } from './types';

type Session = Pick<SmartRequestAuth, 'tenancy' | 'refreshTokenId'> & { user?: { id: string } | null };

// Caller has already checked membership. Read the entire page together: team
// lists and recursive permission listings must not do one query per team.
async function policiesForSession(tx: PrismaTransaction, tenancy: Tenancy, userId: string, refreshTokenId: string | undefined, teamIds: string[]) {
  if (teamIds.length === 0) return new Map<string, TeamAccess>();
  const tenancyId = tenancy.id;
  const policies = await tx.teamIdentity.findMany({ where: { tenancyId, teamId: { in: teamIds } } });
  const managed = policies.filter(p => p.scimTokenHash != null).map(p => p.teamId);
  const [grants, directory] = await Promise.all([
    refreshTokenId && isUuid(refreshTokenId) && policies.length > 0 ? tx.teamIdentityGrant.findMany({
      where: {
        tenancyId, projectUserId: userId, refreshTokenId, teamId: { in: policies.map(p => p.teamId) },
        refreshToken: { isImpersonation: false, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
      }, select: { teamId: true },
    }) : [],
    managed.length > 0 ? tx.teamDirectoryUser.findMany({
      where: { tenancyId, teamId: { in: managed }, projectUserId: userId, active: true, subject: { not: null } }, select: { teamId: true },
    }) : [],
  ]);
  const verified = new Set(grants.map(g => g.teamId));
  const active = new Set(directory.map(u => u.teamId));
  return new Map<string, TeamAccess>(policies.map(p => {
    const healthy = getOidcFingerprint(tenancy, p.providerId) === p.providerFingerprint;
    const ssoVerified = healthy && verified.has(p.teamId);
    return [p.teamId, {
      allowed: healthy && (!p.requireSso || ssoVerified) && (p.scimTokenHash == null || active.has(p.teamId)),
      require_sso: p.requireSso,
      sso_verified: ssoVerified,
      provider_id: p.providerId,
    }];
  }));
}

type TeamAccess = { allowed: boolean, require_sso: boolean, sso_verified: boolean, provider_id: string | null };
const unrestricted: TeamAccess = { allowed: true, require_sso: false, sso_verified: false, provider_id: null };

export async function getTeamIdentityAccess(tx: PrismaTransaction, auth: Session, teamId: string): Promise<TeamAccess> {
  if (!auth.user) throw new KnownErrors.UserAuthenticationRequired();
  const member = await tx.teamMember.findUnique({
    where: { tenancyId_projectUserId_teamId: { tenancyId: auth.tenancy.id, projectUserId: auth.user.id, teamId } },
    select: { teamId: true },
  });
  if (!member) return { ...unrestricted, allowed: false };
  return (await policiesForSession(tx, auth.tenancy, auth.user.id, auth.refreshTokenId, [member.teamId])).get(member.teamId) ?? unrestricted;
}

export async function inaccessibleTeamIds(tx: PrismaTransaction, auth: Session & Pick<SmartRequestAuth, 'type'>, ids: string[]) {
  const denied = new Set<string>();
  if (auth.type === 'client' && auth.user) {
    const policies = await policiesForSession(tx, auth.tenancy, auth.user.id, auth.refreshTokenId, [...new Set(ids)]);
    for (const [id, access] of policies) if (!access.allowed) denied.add(id);
  }
  return denied;
}

export async function ensureTeamSso(auth: Session & Pick<SmartRequestAuth, 'type'>, teamId: string, tx?: PrismaClientTransaction) {
  if (auth.type !== 'client') return;
  if (!auth.user) throw new KnownErrors.UserAuthenticationRequired();
  const denied = await inaccessibleTeamIds(tx ?? (await getPrismaClientForTenancy(auth.tenancy)).$primary(), auth, [teamId]);
  if (denied.size > 0) throw new StatusError(StatusError.Forbidden, 'Sign in through the team’s identity provider with an active account to access this team.');
}

// An existing member can consume an old invitation without enrolling again.
// Actual enrollment rechecks policy under the team lock, even after this preflight.
export async function checkInvitationAcceptance(tx: PrismaTransaction, tenancyId: string, teamId: string, projectUserId: string) {
  const member = await tx.teamMember.findUnique({
    where: { tenancyId_projectUserId_teamId: { tenancyId, projectUserId, teamId } }, select: { teamId: true },
  });
  if (!member) await ensureManualEnrollmentAllowed(tx, tenancyId, teamId, 'invitation');
}

export async function ensureManualEnrollmentAllowed(tx: PrismaTransaction, tenancyId: string, teamId: string, source: 'direct' | 'invitation') {
  const identity = await tx.teamIdentity.findUnique({ where: { tenancyId_teamId: { tenancyId, teamId } }, select: { scimTokenHash: true, requireSso: true } });
  // Proof belongs to an existing membership. Only the IdP or explicit admin
  // provisioning can enroll a new member when SSO is mandatory.
  if (source === 'invitation' && identity?.requireSso) {
    throw new StatusError(StatusError.Conflict, 'This team requires SSO. Use its sign-in link or ask an administrator to add you.');
  }
  if (identity?.scimTokenHash != null) {
    throw new StatusError(StatusError.Conflict, 'Provision this member through the team’s SCIM directory instead.');
  }
}

export function eligibleKeyOwner(tenancy: Tenancy) {
  return {
    isAnonymous: false,
    restrictedByAdmin: false,
    contactChannels: tenancy.config.onboarding.requireEmailVerification ? {
      some: { type: 'EMAIL', isPrimary: 'TRUE', isVerified: true },
    } : undefined,
  } satisfies Prisma.ProjectUserWhereInput;
}

// A machine credential is not a browser session. Bind it to this incarnation
// of the membership and the same revocations as native membership keys.
export async function memberCredentialVersion(tenancy: Tenancy, teamId: string, projectUserId: string) {
  const db = (await getPrismaClientForTenancy(tenancy)).$primary();
  const member = await db.teamMember.findUnique({
    where: {
      tenancyId_projectUserId_teamId: { tenancyId: tenancy.id, projectUserId, teamId },
      projectUser: eligibleKeyOwner(tenancy),
    },
    select: {
      membershipId: true,
      team: { select: {
        credentialEpoch: true,
        identity: { select: {
          providerId: true, providerFingerprint: true, scimTokenHash: true,
          directoryUsers: { where: { projectUserId, active: true, subject: { not: null } }, select: { id: true }, take: 1 },
        } },
      } },
    },
  });
  if (!member) return null;
  const policy = member.team.identity;
  if (policy && (getOidcFingerprint(tenancy, policy.providerId) !== policy.providerFingerprint ||
    (policy.scimTokenHash != null && policy.directoryUsers.length === 0))) return null;
  return credentialVersion(tenancy.id, teamId, projectUserId, member);
}

// A negative access check may reflect a temporary restriction. Only the durable
// membership ID and revocation epoch can establish that a stored key is obsolete.
export async function isMemberCredentialRevoked(tenancy: Tenancy, teamId: string, projectUserId: string, version: string) {
  const db = (await getPrismaClientForTenancy(tenancy)).$primary();
  const member = await db.teamMember.findUnique({
    where: { tenancyId_projectUserId_teamId: { tenancyId: tenancy.id, projectUserId, teamId } },
    select: { membershipId: true, team: { select: { credentialEpoch: true } } },
  });
  return !member || credentialVersion(tenancy.id, teamId, projectUserId, member) !== version;
}

function credentialVersion(tenancyId: string, teamId: string, projectUserId: string, member: { membershipId: string, team: { credentialEpoch: string | null } }) {
  return createHash('sha256').update(JSON.stringify([
    tenancyId, teamId, projectUserId, member.membershipId, member.team.credentialEpoch,
  ])).digest('hex');
}

export async function isManagedMemberActive(tx: PrismaTransaction, tenancy: Tenancy, teamId: string, projectUserId: string) {
  // Membership keys are issued through the authorized session and are not
  // themselves sessions. They still need an active directory user on each use.
  const identity = await tx.teamIdentity.findUnique({ where: { tenancyId_teamId: { tenancyId: tenancy.id, teamId } } });
  if (!identity) return true;
  if (getOidcFingerprint(tenancy, identity.providerId) !== identity.providerFingerprint) return false;
  return identity.scimTokenHash == null || await tx.teamDirectoryUser.count({
    where: { tenancyId: tenancy.id, teamId, projectUserId, active: true, subject: { not: null } },
  }) === 1;
}

export async function visibleSelectedTeamId(tenancy: Tenancy, userId: string, sessionId: string | undefined, teamId: string | null) {
  if (!teamId) return null;
  const db = (await getPrismaClientForTenancy(tenancy)).$primary();
  // A replica or cross-request cache can expose a team after offboarding. Keep
  // the token and /users/me hot paths to one indexed primary read, including
  // the membership itself in case the user snapshot came from a replica.
  const refreshId = sessionId && isUuid(sessionId) ? sessionId : null;
  const rows = await db.$queryRaw<{
    providerId: string | null, providerFingerprint: string | null, requireSso: boolean | null,
    directoryAllowed: boolean, verified: boolean,
  }[]>`
    SELECT p."providerId", p."providerFingerprint", p."requireSso",
      (p."scimTokenHash" IS NULL OR EXISTS (
        SELECT 1 FROM "TeamDirectoryUser" d
        WHERE d."tenancyId" = m."tenancyId" AND d."teamId" = m."teamId"
          AND d."projectUserId" = m."projectUserId" AND d.active AND d.subject IS NOT NULL
      )) AS "directoryAllowed",
      EXISTS (
        SELECT 1 FROM "TeamIdentityGrant" g JOIN "ProjectUserRefreshToken" r
          ON r."tenancyId" = g."tenancyId" AND r.id = g."refreshTokenId" AND r."projectUserId" = g."projectUserId"
        WHERE g."tenancyId" = m."tenancyId" AND g."teamId" = m."teamId" AND g."projectUserId" = m."projectUserId"
          AND g."refreshTokenId" = ${refreshId}::uuid AND NOT r."isImpersonation"
          AND (r."expiresAt" IS NULL OR r."expiresAt" > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'))
      ) AS verified
    FROM "TeamMember" m LEFT JOIN "TeamIdentity" p ON p."tenancyId" = m."tenancyId" AND p."teamId" = m."teamId"
    WHERE m."tenancyId" = ${tenancy.id}::uuid AND m."teamId" = ${teamId}::uuid
      AND m."projectUserId" = ${userId}::uuid AND m."isSelected" = 'TRUE'
  `;
  const row = rows.at(0);
  if (!row || !row.directoryAllowed || (row.requireSso && !row.verified)) return null;
  if (row.providerId != null && getOidcFingerprint(tenancy, row.providerId) !== row.providerFingerprint) return null;
  return teamId;
}

import { getPrismaClientForTenancy, retryTransaction } from '@/prisma-client';
import { runAsynchronouslyAndWaitUntil } from '@/utils/background-tasks';
import { captureWarning, HexclaveAssertionError } from '@hexclave/shared/dist/utils/errors';
import { isUuid } from '@hexclave/shared/dist/utils/uuids';
import { recordExternalDbSyncDeletion, recordExternalDbSyncTeamPermissionDeletionsForTeamMember, withExternalDbSyncUpdate } from './external-db-sync';
import { grantTeamPermission, listPermissionDefinitionsFromConfig } from './permissions';
import { lockTeamForUpdate } from './request-checks';
import { getOidcFingerprint, hashDirectoryToken, isSignInProof, matchesDirectoryUser } from './team-identity-policy';
import { getSoleTenancyFromProjectBranch, type Tenancy } from './tenancies';
import type { PrismaTransaction } from './types';
import { sendTeamMembershipCreatedWebhook, sendTeamMembershipDeletedWebhook, sendTeamPermissionCreatedWebhook } from './webhooks';
import { enqueueWorkflowEvent } from './workflows/events';

export { ensureTeamSso, isManagedMemberActive } from './team-identity-access';
export { getOidcFingerprint } from './team-identity-policy';

export async function withScimDirectory<T>(
  options: { projectId: string, branchId: string, teamId: string, token: string },
  callback: (tx: PrismaTransaction, tenancy: Tenancy, removeMember: (userId: string) => Promise<void>) => Promise<T>,
): Promise<T | null> {
  if (!isUuid(options.teamId) || !/^scim_[a-zA-Z0-9_-]{43}$/.test(options.token)) return null;
  const tenancy = await getSoleTenancyFromProjectBranch(options.projectId, options.branchId, true);
  if (!tenancy) return null;
  const db = await getPrismaClientForTenancy(tenancy);
  const where = { tenancyId: tenancy.id, teamId: options.teamId, scimTokenHash: hashDirectoryToken(options.token) };
  // An unauthenticated caller cannot hold a lock on a tenant's team. Recheck
  // under the lock so that rotation and deprovisioning serialize with login.
  if (!await db.$primary().teamIdentity.findFirst({ where, select: { teamId: true } })) return null;
  const committed = await retryTransaction(db, async (tx) => {
    await lockTeamForUpdate(tx, where);
    if (!await tx.teamIdentity.findFirst({ where, select: { teamId: true } })) return null;
    const removed: string[] = [];
    const result = await callback(tx, tenancy, async userId => {
      if (await removeManagedMembership(tx, tenancy, options.teamId, userId)) removed.push(userId);
    });
    return { result, removed };
  });
  if (!committed) return null;
  // A retried or rolled-back transaction must never emit a webhook.
  for (const userId of committed.removed) {
    runAsynchronouslyAndWaitUntil(sendTeamMembershipDeletedWebhook({
      projectId: tenancy.project.id, data: { team_id: options.teamId, user_id: userId },
    }));
  }
  return committed.result;
}

export async function removeManagedMembership(tx: PrismaTransaction, tenancy: Tenancy, teamId: string, projectUserId: string) {
  const key = { tenancyId: tenancy.id, teamId, projectUserId };
  const where = { tenancyId_projectUserId_teamId: key };
  if (!await tx.teamMember.findUnique({ where, select: { teamId: true } })) return false;
  await recordExternalDbSyncTeamPermissionDeletionsForTeamMember(tx, key);
  await recordExternalDbSyncDeletion(tx, { tableName: 'TeamMember', ...key });
  // The membership FKs also delete its personal keys and session proofs.
  // Re-enrollment must never resurrect credentials issued before removal.
  await tx.teamMember.delete({ where });
  await enqueueWorkflowEvent(tx, { tenancy, type: 'team_membership.deleted', payload: { team_id: teamId, user_id: projectUserId } });
  return true;
}

export async function completeTeamSso(tx: PrismaTransaction, options: {
  tenancy: Tenancy, projectUserId: string, refreshTokenId: string, teamSso: unknown,
}) {
  const { tenancy, projectUserId, refreshTokenId, teamSso } = options;
  if (!isSignInProof(teamSso)) return;
  const { providerId, subject, providerFingerprint, verifiedEmail } = teamSso;
  if (getOidcFingerprint(tenancy, providerId) !== providerFingerprint) return;
  const tenancyId = tenancy.id;
  const assignment = await tx.teamIdentity.findUnique({
    where: { tenancyId_providerId: { tenancyId, providerId } }, select: { teamId: true },
  });
  if (!assignment) return;
  const { teamId } = assignment;
  const key = { tenancyId, teamId };
  await lockTeamForUpdate(tx, key);
  const identity = await tx.teamIdentity.findUnique({ where: { tenancyId_teamId: key } });
  if (identity?.providerId !== providerId || identity.providerFingerprint !== providerFingerprint) return;
  const [account, session, membership] = await Promise.all([
    tx.oAuthAuthMethod.findUnique({
      where: { tenancyId_configOAuthProviderId_providerAccountId: { tenancyId, configOAuthProviderId: providerId, providerAccountId: subject } },
      select: { projectUserId: true, oauthAccount: { select: { allowSignIn: true } } },
    }),
    tx.projectUserRefreshToken.findUnique({ where: { tenancyId_id: { tenancyId, id: refreshTokenId } }, select: { projectUserId: true, isImpersonation: true } }),
    tx.teamMember.findUnique({ where: { tenancyId_projectUserId_teamId: { ...key, projectUserId } }, select: { teamId: true } }),
  ]);
  if (account?.projectUserId !== projectUserId || !account.oauthAccount.allowSignIn || session?.projectUserId !== projectUserId || session.isImpersonation) return;

  if (identity.scimTokenHash != null) {
    // Prefer an immutable binding, even if the IdP reassigned someone's old
    // email. Reject ambiguous subject/account collisions instead of rebinding.
    const bound = await tx.teamDirectoryUser.findMany({ where: { ...key, OR: [{ subject }, { projectUserId }] } });
    if (bound.length > 1) return;
    const entry = bound.at(0) ?? (verifiedEmail ? await tx.teamDirectoryUser.findUnique({
      where: { tenancyId_teamId_userName: { ...key, userName: verifiedEmail.trim().toLowerCase() } },
    }) : null);
    if (!entry || !matchesDirectoryUser(entry, { projectUserId, subject, verifiedEmail })) return;
    if (entry.subject == null) {
      await tx.teamDirectoryUser.update({ where: { tenancyId_teamId_id: { ...key, id: entry.id } }, data: { subject, projectUserId } });
    }
  } else if (!membership && !identity.autoJoin) {
    return;
  }

  if (!membership) {
    // Explicit team defaults replace (rather than augment) project defaults.
    // Never grant a deleted permission or a permission moved to project scope.
    const valid = new Set(listPermissionDefinitionsFromConfig({ config: tenancy.config, scope: 'team' }).map(p => p.id));
    if (identity.defaultPermissionIds.some(id => !valid.has(id))) {
      captureWarning('team-sso-invalid-defaults', new HexclaveAssertionError('Team enrollment skipped: review the default team permissions.', { tenancyId, teamId }));
      return;
    }
    await tx.teamMember.create({ data: withExternalDbSyncUpdate({ ...key, projectUserId }) });
    const payload = { team_id: teamId, user_id: projectUserId };
    await enqueueWorkflowEvent(tx, { tenancy, type: 'team_membership.created', payload });
    for (const permissionId of identity.defaultPermissionIds) {
      await grantTeamPermission(tx, { tenancy, teamId, userId: projectUserId, permissionId });
      await enqueueWorkflowEvent(tx, { tenancy, type: 'team_permission.created', payload: { ...payload, id: permissionId } });
    }
  }
  await tx.teamIdentityGrant.upsert({
    where: { tenancyId_teamId_refreshTokenId: { ...key, refreshTokenId } },
    create: { ...key, refreshTokenId, projectUserId }, update: {},
  });
  if (membership) return;
  // Return the notification to the transaction owner to run after commit.
  const projectId = tenancy.project.id;
  const data = { team_id: teamId, user_id: projectUserId };
  return () => runAsynchronouslyAndWaitUntil((async () => {
    await sendTeamMembershipCreatedWebhook({ projectId, data });
    await Promise.all(identity.defaultPermissionIds.map(id => sendTeamPermissionCreatedWebhook({ projectId, data: { ...data, id } })));
  })());
}

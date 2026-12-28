import type { TeamIdentity } from '@/generated/prisma/client';
import { getOrUndefined } from '@hexclave/shared/dist/utils/objects';
import { getPrismaClientForTenancy, retryTransaction } from '@/prisma-client';
import type { SmartRequestAuth } from '@/route-handlers/smart-request';
import { KnownErrors } from '@hexclave/shared';
import { StatusError } from '@hexclave/shared/dist/utils/errors';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { withExternalDbSyncUpdate } from './external-db-sync';
import { listPermissionDefinitionsFromConfig, listPermissions } from './permissions';
import { ensureTeamExists, lockTeamForUpdate } from './request-checks';
import { ensureTeamSso, getTeamIdentityAccess } from './team-identity-access';
import { getOidcFingerprint, hashDirectoryToken } from './team-identity-policy';
import type { Tenancy } from './tenancies';
import type { PrismaTransaction } from './types';

export type IdentitySettings = {
  expected_version: string,
  provider_id: string | null,
  confirm_provider_change?: boolean,
  expected_provider_fingerprint?: string,
  auto_join: boolean,
  require_sso: boolean,
  default_permission_ids: string[],
};

// Include the token generation, not just scim_enabled: disconnecting and then
// reconnecting a directory can otherwise recreate the same visible settings.
function identityVersion(policy: TeamIdentity | null) {
  return createHash('sha256').update(JSON.stringify(policy && [
    policy.tenancyId, policy.teamId, policy.createdAt, policy.updatedAt,
    policy.providerId, policy.providerFingerprint, policy.requireSso,
    policy.autoJoin, policy.defaultPermissionIds, policy.scimTokenHash,
  ])).digest('hex');
}

function checkVersion(policy: TeamIdentity | null, expected: string) {
  if (identityVersion(policy) !== expected) {
    throw new StatusError(StatusError.Conflict, 'Team identity settings changed. Reload and review the current settings before trying again.');
  }
}

export function providerInfo(tenancy: Tenancy, id: string) {
  return { id, display_name: getOrUndefined(tenancy.config.auth.oauth.providers, id)?.displayName || id };
}

async function authorize(tx: PrismaTransaction, auth: SmartRequestAuth, teamId: string) {
  const permissions = listPermissionDefinitionsFromConfig({ config: auth.tenancy.config, scope: 'team' }).map(p => p.id);
  if (auth.type !== 'client') return permissions;
  if (!auth.user) throw new KnownErrors.UserAuthenticationRequired();
  await ensureTeamSso(auth, teamId, tx);
  const granted = new Set((await listPermissions(tx, {
    scope: 'team', tenancy: auth.tenancy, teamId, userId: auth.user.id, recursive: true,
  })).map(p => p.id));
  if (!granted.has('$update_team') || !granted.has('$remove_members')) {
    throw new StatusError(StatusError.Forbidden, 'Managing team identity requires team update and member removal permissions.');
  }
  // Team managers cannot use auto-enrollment to delegate permissions they lack.
  return permissions.filter(id => granted.has(id));
}

async function revokeMemberKeys(tx: PrismaTransaction, tenancyId: string, teamId: string) {
  // Invalidate externally managed keys even if a provider is later disconnected.
  await tx.team.update({ where: { tenancyId_teamId: { tenancyId, teamId } }, data: withExternalDbSyncUpdate({ credentialEpoch: randomUUID() }) });
  await tx.projectApiKey.updateMany({
    where: { tenancyId, memberTeamId: teamId, manuallyRevokedAt: null }, data: { manuallyRevokedAt: new Date() },
  });
}

export async function teamIdentitySettings(auth: SmartRequestAuth, teamId: string, apiUrl: string, update?: IdentitySettings) {
  const { tenancy } = auth;
  const key = { tenancyId: tenancy.id, teamId };
  const where = { tenancyId_teamId: key };
  const prisma = await getPrismaClientForTenancy(tenancy);
  return await retryTransaction(prisma, async tx => {
    if (update) await lockTeamForUpdate(tx, key);
    else await ensureTeamExists(tx, key);
    const available = await authorize(tx, auth, teamId);
    const current = await tx.teamIdentity.findUnique({ where });
    if (update) {
      checkVersion(current, update.expected_version);
      const providerId = update.provider_id;
      const fingerprint = providerId == null ? null : getOidcFingerprint(tenancy, providerId);
      const changed = (current?.providerId ?? null) !== providerId || (current?.providerFingerprint ?? null) !== fingerprint;
      if (auth.type === 'client' && changed) {
        throw new StatusError(StatusError.Forbidden, 'A project administrator must assign the team’s identity provider.');
      }
      const reapproval = changed && current?.providerId === providerId;
      if (reapproval || update.confirm_provider_change || update.expected_provider_fingerprint != null) {
        if (!reapproval || !update.confirm_provider_change || fingerprint == null || update.expected_provider_fingerprint !== fingerprint) {
          throw new StatusError(StatusError.Conflict, 'Refresh team identity settings and confirm the current OIDC issuer and client ID before reconnecting.');
        }
      }
      if (providerId == null) {
        if (update.require_sso || update.auto_join || update.default_permission_ids.length > 0) {
          throw new StatusError(StatusError.BadRequest, 'Disable team sign-in and clear default permissions before disconnecting.');
        }
        if (current) {
          await revokeMemberKeys(tx, tenancy.id, teamId);
          await tx.teamIdentity.delete({ where });
        }
      } else {
        if (fingerprint == null || tenancy.project.id === 'internal') {
          throw new StatusError(StatusError.BadRequest, 'Choose a custom OIDC provider enabled for sign-in on this project.');
        }
        if (auth.type === 'client' && update.require_sso && !current?.requireSso && !(await getTeamIdentityAccess(tx, auth, teamId)).sso_verified) {
          throw new StatusError(StatusError.Forbidden, 'Sign in through this provider before requiring SSO.');
        }
        if (current?.scimTokenHash != null && update.auto_join) {
          throw new StatusError(StatusError.BadRequest, 'Disconnect SCIM before enabling automatic enrollment.');
        }
        const defaults = [...new Set(update.default_permission_ids)];
        if (defaults.some(id => !available.includes(id))) {
          throw new StatusError(StatusError.BadRequest, 'Choose only team permissions you can grant.');
        }
        if (changed || (update.require_sso && !current?.requireSso)) await revokeMemberKeys(tx, tenancy.id, teamId);
        const data = {
          providerId, providerFingerprint: fingerprint, requireSso: update.require_sso,
          autoJoin: update.auto_join, defaultPermissionIds: defaults,
        };
        if (changed) {
          // A new issuer must not inherit the old directory, token, or sessions.
          // The unique index arbitrates concurrent assignments on different teams.
          if (current) await tx.teamIdentity.delete({ where });
          const inserted = await tx.teamIdentity.createMany({ data: [{ ...key, ...data }], skipDuplicates: true });
          if (inserted.count === 0) throw new StatusError(StatusError.Conflict, 'This provider is already assigned to a team.');
        } else {
          await tx.teamIdentity.update({ where, data });
        }
      }
    }
    const result = update ? await tx.teamIdentity.findUnique({ where }) : current;
    const fingerprint = result == null ? null : getOidcFingerprint(tenancy, result.providerId);
    const providerChanged = result != null && fingerprint !== result.providerFingerprint;
    const provider = auth.type !== 'client' && providerChanged ? getOrUndefined(tenancy.config.auth.oauth.providers, result.providerId) : null;
    const ids = auth.type === 'client' ? (result ? [result.providerId] : []) : Object.keys(tenancy.config.auth.oauth.providers);
    return {
      version: identityVersion(result),
      provider_id: result?.providerId ?? null,
      provider_changed: providerChanged,
      provider_review: fingerprint != null && provider?.type === 'custom_oidc' && !provider.isShared && provider.issuerUrl && provider.clientId
        ? { issuer_url: provider.issuerUrl, client_id: provider.clientId, fingerprint } : null,
      auto_join: result?.autoJoin ?? false,
      require_sso: result?.requireSso ?? false,
      default_permission_ids: result?.defaultPermissionIds ?? [],
      available_permission_ids: available,
      available_providers: ids.filter(id => getOidcFingerprint(tenancy, id) != null).map(id => providerInfo(tenancy, id)),
      scim_enabled: result?.scimTokenHash != null,
      scim_base_url: `${apiUrl}/api/v1/scim/${encodeURIComponent(tenancy.project.id)}/${encodeURIComponent(tenancy.branchId)}/${encodeURIComponent(teamId)}/v2`,
    };
  });
}

export async function setScimToken(auth: SmartRequestAuth, teamId: string, enabled: boolean, expectedVersion: string) {
  const key = { tenancyId: auth.tenancy.id, teamId };
  const where = { tenancyId_teamId: key };
  const db = await getPrismaClientForTenancy(auth.tenancy);
  const token = enabled ? `scim_${randomBytes(32).toString('base64url')}` : null;
  return await retryTransaction(db, async tx => {
    await lockTeamForUpdate(tx, key);
    await authorize(tx, auth, teamId);
    const policy = await tx.teamIdentity.findUnique({ where });
    checkVersion(policy, expectedVersion);
    if (!policy) throw new StatusError(StatusError.BadRequest, 'Assign a team identity provider first.');
    if (enabled && getOidcFingerprint(auth.tenancy, policy.providerId) !== policy.providerFingerprint) {
      throw new StatusError(StatusError.BadRequest, 'Confirm the OIDC provider settings before connecting a directory.');
    }
    if (enabled && policy.scimTokenHash == null) {
      await revokeMemberKeys(tx, key.tenancyId, key.teamId);
      await tx.teamIdentityGrant.deleteMany({ where: key });
    }
    // Rotation preserves the directory; a disconnect clears its bindings so
    // that connecting another directory never authorizes stale identities.
    if (!enabled) await tx.teamDirectoryUser.deleteMany({ where: key });
    // Never restore a pre-SCIM auto-join policy on disconnect. Removed users
    // could otherwise rejoin the next time they sign in.
    const updated = await tx.teamIdentity.update({ where, data: {
      scimTokenHash: token == null ? null : hashDirectoryToken(token),
      ...(enabled ? { autoJoin: false } : {}),
    } });
    return { token, version: identityVersion(updated) };
  });
}

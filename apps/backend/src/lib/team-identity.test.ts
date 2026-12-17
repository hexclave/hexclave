import { getPrismaClientForTenancy } from '@/prisma-client';
import { beforeEach, expect, it, vi } from 'vitest';
import { completeTeamSso, getOidcFingerprint, withScimDirectory } from './team-identity';
import { checkInvitationAcceptance, ensureManualEnrollmentAllowed, getTeamIdentityAccess, inaccessibleTeamIds, isMemberCredentialRevoked, memberCredentialVersion } from './team-identity-access';
import { matchesDirectoryUser } from './team-identity-policy';
import { setScimToken, teamIdentitySettings } from './team-identity-settings';
import { getSoleTenancyFromProjectBranch } from './tenancies';

const projectUserId = 'member';
const teamId = 'af000000-0000-4000-a000-000000000001';
const refreshTokenId = 'af000000-0000-4000-a000-000000000002';
const login = { subject: 'employee', projectUserId, verifiedEmail: 'Employee@example.org' };
const record = { id: 'directory-user', active: true, userName: 'employee@example.org', subject: null, projectUserId: null };
const provider = { type: 'custom_oidc', isShared: false, allowSignIn: true, issuerUrl: 'https://example.org', clientId: 'client', clientSecret: 'secret' };
const tenancy = { id: 'tenant', project: { id: 'project' }, config: { onboarding: { requireEmailVerification: false }, auth: { oauth: { providers: { work: provider } } } } };
const tx = {
  team: { update: vi.fn() },
  teamIdentity: { findUnique: vi.fn(), findMany: vi.fn(), findFirst: vi.fn() },
  teamIdentityGrant: { upsert: vi.fn(), findMany: vi.fn() },
  teamDirectoryUser: { deleteMany: vi.fn(), findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn() },
  teamMember: { create: vi.fn(), findUnique: vi.fn() },
  projectUserRefreshToken: { findUnique: vi.fn() },
  oAuthAuthMethod: { findUnique: vi.fn() },
  $primary() { return this; },
};
const grant = vi.fn();
const created = vi.fn();
vi.mock('@/prisma-client', () => ({
  getPrismaClientForTenancy: async () => tx,
  retryTransaction: async (db: typeof tx, run: (db: typeof tx) => Promise<unknown>) => await run(db),
}));
vi.mock('./tenancies', () => ({ getSoleTenancyFromProjectBranch: async () => tenancy }));
vi.mock('./external-db-sync', () => ({ withExternalDbSyncUpdate: (data: object) => data }));
vi.mock('./permissions', () => ({ grantTeamPermission: (...args: unknown[]) => grant(...args), listPermissionDefinitionsFromConfig: () => [{ id: 'reader' }] }));
vi.mock('./request-checks', () => ({ lockTeamForUpdate: vi.fn(), ensureTeamExists: vi.fn() }));
vi.mock('./workflows/events', () => ({ enqueueWorkflowEvent: vi.fn() }));
vi.mock('./webhooks', () => ({ sendTeamMembershipCreatedWebhook: (...args: unknown[]) => created(...args), sendTeamPermissionCreatedWebhook: vi.fn() }));
vi.mock('@/utils/background-tasks', () => ({ runAsynchronouslyAndWaitUntil: vi.fn() }));

async function fixture() {
  const tenant = await getSoleTenancyFromProjectBranch('project', 'main');
  const db = await getPrismaClientForTenancy(tenant);
  const proof = { ...login, providerId: 'work', providerFingerprint: getOidcFingerprint(tenant, 'work') };
  const policy = { teamId, providerId: 'work', providerFingerprint: proof.providerFingerprint, requireSso: true, scimTokenHash: 'hash', autoJoin: false, defaultPermissionIds: ['reader'] };
  tx.teamIdentity.findUnique.mockResolvedValue(policy);
  const session = { tenancy: tenant, user: { id: projectUserId }, refreshTokenId };
  const signIn = async (teamSso: unknown = proof) => await completeTeamSso(db, { tenancy: tenant, projectUserId, refreshTokenId, teamSso });
  return { db, session, proof, policy, signIn };
}

beforeEach(() => {
  vi.resetAllMocks();
  tx.oAuthAuthMethod.findUnique.mockResolvedValue({ projectUserId, oauthAccount: { allowSignIn: true } });
  tx.projectUserRefreshToken.findUnique.mockResolvedValue({ projectUserId, isImpersonation: false });
  tx.teamDirectoryUser.findMany.mockResolvedValue([]);
  tx.teamDirectoryUser.findUnique.mockResolvedValue(record);
});

it('rejects stale and missing provider confirmations before revoking credentials', async () => {
  const { session, policy } = await fixture();
  const auth = { tenancy: session.tenancy, project: session.tenancy.project, branchId: 'main', type: 'admin' } as const;
  tx.teamIdentity.findUnique.mockResolvedValue({ ...policy, providerFingerprint: 'previous' });
  const settings = await teamIdentitySettings(auth, teamId, 'https://api.example.org');
  expect(settings.provider_review).toEqual({ issuer_url: provider.issuerUrl, client_id: provider.clientId, fingerprint: policy.providerFingerprint });
  const update = { expected_version: settings.version, provider_id: 'work', auto_join: false, require_sso: true, default_permission_ids: [], confirm_provider_change: true };
  for (const expected_provider_fingerprint of [undefined, 'stale']) {
    await expect(teamIdentitySettings(auth, teamId, 'https://api.example.org', { ...update, expected_provider_fingerprint })).rejects.toThrow(/Refresh team identity settings/);
  }
  expect(tx.team.update).not.toHaveBeenCalled();
});

it('rejects a stale policy save and a disconnect targeting a replaced directory', async () => {
  const { session, policy } = await fixture();
  const auth = { tenancy: session.tenancy, project: session.tenancy.project, branchId: 'main', type: 'admin' } as const;
  const api = 'https://api.example.org';
  tx.teamIdentity.findUnique.mockResolvedValue({ ...policy, requireSso: false, scimTokenHash: null });
  const draft = await teamIdentitySettings(auth, teamId, api);
  tx.teamIdentity.findUnique.mockResolvedValue({ ...policy, scimTokenHash: null });
  await expect(teamIdentitySettings(auth, teamId, api, {
    expected_version: draft.version, provider_id: 'work', auto_join: true, require_sso: false, default_permission_ids: [],
  })).rejects.toThrow(/settings changed/);

  tx.teamIdentity.findUnique.mockResolvedValue(policy);
  const original = await teamIdentitySettings(auth, teamId, api);
  tx.teamIdentity.findUnique.mockResolvedValue({ ...policy, scimTokenHash: 'replacement' });
  await expect(setScimToken(auth, teamId, false, original.version)).rejects.toThrow(/settings changed/);
  await expect(setScimToken(auth, teamId, true, original.version)).rejects.toThrow(/settings changed/);
  expect(tx.teamDirectoryUser.deleteMany).not.toHaveBeenCalled();
  expect(tx.team.update).not.toHaveBeenCalled();
});

it('binds a staged employee on verified sign-in, grants defaults once and notifies after commit', async () => {
  const { signIn } = await fixture();
  const notify = await signIn();
  expect(tx.teamDirectoryUser.update).toHaveBeenCalledWith(expect.objectContaining({ data: { subject: login.subject, projectUserId } }));
  expect(grant).toHaveBeenCalledWith(tx, expect.objectContaining({ permissionId: 'reader', teamId, userId: projectUserId }));
  expect(tx.teamIdentityGrant.upsert).toHaveBeenCalledWith(expect.objectContaining({ create: { tenancyId: tenancy.id, teamId, projectUserId, refreshTokenId } }));
  expect(created).not.toHaveBeenCalled();
  notify?.();
  expect(created).toHaveBeenCalledOnce();
  tx.teamMember.findUnique.mockResolvedValue({ teamId });
  tx.teamDirectoryUser.findMany.mockResolvedValue([{ ...record, subject: login.subject, projectUserId }]);
  expect(await signIn()).toBeUndefined();
  expect(grant).toHaveBeenCalledOnce();
  expect(tx.teamIdentityGrant.upsert).toHaveBeenCalledTimes(2);
});

it('allows email renames but never a recycled address, account or subject', () => {
  const bound = { ...record, subject: login.subject, projectUserId };
  expect(matchesDirectoryUser(bound, { ...login, verifiedEmail: 'new@example.org' })).toBe(true);
  expect(matchesDirectoryUser(bound, { ...login, subject: 'another' })).toBe(false);
  expect(matchesDirectoryUser(bound, { ...login, projectUserId: 'another' })).toBe(false);
  expect(matchesDirectoryUser({ ...bound, active: false }, login)).toBe(false);
  expect(matchesDirectoryUser(record, { ...login, verifiedEmail: null })).toBe(false);
});

it('denies missing or inactive directory records even for an existing member with auto-join', async () => {
  const { signIn, policy, proof } = await fixture();
  tx.teamIdentity.findUnique.mockResolvedValue({ ...policy, autoJoin: true });
  tx.teamMember.findUnique.mockResolvedValue({ teamId });
  await signIn({ ...proof, verifiedEmail: null });
  tx.teamDirectoryUser.findUnique.mockResolvedValueOnce(null);
  await signIn();
  tx.teamDirectoryUser.findMany.mockResolvedValueOnce([{ ...record, subject: login.subject, projectUserId, active: false }]);
  await signIn();
  expect(tx.teamIdentityGrant.upsert).not.toHaveBeenCalled();
  expect(tx.teamDirectoryUser.update).not.toHaveBeenCalled();
});

it('requires an enabled assignment, the correct issuer, the subject owner and a non-impersonated session', async () => {
  const { signIn, policy, proof } = await fixture();
  tx.teamIdentity.findUnique.mockResolvedValue({ ...policy, scimTokenHash: null });
  await signIn();
  tx.teamIdentity.findUnique.mockResolvedValue({ ...policy, scimTokenHash: null, autoJoin: true });
  await signIn({ ...proof, providerFingerprint: 'old' });
  tx.oAuthAuthMethod.findUnique.mockResolvedValueOnce({ projectUserId: 'another', oauthAccount: { allowSignIn: true } });
  await signIn();
  tx.projectUserRefreshToken.findUnique.mockResolvedValueOnce({ projectUserId, isImpersonation: true });
  await signIn();
  expect(tx.teamMember.create).not.toHaveBeenCalled();
  expect(tx.teamIdentityGrant.upsert).not.toHaveBeenCalled();
  await signIn();
  expect(tx.teamMember.create).toHaveBeenCalledOnce();
});

it('skips enrollment when a default permission no longer exists', async () => {
  const { signIn, policy } = await fixture();
  tx.teamIdentity.findUnique.mockResolvedValue({ ...policy, defaultPermissionIds: ['deleted'] });
  await signIn();
  expect(tx.teamMember.create).not.toHaveBeenCalled();
  expect(tx.teamIdentityGrant.upsert).not.toHaveBeenCalled();
});

it('checks membership, directory and session independently for each team', async () => {
  const { session, db, policy } = await fixture();
  tx.teamIdentity.findMany.mockResolvedValue([policy, { ...policy, teamId: 'other', scimTokenHash: null }]);
  tx.teamIdentityGrant.findMany.mockResolvedValue([{ teamId }]);
  tx.teamDirectoryUser.findMany.mockResolvedValue([{ teamId }]);
  expect((await getTeamIdentityAccess(db, session, teamId)).allowed).toBe(false);
  tx.teamMember.findUnique.mockResolvedValue({ teamId });
  expect(await inaccessibleTeamIds(db, { ...session, type: 'client' }, [teamId, 'other', 'plain'])).toEqual(new Set(['other']));
  expect((await getTeamIdentityAccess(db, { ...session, refreshTokenId: undefined }, teamId)).allowed).toBe(false);
  tx.teamDirectoryUser.findMany.mockResolvedValue([]);
  expect((await getTeamIdentityAccess(db, session, teamId)).allowed).toBe(false);
});

it('rejects a token rotated between the initial directory lookup and the team lock', async () => {
  tx.teamIdentity.findFirst.mockResolvedValueOnce({ teamId }).mockResolvedValueOnce(null);
  const operation = vi.fn();
  expect(await withScimDirectory({ teamId, projectId: 'project', branchId: 'main', token: `scim_${'a'.repeat(43)}` }, operation)).toBeNull();
  expect(operation).not.toHaveBeenCalled();
});

it('binds external credentials to active directory membership and the team revocation epoch', async () => {
  const { session, policy } = await fixture();
  const check = () => memberCredentialVersion(session.tenancy, teamId, projectUserId);
  const identity = { ...policy, directoryUsers: [{ id: record.id }] };
  const team = { credentialEpoch: null, identity };
  tx.teamMember.findUnique.mockResolvedValue(null);
  expect(await check()).toBeNull();
  tx.teamMember.findUnique.mockResolvedValue({ membershipId: 'first', team });
  const version = await check();
  expect(version).toMatch(/^[a-f0-9]{64}$/);
  if (!version) throw new Error('Expected a membership version');
  const revoked = () => isMemberCredentialRevoked(session.tenancy, teamId, projectUserId, version);
  expect(await check()).toBe(version);
  tx.teamMember.findUnique.mockResolvedValue({ membershipId: 'second', team });
  expect(await check()).not.toBe(version);
  expect(await revoked()).toBe(true);
  tx.teamMember.findUnique.mockResolvedValue({ membershipId: 'first', team: { ...team, credentialEpoch: 'changed' } });
  expect(await check()).not.toBe(version);
  for (const invalid of [{ ...identity, directoryUsers: [] }, { ...identity, providerFingerprint: 'changed' }]) {
    tx.teamMember.findUnique.mockResolvedValue({ membershipId: 'first', team: { ...team, identity: invalid } });
    expect(await check()).toBeNull();
    expect(await revoked()).toBe(false);
  }
  tx.teamMember.findUnique.mockResolvedValue(null);
  expect(await revoked()).toBe(true);
});

it('checks the current enrollment policy even for invitations sent before SSO was required', async () => {
  const { db, policy } = await fixture();
  const enroll = (source: 'invitation' | 'direct') => ensureManualEnrollmentAllowed(db, tenancy.id, teamId, source);
  await expect(enroll('direct')).rejects.toThrow(/SCIM/);
  tx.teamIdentity.findUnique.mockResolvedValue({ ...policy, scimTokenHash: null });
  await expect(enroll('invitation')).rejects.toThrow(/requires SSO/);
  await expect(enroll('direct')).resolves.toBeUndefined();
  tx.teamIdentity.findUnique.mockResolvedValue(null);
  await expect(enroll('invitation')).resolves.toBeUndefined();
});

it('permits invitation acceptance as a no-op only for an existing managed member', async () => {
  const { db } = await fixture();
  const check = () => checkInvitationAcceptance(db, tenancy.id, teamId, projectUserId);
  tx.teamMember.findUnique.mockResolvedValueOnce({ teamId }).mockResolvedValueOnce(null);
  await expect(check()).resolves.toBeUndefined();
  await expect(check()).rejects.toThrow(/requires SSO/);
});

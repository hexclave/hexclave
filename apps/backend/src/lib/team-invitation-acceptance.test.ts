import { createTeamMembership } from '@/app/api/latest/team-memberships/crud';
import { beforeEach, expect, it, vi } from 'vitest';
import { lockTeamForUpdate } from './request-checks';
import { checkInvitationAcceptance } from './team-identity-access';
import { getSoleTenancyFromProjectBranch } from './tenancies';
import { getPrismaClientForTenancy } from '@/prisma-client';

const params = { team_id: 'team', user_id: 'user' };
const tx = {
  teamIdentity: { findUnique: vi.fn() },
  teamMember: { findUnique: vi.fn(), create: vi.fn() },
  projectUser: { findUnique: vi.fn() },
};
vi.mock('@/prisma-client', () => ({
  getPrismaClientForTenancy: async () => tx,
  retryTransaction: async (db: typeof tx, run: (db: typeof tx) => Promise<unknown>) => await run(db),
}));
vi.mock('./tenancies', () => ({ getSoleTenancyFromProjectBranch: async () => ({ id: 'tenant', project: { id: 'project' } }) }));
vi.mock('./request-checks', () => ({ ensureUserExists: vi.fn(), lockTeamForUpdate: vi.fn() }));
vi.mock('./team-identity', () => ({ removeManagedMembership: vi.fn() }));
vi.mock('./external-db-sync', () => ({ withExternalDbSyncUpdate: (data: object) => data }));
vi.mock('./permissions', () => ({ grantDefaultTeamPermissions: async () => ({ grantedPermissionIds: [] }) }));
vi.mock('./workflows/events', () => ({ enqueueWorkflowEvent: vi.fn() }));
vi.mock('./webhooks', () => ({ sendTeamMembershipCreatedWebhook: vi.fn() }));
vi.mock('@/utils/background-tasks', () => ({ runAsynchronouslyAndWaitUntil: vi.fn() }));
vi.mock('@/route-handlers/crud-handler', () => ({ createCrudHandlers: vi.fn() }));

beforeEach(() => {
  vi.resetAllMocks();
  tx.projectUser.findUnique.mockResolvedValue({ projectUserId: params.user_id });
});

it.each([
  { requireSso: true, scimTokenHash: null, error: /requires SSO/ },
  { requireSso: false, scimTokenHash: 'hash', error: /SCIM/ },
])('preserves an invitation when enrollment changes before the lock: $error', async ({ error, ...policy }) => {
  const tenancy = await getSoleTenancyFromProjectBranch('project', 'main');
  const db = await getPrismaClientForTenancy(tenancy);
  const claimInvitation = vi.fn(async () => undefined);
  const accept = () => createTeamMembership(tenancy, params, { claimInvitation });
  await checkInvitationAcceptance(db, tenancy.id, params.team_id, params.user_id);
  vi.mocked(lockTeamForUpdate).mockImplementationOnce(async () => {
    tx.teamIdentity.findUnique.mockResolvedValue(policy);
  });
  await expect(accept()).rejects.toThrow(error);
  expect(claimInvitation).not.toHaveBeenCalled();
  expect(tx.teamMember.create).not.toHaveBeenCalled();

  tx.teamIdentity.findUnique.mockResolvedValue(null);
  await expect(accept()).resolves.toEqual(params);
  expect(claimInvitation).toHaveBeenCalledTimes(1);
  expect(claimInvitation).toHaveBeenCalledWith(tx);
  expect(tx.teamMember.create).toHaveBeenCalledOnce();
});

it('does not enroll a user when a competing acceptance claimed the invitation', async () => {
  const tenancy = await getSoleTenancyFromProjectBranch('project', 'main');
  await expect(createTeamMembership(tenancy, params, {
    async claimInvitation() {
      throw new Error('Already claimed');
    },
  })).rejects.toThrow('Already claimed');
  expect(tx.teamMember.create).not.toHaveBeenCalled();
});

it('claims an existing managed member’s invitation without creating another membership', async () => {
  const tenancy = await getSoleTenancyFromProjectBranch('project', 'main');
  tx.teamMember.findUnique.mockResolvedValue({ teamId: params.team_id });
  tx.teamIdentity.findUnique.mockResolvedValue({ requireSso: true });
  const claimInvitation = vi.fn(async () => undefined);
  await createTeamMembership(tenancy, params, { claimInvitation });
  expect(claimInvitation).toHaveBeenCalledTimes(1);
  expect(claimInvitation).toHaveBeenCalledWith(tx);
  expect(tx.teamMember.create).not.toHaveBeenCalled();
});

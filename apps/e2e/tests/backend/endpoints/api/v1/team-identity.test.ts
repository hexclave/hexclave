import { it } from '../../../../helpers';
import { Auth, Project, Team, backendContext, createMailbox, niceBackendFetch } from '../../../backend-helpers';

const provider = {
  type: 'custom_oidc', isShared: false, allowSignIn: true,
  displayName: 'Example Identity', clientId: 'example-client',
  clientSecret: 'test-secret', issuerUrl: 'https://login.example.com',
};
const policy = { provider_id: 'work', require_sso: true, auto_join: true, default_permission_ids: ['$read_members'] };

it('authorizes the provider assignment separately from team administration and pins the issuer', async ({ expect }) => {
  await Project.createAndSwitch();
  await Project.updateConfig({ 'auth.oauth.providers.work': provider });
  await Auth.fastSignUp();
  const { teamId } = await Team.createWithCurrentAsCreator();
  const { teamId: other } = await Team.create();
  const path = `/api/v1/teams/${teamId}/identity`;
  const lookup = '/api/v1/teams/sso-provider?provider_id=work';
  const noProvider = { ...policy, provider_id: null, require_sso: false, auto_join: false, default_permission_ids: [] };
  expect((await niceBackendFetch(path, { accessType: 'client', method: 'PUT', body: noProvider })).status).toBe(200);
  expect((await niceBackendFetch(lookup, { accessType: 'client' })).body).toEqual({ provider: null });
  expect((await niceBackendFetch(path, { accessType: 'client', method: 'PUT', body: policy })).status).toBe(403);
  expect((await niceBackendFetch(path, { accessType: 'server', method: 'PUT', body: { ...policy, provider_id: 'google' } })).status).toBe(400);
  expect((await niceBackendFetch(path, { accessType: 'server', method: 'PUT', body: { ...policy, default_permission_ids: ['does-not-exist'] } })).status).toBe(400);
  expect((await niceBackendFetch(path, { accessType: 'server', method: 'PUT', body: policy })).body).toMatchObject({ ...policy, provider_changed: false });
  expect((await niceBackendFetch(lookup, { accessType: 'client' })).body).toEqual({ provider: { id: 'work', display_name: 'Example Identity' } });
  expect((await niceBackendFetch(`/api/v1/teams/${other}/identity`, { accessType: 'server', method: 'PUT', body: policy })).status).toBe(409);
  expect((await niceBackendFetch(`${path}/scim-token`, { accessType: 'server', method: 'POST' })).status).toBe(200);
  const replacement = { ...provider, issuerUrl: 'https://second.example.com' };
  await Project.updateConfig({ 'auth.oauth.providers.work': replacement });
  expect((await niceBackendFetch(lookup, { accessType: 'client' })).body).toEqual({ provider: null });
  const reviewed = (await niceBackendFetch(path, { accessType: 'server' })).body;
  expect(reviewed.provider_changed).toBe(true);
  expect(reviewed.provider_review).toEqual({ issuer_url: replacement.issuerUrl, client_id: replacement.clientId, fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/) });
  expect((await niceBackendFetch(path, { accessType: 'server', method: 'PUT', body: policy })).status).toBe(409);
  const confirm = { ...policy, auto_join: false, confirm_provider_change: true };
  expect((await niceBackendFetch(path, { accessType: 'server', method: 'PUT', body: confirm })).status).toBe(409);
  await Project.updateConfig({ 'auth.oauth.providers.work': { ...replacement, clientId: 'another-client' } });
  const approve = (fingerprint: string) => niceBackendFetch(path, { accessType: 'server', method: 'PUT', body: { ...confirm, expected_provider_fingerprint: fingerprint } });
  expect((await approve(reviewed.provider_review.fingerprint)).status).toBe(409);
  const latest = (await niceBackendFetch(path, { accessType: 'server' })).body;
  expect(latest).toMatchObject({ provider_changed: true, scim_enabled: true, provider_review: { client_id: 'another-client' } });
  expect((await approve(latest.provider_review.fingerprint)).body).toMatchObject({ provider_changed: false, provider_review: null, scim_enabled: false });
  expect((await approve(reviewed.provider_review.fingerprint)).status).toBe(409);
});

it('locks only the managed team for non-SSO sessions, including existing sessions and selected team metadata', async ({ expect }) => {
  await Project.createAndSwitch();
  await Project.updateConfig({ 'auth.oauth.providers.work': provider });
  await Auth.fastSignUp();
  const { teamId } = await Team.createWithCurrentAsCreator();
  const { teamId: other } = await Team.createWithCurrentAsCreator();
  const path = `/api/v1/teams/${teamId}`;
  const client = { accessType: 'client' } as const;
  const select = { ...client, method: 'PATCH', body: { selected_team_id: teamId } } as const;
  expect((await niceBackendFetch('/api/v1/users/me', select)).status).toBe(200);
  expect((await niceBackendFetch(path, { accessType: 'server', method: 'PATCH', body: { client_read_only_metadata: { private: 'value' } } })).status).toBe(200);
  expect((await niceBackendFetch(`${path}/identity`, { accessType: 'server', method: 'PUT', body: policy })).status).toBe(200);
  expect((await niceBackendFetch(`${path}/identity/access`, client)).body).toEqual({ allowed: false, provider_id: 'work', require_sso: true, sso_verified: false });
  expect((await niceBackendFetch(`/api/v1/teams/${other}/identity/access`, client)).body.allowed).toBe(true);
  expect((await niceBackendFetch(path, client)).status).toBe(403);
  expect((await niceBackendFetch(`/api/v1/team-member-profiles?team_id=${teamId}`, client)).status).toBe(403);
  expect((await niceBackendFetch(`/api/v1/team-permissions?team_id=${teamId}&user_id=me`, client)).body.items).toEqual([]);
  expect((await niceBackendFetch('/api/v1/users/me', client)).body).toMatchObject({ selected_team_id: null, selected_team: null });
  expect((await niceBackendFetch('/api/v1/users/me', select)).status).toBe(403);
  expect((await niceBackendFetch(`/api/v1/teams?user_id=me&query=${teamId}`, client)).body.items).toMatchObject([{ id: teamId, client_read_only_metadata: null }]);
  expect((await niceBackendFetch(`${path}/identity/scim-token`, { ...client, method: 'POST' })).status).toBe(403);
  expect((await niceBackendFetch(`/api/v1/teams/${other}`, client)).status).toBe(200);
});

for (const mode of ['code', 'id']) {
  it(`rejects an invitation by ${mode} sent before the team required SSO`, async ({ expect }) => {
    await Project.createAndSwitch();
    await Project.updateConfig({ 'auth.oauth.providers.work': provider });
    await Auth.fastSignUp();
    const { teamId } = await Team.createWithCurrentAsCreator();
    const mailbox = createMailbox();
    backendContext.set({ userAuth: null });
    const sendTeamInvitationResponse = await niceBackendFetch('/api/v1/team-invitations/send-code', {
      accessType: 'server', method: 'POST',
      body: { email: mailbox.emailAddress, team_id: teamId, callback_url: 'http://localhost:12345/some-callback-url' },
    });
    expect(sendTeamInvitationResponse.status).toBe(200);
    expect((await niceBackendFetch(`/api/v1/teams/${teamId}/identity`, {
      accessType: 'server', method: 'PUT', body: policy,
    })).status).toBe(200);
    backendContext.set({ mailbox, userAuth: null });
    const messages = await mailbox.waitForMessagesWithSubject('join');
    const code = messages.at(-1)?.body?.text.match(/[?&]code=([a-zA-Z0-9_-]+)/)?.[1];
    expect(code).toBeTruthy();
    const accept = async () => mode === 'code'
      ? await niceBackendFetch('/api/v1/team-invitations/accept', { accessType: 'client', method: 'POST', body: { code } })
      : await niceBackendFetch(`/api/v1/team-invitations/${sendTeamInvitationResponse.body.id}/accept?user_id=me`, { accessType: 'client', method: 'POST' });
    if (mode === 'code') {
      expect((await accept()).status).toBe(401);
      const check = await niceBackendFetch('/api/v1/team-invitations/accept/check-code', {
        accessType: 'client', method: 'POST', body: { code },
      });
      expect(check).toMatchObject({ status: 200, body: { is_code_valid: true } });
    }
    const { userId } = await Auth.fastSignUp({ primary_email: mailbox.emailAddress, primary_email_verified: true });
    expect((await accept()).status).toBe(409);
    const members = await niceBackendFetch(`/api/v1/users?team_id=${teamId}`, { accessType: 'server' });
    expect(members.status).toBe(200);
    expect(members.body.items).not.toContainEqual(expect.objectContaining({ id: userId }));
    expect((await niceBackendFetch(`/api/v1/teams/${teamId}/identity`, {
      accessType: 'server', method: 'PUT', body: { ...policy, require_sso: false },
    })).status).toBe(200);
    expect((await accept()).status).toBe(200);
  });
}

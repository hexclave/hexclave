import OAuth2Server, { InvalidGrantError, Request, Response } from "@node-oauth/oauth2-server";
import { createHash } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import { OAuthModel } from "./model";
import { getOidcSignInProof } from "./team-sso";
import { validateUserInfo } from "./utils";

const mock = vi.hoisted(() => {
  const tenancy = { id: "tenancy", project: { id: "project" }, branchId: "branch" };
  const session = { id: "issued-session", projectUserId: "user", refreshToken: "issued-token" };
  const code = { create: vi.fn(), findUnique: vi.fn(), delete: vi.fn() };
  const prisma = {
    projectUserAuthorizationCode: code,
    projectUserRefreshToken: {
      findUnique: vi.fn(async () => session),
      updateManyAndReturn: vi.fn(async () => [session]),
      upsert: vi.fn(),
    },
    projectUser: { findUniqueOrThrow: vi.fn(async () => ({ projectUserId: "user", requiresTotpMfa: false })) },
  };
  return { tenancy, session, code, prisma, createSession: vi.fn(async () => session), grant: vi.fn(), sign: vi.fn(async () => "access-token"), mfa: vi.fn(async () => new Error("MFA required")), pending: vi.fn() };
});

vi.mock("@/generated/prisma/client", () => ({ Prisma: { PrismaClientKnownRequestError: class extends Error {} } }));
vi.mock("@/app/api/latest/auth/mfa/sign-in/verification-code-handler", () => ({ createMfaRequiredError: mock.mfa }));
vi.mock("@/app/api/latest/users/crud", () => ({ usersCrudHandlers: { adminRead: vi.fn() } }));
vi.mock("@/lib/external-db-sync", () => ({ withExternalDbSyncUpdate: (data: object) => data }));
vi.mock("@/lib/internal-api-keys", () => ({ checkApiKeySet: async () => ({ status: "ok" }) }));
vi.mock("@/lib/oauth-pending-actions", () => ({ applyPendingOAuthAction: mock.pending }));
vi.mock("@/lib/redirect-urls", () => ({ getOAuthRedirectUrisForTenancy: () => ["https://app.example.com/cb"], validateRedirectUrl: () => true }));
vi.mock("@/lib/team-identity", () => ({ completeTeamSso: mock.grant }));
vi.mock("@/lib/tenancies", () => ({
  DEFAULT_BRANCH_ID: "default",
  getSoleTenancyFromProjectBranch: async (_projectId: string, branchId: string) => ({ ...mock.tenancy, branchId }),
  getTenancy: async () => mock.tenancy,
}));
vi.mock("@/lib/tokens", () => ({
  createRefreshTokenObj: mock.createSession,
  isRefreshTokenValid: async () => true,
  generateAccessTokenFromRefreshTokenIfValid: mock.sign,
}));
vi.mock("@/prisma-client", () => ({
  globalPrismaClient: mock.prisma,
  getPrismaClientForTenancy: async () => mock.prisma,
  retryTransaction: async (client: unknown, callback: (tx: unknown) => Promise<void>) => await callback(client),
}));
vi.mock("./index", () => ({ getProjectBranchFromClientId: (id: string) => id.split("#") }));

const verifier = "a".repeat(43);
const redirectUri = "https://app.example.com/cb";
const flow = { type: "authenticate", providerId: "company", providerFingerprint: "fingerprint" } as const;
const userInfo = validateUserInfo({ accountId: "subject", email: "member@example.com", emailVerified: true });
const proof = getOidcSignInProof(flow, "company", "fingerprint", userInfo);

beforeEach(() => {
  vi.clearAllMocks();
  mock.code.create.mockImplementation(({ data }) => {
    mock.code.findUnique.mockResolvedValue(data);
    mock.code.delete.mockImplementation(async () => {
      mock.code.findUnique.mockResolvedValue(null);
      return data;
    });
  });
});

async function issue(user: OAuth2Server.User = { id: "user", teamSso: proof }) {
  const model = new OAuthModel("https://api.example.com");
  await model.saveAuthorizationCode({
    authorizationCode: "one-use-code", redirectUri, scope: ["legacy"], expiresAt: new Date(Date.now() + 60000),
    codeChallenge: createHash("sha256").update(verifier).digest("base64url"), codeChallengeMethod: "S256",
  }, { id: "project#branch", grants: ["authorization_code"] }, user);
}

async function exchange(codeVerifier = verifier, redirect = redirectUri, clientId = "project#branch") {
  const server = new OAuth2Server({ model: new OAuthModel("https://api.example.com") });
  return await server.token(new Request({
    method: "POST", query: {}, headers: { "content-type": "application/x-www-form-urlencoded", "transfer-encoding": "chunked" },
    body: { client_id: clientId, code: "one-use-code", grant_type: "authorization_code", code_verifier: codeVerifier, redirect_uri: redirect },
  }), new Response());
}

it("only captures sign-ins from the same eligible OIDC provider and only carries verified email", () => {
  expect(proof).toEqual({ providerId: "company", providerFingerprint: "fingerprint", subject: "subject", verifiedEmail: "member@example.com" });
  expect(getOidcSignInProof(flow, "company", "fingerprint", { ...userInfo, emailVerified: false })?.verifiedEmail).toBeNull();
  expect(getOidcSignInProof({ ...flow, type: "link" }, "company", "fingerprint", userInfo)).toBeUndefined();
  expect(getOidcSignInProof(flow, "different", "fingerprint", userInfo)).toBeUndefined();
  expect(getOidcSignInProof(flow, "company", "changed", userInfo)).toBeUndefined();
  expect(getOidcSignInProof(flow, "company", null, userInfo)).toBeUndefined();
});

it("only completes SSO on single-use PKCE redemption with the actual issued session", async () => {
  await issue();
  await expect(exchange("wrong")).rejects.toBeInstanceOf(InvalidGrantError);
  expect(mock.code.delete).not.toHaveBeenCalled();
  expect(mock.grant).not.toHaveBeenCalled();
  const issued = await exchange();
  expect(issued.refreshToken).toBe(mock.session.refreshToken);
  expect(issued.accessToken).toBe("access-token");
  expect(mock.sign).toHaveBeenCalledOnce();
  expect(mock.sign.mock.invocationCallOrder[0]).toBeGreaterThan(mock.grant.mock.invocationCallOrder[0]);
  expect(mock.prisma.projectUserRefreshToken.updateManyAndReturn).toHaveBeenCalledWith(expect.objectContaining({
    where: { tenancyId: mock.tenancy.id, ...mock.session, isImpersonation: false },
  }));
  expect(mock.grant).toHaveBeenCalledWith(mock.prisma, { tenancy: mock.tenancy, projectUserId: "user", refreshTokenId: mock.session.id, teamSso: proof });
  await expect(exchange()).rejects.toBeInstanceOf(InvalidGrantError);
  expect(mock.grant).toHaveBeenCalledTimes(1);
});

it("never grants on a bad redirect even after the code is consumed", async () => {
  await issue();
  await expect(exchange(verifier, "https://app.example.com/wrong")).rejects.toThrow(/redirect_uri/);
  expect(mock.grant).not.toHaveBeenCalled();
});

it("cannot exchange another branch's code even with the right verifier", async () => {
  await issue();
  await expect(exchange(verifier, redirectUri, "project#other")).rejects.toBeInstanceOf(InvalidGrantError);
  expect(mock.code.delete).not.toHaveBeenCalled();
  expect(mock.grant).not.toHaveBeenCalled();
});

it("does not attach proof to a cross-domain handoff or explicit link", async () => {
  await issue({ id: "user", teamSso: proof, refreshTokenId: mock.session.id });
  await exchange();
  await issue({ id: "user", teamSso: proof, pendingOAuthAction: {
    type: "link", providerId: "company", providerAccountId: "subject", email: null,
    providerTokens: { accessToken: "provider-token", refreshToken: null, accessTokenExpiresAtMillis: null, scopes: [] },
  } });
  await exchange();
  expect(mock.pending).toHaveBeenCalledOnce();
  expect(mock.grant).not.toHaveBeenCalled();
});

it("challenges MFA instead of proving the pre-MFA session", async () => {
  mock.prisma.projectUser.findUniqueOrThrow.mockResolvedValueOnce({ projectUserId: "user", requiresTotpMfa: true });
  await issue();
  await expect(exchange()).rejects.toThrow(/MFA required/);
  expect(mock.sign).not.toHaveBeenCalled();
  expect(mock.mfa).toHaveBeenCalledWith(expect.objectContaining({ method: "oauth", teamSso: proof, userId: "user" }));
  expect(mock.grant).not.toHaveBeenCalled();
});

it("does not recreate a revoked session or grant its replacement", async () => {
  mock.prisma.projectUserRefreshToken.updateManyAndReturn.mockResolvedValueOnce([]);
  await issue();
  await expect(exchange()).rejects.toThrow(/refresh token/i);
  expect(mock.createSession).toHaveBeenCalledOnce();
  expect(mock.sign).not.toHaveBeenCalled();
  expect(mock.grant).not.toHaveBeenCalled();
});

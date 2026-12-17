import { usersCrudHandlers } from '@/app/api/latest/users/crud';
import { withExternalDbSyncUpdate } from '@/lib/external-db-sync';
import { getPrismaClientForTenancy, globalPrismaClient, rawQuery, RawQuery } from '@/prisma-client';
import { KnownErrors } from '@hexclave/shared';
import type { UsersCrud } from "@hexclave/shared/dist/interface/crud/users";
import type { RestrictedReason } from "@hexclave/shared/dist/schema-fields";
import { restrictedReasonSchema, yupBoolean, yupNumber, yupObject, yupString } from "@hexclave/shared/dist/schema-fields";
import { AccessTokenPayload } from '@hexclave/shared/dist/sessions';
import { generateSecureRandomString } from '@hexclave/shared/dist/utils/crypto';
import { getEnvVariable } from '@hexclave/shared/dist/utils/env';
import { captureError, HexclaveAssertionError, throwErr } from '@hexclave/shared/dist/utils/errors';
import { decodeJwtAlgorithm, getPrivateJwks, getPublicJwkSet, signJWT, verifyJWT } from '@hexclave/shared/dist/utils/jwt';
import { isJwtSigningAlgorithm, isRsaJwtSigningAlgorithm, type JwtSigningAlgorithm } from '@hexclave/shared/dist/utils/jwt-algorithms';
import { Result } from '@hexclave/shared/dist/utils/results';
import { traceSpan } from '@hexclave/shared/dist/utils/telemetry';
import { turnstileResultValues } from '@hexclave/shared/dist/utils/turnstile';
import * as jose from 'jose';
import { JOSEAlgNotAllowed, JOSEError, JWTExpired } from 'jose/errors';
import { getEndUserIpInfoForEvent, logEvent, SystemEventTypes } from './events';
import { getBillingTeamId } from './plan-entitlements';
import { CLOUD_HOST_PAIRS } from './request-api-url';
import { getRenderedProjectConfigQuery } from './config';
import { getAccessTokenExpirationTime, getAcceptedJwtSigningAlgorithms, getProjectJwtKeyScope, getRetiredJwtSigningAlgorithmsQuery, type RetiredJwtSigningAlgorithm } from './jwt-signing-algorithm-transitions';
import { Tenancy } from './tenancies';

export const MAX_AUTH_SESSION_EXPIRATION_MS = 1000 * 60 * 60 * 24 * 367;

export const authorizationHeaderSchema = yupString().matches(/^StackSession [^ ]+$/);

const accessTokenSchema = yupObject({
  projectId: yupString().defined(),
  userId: yupString().defined(),
  branchId: yupString().defined(),
  refreshTokenId: yupString().optional(),
  exp: yupNumber().defined(),
  isAnonymous: yupBoolean().defined(),
  isRestricted: yupBoolean().defined(),
  restrictedReason: restrictedReasonSchema.nullable().defined(),
}).defined();

export const oauthCookieSchema = yupObject({
  tenancyId: yupString().defined(),
  publishableClientKey: yupString().defined(),
  innerCodeVerifier: yupString().defined(),
  redirectUri: yupString().defined(),
  scope: yupString().defined(),
  state: yupString().defined(),
  grantType: yupString().defined(),
  codeChallenge: yupString().defined(),
  codeChallengeMethod: yupString().defined(),
  responseType: yupString().defined(),
  type: yupString().oneOf(['authenticate', 'link']).defined(),
  projectUserId: yupString().optional(),
  providerScope: yupString().optional(),
  errorRedirectUrl: yupString().optional(),
  afterCallbackRedirectUrl: yupString().optional(),
  // TODO next-release: make these .defined() once all deployments write these fields into the cookie
  turnstileResult: yupString().oneOf(turnstileResultValues).optional(),
  turnstileVisibleChallengeResult: yupString().oneOf(turnstileResultValues).optional(),
  responseMode: yupString().oneOf(['json', 'redirect']).optional(),
  // The host-derived API URL of the request that started /authorize. The
  // browser-redirect CSRF cookie is host-scoped to that host, but the OAuth
  // `redirect_uri` (and thus the callback host) is now config-derived and can be
  // a sibling brand. The callback uses this to detect a legitimate cross-host
  // landing and skip the cookie check (server-side state + outer PKCE still
  // apply). Optional for in-flight flows started before this field existed.
  authorizeApiUrl: yupString().optional(),
});

type UserType = 'normal' | 'restricted' | 'anonymous';

// `apiUrl` is the host-derived API URL for the request that triggered token
// signing — see `getApiUrlForRequest` in `request-api-url.ts`. The resulting
// `iss` claim matches the host the customer's SDK targeted, so a customer on
// `api.stack-auth.com` keeps seeing `iss: https://api.stack-auth.com/...`
// tokens forever (until they explicitly migrate their SDK to a host that
// resolves to `api.hexclave.com`).
const getIssuer = (projectId: string, userType: UserType, apiUrl: string) => {
  const suffix = userType === 'anonymous' ? '-anonymous-users' : userType === 'restricted' ? '-restricted-users' : '';
  const url = new URL(`/api/v1/projects${suffix}/${projectId}`, apiUrl);
  return url.toString();
};
// Hexclave rebrand: api.stack-auth.com ↔ api.hexclave.com. During the domain transition a
// backend served from one host must keep validating tokens issued under the other, so the
// validator accepts the issuer under both hosts. Signing picks the issuer host per request
// from `getApiUrlForRequest`, so a token's `iss` follows the SDK's configured host. See
// RENAME-TO-HEXCLAVE.md (Tier 0, JWT) and the `CLOUD_HOST_PAIRS` source-of-truth in
// `request-api-url.ts` for the canonical list of paired hosts. Use a Map (not a plain
// object) for the dynamic host lookup — avoids any chance of a prototype-key collision
// when the input host comes from an attacker-controlled JWT.
const issuerHostAliases = new Map<string, string>(
  CLOUD_HOST_PAIRS.flatMap(([stackAuthHost, hexclaveHost]) => [
    [stackAuthHost, hexclaveHost],
    [hexclaveHost, stackAuthHost],
  ]),
);
// Validation accepts both the primary issuer (derived from the deployment's
// `NEXT_PUBLIC_STACK_API_URL` so existing single-host self-hosters keep working)
// and its alias host, so a token minted under one cloud brand validates against
// either backend host.
const getAllowedIssuers = (projectId: string, userType: UserType): string[] => {
  const issuer = getIssuer(projectId, userType, getEnvVariable("NEXT_PUBLIC_STACK_API_URL"));
  const aliasHost = issuerHostAliases.get(new URL(issuer).host);
  if (!aliasHost) return [issuer];
  const aliasedUrl = new URL(issuer);
  aliasedUrl.host = aliasHost;
  return [issuer, aliasedUrl.toString()];
};
const getAudience = (projectId: string, userType: UserType) => {
  // TODO: make the audience a URL, and encode the user type in a better way
  return userType === 'anonymous' ? `${projectId}:anon` : userType === 'restricted' ? `${projectId}:restricted` : projectId;
};

const getUserType = (isAnonymous: boolean, isRestricted: boolean): UserType => {
  if (isAnonymous) return 'anonymous';
  if (isRestricted) return 'restricted';
  return 'normal';
};

type ProjectJwtSigningInfo = {
  /** The algorithm new access tokens are signed with. */
  algorithm: JwtSigningAlgorithm,
  /** Algorithms the project used before, and until when tokens signed with them are accepted. */
  retiredAlgorithms: RetiredJwtSigningAlgorithm[],
};

async function getProjectJwtSigningInfo(projectId: string): Promise<ProjectJwtSigningInfo> {
  // one database round trip for both queries
  const [projectConfigPromise, retiredAlgorithms] = await rawQuery(globalPrismaClient, RawQuery.all([
    getRenderedProjectConfigQuery({ projectId }),
    getRetiredJwtSigningAlgorithmsQuery(getProjectJwtKeyScope(projectId)),
  ] as const));
  const projectConfig = await projectConfigPromise;
  return { algorithm: projectConfig.project.jwtSigningAlgorithm, retiredAlgorithms };
}

function getAcceptedProjectJwtSigningAlgorithms(info: ProjectJwtSigningInfo) {
  return getAcceptedJwtSigningAlgorithms({ signingAlgorithm: info.algorithm, retiredAlgorithms: info.retiredAlgorithms, now: new Date() });
}

/**
 * Returns the algorithm a project currently signs access tokens with, and all algorithms whose tokens it still accepts
 * (with the time until which they're accepted).
 */
export async function getProjectJwtSigningStatus(projectId: string) {
  const info = await getProjectJwtSigningInfo(projectId);
  return {
    signingAlgorithm: info.algorithm,
    acceptedAlgorithms: getAcceptedProjectJwtSigningAlgorithms(info),
  };
}

// Caches the signing info of projects for a short time, so verifying access tokens doesn't need a database query on
// every request. Only info that accepted a token is cached, and tokens are only rejected after re-fetching the info, so
// a newly configured algorithm is accepted immediately and unknown projects can't evict cache entries. A stale entry can
// keep accepting the previous algorithm for at most the TTL after a switch, which is shorter than every transition
// period (see `getAccessTokenAlgorithmTransitionMs`); retired algorithms expire at a fixed point in time, so a stale
// entry never extends their transition period.
const projectJwtSigningInfoCache = new Map<string, { info: ProjectJwtSigningInfo, expiresAt: number }>();
const projectJwtSigningInfoCacheTtlMs = 30_000;
const maxProjectJwtSigningInfoCacheSize = 10_000;

async function isAlgorithmAcceptedForProject(projectId: string, algorithm: JwtSigningAlgorithm): Promise<boolean> {
  const isAccepted = (info: ProjectJwtSigningInfo) => getAcceptedProjectJwtSigningAlgorithms(info).some((accepted) => accepted.algorithm === algorithm);
  const cached = projectJwtSigningInfoCache.get(projectId);
  if (cached && cached.expiresAt > Date.now() && isAccepted(cached.info)) return true;

  const info = await getProjectJwtSigningInfo(projectId);
  projectJwtSigningInfoCache.delete(projectId);
  if (!isAccepted(info)) return false;
  if (projectJwtSigningInfoCache.size >= maxProjectJwtSigningInfoCacheSize) {
    projectJwtSigningInfoCache.delete(projectJwtSigningInfoCache.keys().next().value!);
  }
  projectJwtSigningInfoCache.set(projectId, { info, expiresAt: Date.now() + projectJwtSigningInfoCacheTtlMs });
  return true;
}

/**
 * Returns the algorithm new access tokens of the project are signed with. Like the access token verification, this may
 * be up to 30 seconds out of date, which is much shorter than the transition period after a switch.
 */
export async function getProjectJwtSigningAlgorithm(projectId: string): Promise<JwtSigningAlgorithm> {
  const cached = projectJwtSigningInfoCache.get(projectId);
  if (cached && cached.expiresAt > Date.now()) return cached.info.algorithm;
  return (await getProjectJwtSigningInfo(projectId)).algorithm;
}

/**
 * Returns the public JWKS of a project, and how long it may be cached. It contains the keys of all algorithms the
 * project currently accepts, with the signing algorithm's keys first.
 */
export async function getPublicProjectJwkSet(projectId: string, options: { allowRestricted: boolean, allowAnonymous: boolean }) {
  const signingInfo = await getProjectJwtSigningInfo(projectId);
  const algorithms = getAcceptedProjectJwtSigningAlgorithms(signingInfo).map((accepted) => accepted.algorithm);
  const userTypes: UserType[] = [
    'normal',
    ...options.allowRestricted ? ['restricted' as const] : [],
    ...options.allowAnonymous ? ['anonymous' as const] : [],
  ];
  // derive in parallel (RSA keys are slow to derive), but keep the order: signing algorithm first, then by user type
  const privateJwks = (await Promise.all(algorithms.flatMap((algorithm) => userTypes.map(
    (userType) => getPrivateJwks({ audience: getAudience(projectId, userType), algorithm }),
  )))).flat();
  return {
    jwkSet: await getPublicJwkSet(privateJwks),
    // Shorter than every transition period, so verifiers that honor the cache headers drop the keys of a retired
    // algorithm soon after the backend stops accepting it, and pick up the keys of a new algorithm soon after a switch
    cacheMaxAgeSeconds: 300,
  };
}

export async function decodeAccessToken(accessToken: string, { allowAnonymous, allowRestricted, expectedProjectId }: {
  allowAnonymous: boolean,
  allowRestricted: boolean,
  /**
   * If the caller already knows which project the token must belong to, RSA-signed tokens for other projects are rejected
   * without deriving their (expensive) keys.
   */
  expectedProjectId?: string,
}) {
  return await traceSpan("decoding access token", async (span) => {

    if (allowAnonymous && !allowRestricted) {
      throw new HexclaveAssertionError("If allowAnonymous is true, allowRestricted must also be true");
    }

    let payload: jose.JWTPayload;
    let decoded: jose.JWTPayload | undefined;
    let aud: string | undefined;

    try {
      decoded = jose.decodeJwt(accessToken);
      aud = decoded.aud?.toString() ?? "";

      // Determine allowed issuers based on what types of tokens we accept
      const projectId = aud.split(":")[0];
      const allowedIssuers = [
        ...getAllowedIssuers(projectId, 'normal'),
        ...(allowRestricted ? getAllowedIssuers(projectId, 'restricted') : []),
        ...(allowAnonymous ? getAllowedIssuers(projectId, 'anonymous') : []),
      ];

      // Signing keys are derived per audience, and both the audience and the algorithm are still unverified at this
      // point. Projects only accept tokens signed with their current algorithm, and with algorithms they switched away
      // from less than an access token lifetime ago (see jwt-signing-algorithm-transitions.tsx).
      const alg = decodeJwtAlgorithm(accessToken);
      const isProjectAudience = (['normal', 'restricted', 'anonymous'] as const).some((userType) => getAudience(projectId, userType) === aud);
      if (!isJwtSigningAlgorithm(alg) || !isProjectAudience) {
        throw new JOSEAlgNotAllowed("JWT algorithm or audience is not allowed");
      }
      if (isRsaJwtSigningAlgorithm(alg)) {
        // RSA keys are expensive to derive, so make sure the project actually uses the algorithm before deriving its key
        const isExpectedProject = expectedProjectId === undefined || expectedProjectId === projectId;
        if (!isExpectedProject || !await isAlgorithmAcceptedForProject(projectId, alg)) {
          throw new JOSEAlgNotAllowed("JWT algorithm is not allowed");
        }
      }

      payload = await verifyJWT({
        allowedIssuers,
        jwt: accessToken,
        allowedAlgorithms: [alg],
      });

      // EC keys are cheap to derive, so the signature is verified before looking up the project's configuration; this
      // way, only validly signed tokens can cause a lookup
      if (!isRsaJwtSigningAlgorithm(alg) && !await isAlgorithmAcceptedForProject(projectId, alg)) {
        throw new JOSEAlgNotAllowed("JWT algorithm is not allowed");
      }
    } catch (error) {
      if (error instanceof JWTExpired) {
        const error = new KnownErrors.AccessTokenExpired(
          decoded?.exp ? new Date(decoded.exp * 1000) : undefined,
          decoded?.aud?.toString().split(":")[0],
          decoded?.sub ?? undefined,
          (decoded?.refresh_token_id ?? decoded?.refreshTokenId) as string | undefined,
        );
        console.log(`[Token decode] Access token expired for project ${decoded?.aud?.toString().split(":")[0]}, user ${decoded?.sub}. This is most likely not an issue, but if it happens frequently, it may be a sign of a misconfiguration.`, error);
        return Result.error(error);
      } else if (error instanceof JOSEError) {
        console.warn("Unparsable access token. This might be a user error, but if it happens frequently, it's a sign of a misconfiguration.", { accessToken, error });
        return Result.error(new KnownErrors.UnparsableAccessToken());
      }
      throw error;
    }

    // TODO next-release: Delete the legacy behavior from here
    const isAnonymous = payload.is_anonymous as boolean;
    // Legacy tokens default to non-restricted; also, anonymous users are always restricted
    const isRestricted = (payload.is_restricted as boolean | undefined) ?? isAnonymous;
    // For legacy anonymous tokens, infer restrictedReason as { type: "anonymous" }
    const restrictedReason = (payload.restricted_reason as RestrictedReason | null | undefined)
      ?? (isAnonymous ? { type: "anonymous" as const } : null);

    // Anonymous users must be restricted
    if (isAnonymous && !isRestricted) {
      throw new HexclaveAssertionError("Unparsable access token. User is anonymous but not restricted.", { accessToken, payload });
    }

    // Enforce consistency between isRestricted and restrictedReason
    if (isRestricted && !restrictedReason) {
      throw new HexclaveAssertionError("Unparsable access token. User is restricted but restrictedReason is missing.", { accessToken, payload });
    }
    if (!isRestricted && restrictedReason) {
      throw new HexclaveAssertionError("Unparsable access token. User is not restricted but restrictedReason is present.", { accessToken, payload });
    }

    // Validate audience matches the user type
    if (aud.endsWith(":anon") && !isAnonymous) {
      throw new HexclaveAssertionError("Unparsable access token. Audience is an anonymous audience, but user is not anonymous.", { accessToken, payload });
    } else if (!aud.endsWith(":anon") && isAnonymous) {
      throw new HexclaveAssertionError("Unparsable access token. Audience is not an anonymous audience, but user is anonymous.", { accessToken, payload });
    }
    if (aud.endsWith(":restricted") && !isRestricted) {
      throw new HexclaveAssertionError("Unparsable access token. User is not restricted, but audience is a restricted audience.", { accessToken, payload });
    } else if (!aud.endsWith(":restricted") && isRestricted && !isAnonymous) {
      throw new HexclaveAssertionError("Unparsable access token. Audience is not a restricted audience, but user is restricted.", { accessToken, payload });
    }

    const branchId = payload.branch_id ?? payload.branchId;
    if (branchId !== "main") {
      // TODO instead, we should check here that the aud is `projectId#branch` instead
      throw new HexclaveAssertionError("Branch ID !== main not currently supported.");
    }

    const result = await accessTokenSchema.validate({
      projectId: aud.split(":")[0],
      userId: payload.sub,
      branchId: branchId,
      refreshTokenId: payload.refresh_token_id ?? payload.refreshTokenId,
      exp: payload.exp,
      isAnonymous,
      isRestricted,
      restrictedReason,
    });

    return Result.ok(result);
  });
}

type RefreshTokenOptions = {
  tenancy: Tenancy,
  refreshTokenObj: null | {
    projectUserId: string,
    id: string,
    expiresAt: Date | null,
  },
};

type GenerateAccessTokenOptions = RefreshTokenOptions & {
  // Host-derived API URL — gets baked into the new access token's `iss` claim
  // so the issuer host matches the SDK's configured host. Callers from a route
  // handler should pass `getApiUrlForRequest(fullReq)`; callers from a non-
  // request context (background jobs, etc.) should fall back to the
  // deployment's `NEXT_PUBLIC_STACK_API_URL`.
  apiUrl: string,
};

async function generateAccessTokenForUser(options: {
  tenancy: Tenancy,
  projectUserId: string,
  sessionId: string,
  user: UsersCrud["Admin"]["Read"],
  apiUrl: string,
  expirationTime?: string | Date,
}) {
  const payload: Omit<AccessTokenPayload, "iss" | "aud" | "iat"> = {
    sub: options.projectUserId,
    project_id: options.tenancy.project.id,
    branch_id: options.tenancy.branchId,
    refresh_token_id: options.sessionId,
    role: 'authenticated',
    name: options.user.display_name,
    email: options.user.primary_email,
    email_verified: options.user.primary_email_verified,
    selected_team_id: options.user.selected_team_id,
    signed_up_at: Math.floor(options.user.signed_up_at_millis / 1000),
    is_anonymous: options.user.is_anonymous,
    is_restricted: options.user.is_restricted,
    restricted_reason: options.user.restricted_reason,
    requires_totp_mfa: options.user.requires_totp_mfa,
  };

  try {
    await accessTokenSchema.validate({
      projectId: options.tenancy.project.id,
      userId: options.projectUserId,
      branchId: options.tenancy.branchId,
      refreshTokenId: options.sessionId,
      exp: 0,
      isAnonymous: options.user.is_anonymous,
      isRestricted: options.user.is_restricted,
      restrictedReason: options.user.restricted_reason,
    });
  } catch (error) {
    captureError("generated-access-token-payload-does-not-fit-the-access-token-schema", new HexclaveAssertionError("Generated access token payload does not fit the accessTokenSchema. This is a bug — the token data is inconsistent.", { cause: error, payload }));
  }

  const userType = getUserType(options.user.is_anonymous, options.user.is_restricted);
  return await signJWT({
    issuer: getIssuer(options.tenancy.project.id, userType, options.apiUrl),
    audience: getAudience(options.tenancy.project.id, userType),
    expirationTime: options.expirationTime ?? getAccessTokenExpirationTime(),
    payload,
    algorithm: options.tenancy.config.project.jwtSigningAlgorithm,
  });
}

/**
 * Validates a refresh token and returns the user if valid.
 * This function has NO side effects - it doesn't log events or update timestamps.
 * Use this when you just need to check validity without triggering analytics.
 *
 * @returns The user object if the token is valid, null otherwise.
 */
async function validateRefreshTokenAndGetUser(options: RefreshTokenOptions) {
  if (!options.refreshTokenObj) {
    return null;
  }

  if (options.refreshTokenObj.expiresAt && options.refreshTokenObj.expiresAt < new Date()) {
    return null;
  }

  try {
    const user = await usersCrudHandlers.adminRead({
      tenancy: options.tenancy,
      user_id: options.refreshTokenObj.projectUserId,
      allowedErrorTypes: [KnownErrors.UserNotFound],
    });
    return user;
  } catch (error) {
    if (error instanceof KnownErrors.UserNotFound) {
      // The user was deleted — their refresh token still exists because we don't cascade deletes across source-of-truth/global tables.
      // => refresh token is invalid
      return null;
    }
    throw error;
  }
}

/**
 * Checks if a refresh token is valid.
 */
export async function isRefreshTokenValid(options: RefreshTokenOptions) {
  return !!(await validateRefreshTokenAndGetUser(options));
}

/**
 * Generates an access token from a refresh token if the token is valid.
 *
 * This function has side effects:
 * - Updates last active timestamps on the user and session
 * - Logs session activity and token refresh events for analytics
 *
 * @returns The access token string if valid, null otherwise.
 */
export async function generateAccessTokenFromRefreshTokenIfValid(options: GenerateAccessTokenOptions) {
  const user = await validateRefreshTokenAndGetUser(options);
  if (!user || !options.refreshTokenObj) {
    return null;
  }

  // Update last active at on user and session
  const now = new Date();
  const prisma = await getPrismaClientForTenancy(options.tenancy);

  // Get end user IP info for session tracking and event logging
  const ipInfo = await getEndUserIpInfoForEvent();

  // updateMany (instead of update) so a concurrent sign-out / session revocation
  // that deletes the row between the caller's read and this write does not
  // surface as a P2025 500. Update the refresh-token row first so a revoked
  // session stops before touching projectUser.lastActiveAt.
  const refreshTokenUpdate = await globalPrismaClient.projectUserRefreshToken.updateMany({
    where: {
      tenancyId: options.tenancy.id,
      id: options.refreshTokenObj.id,
    },
    data: withExternalDbSyncUpdate({
      lastActiveAt: now,
      lastActiveAtIpInfo: ipInfo ?? undefined,
    }),
  });
  if (refreshTokenUpdate.count === 0) return null;

  const projectUserUpdate = await prisma.projectUser.updateMany({
    where: {
      tenancyId: options.tenancy.id,
      projectUserId: options.refreshTokenObj.projectUserId,
    },
    data: withExternalDbSyncUpdate({
      lastActiveAt: now,
    }),
  });
  if (projectUserUpdate.count === 0) return null;

  // Token refresh runs on every access-token roll, so skip the per-event
  // billing-team DB lookup by threading it through from the tenancy we
  // already have.
  const billingTeamId = getBillingTeamId(options.tenancy.project);

  // Log session activity event (used for metrics, geo info, etc.)
  await logEvent(
    [SystemEventTypes.SessionActivity],
    {
      projectId: options.tenancy.project.id,
      branchId: options.tenancy.branchId,
      userId: options.refreshTokenObj.projectUserId,
      sessionId: options.refreshTokenObj.id,
      isAnonymous: user.is_anonymous,
      teamId: undefined,
    },
    {
      billingTeamId,
    }
  );

  // Log token refresh event for ClickHouse analytics
  await logEvent(
    [SystemEventTypes.TokenRefresh],
    {
      projectId: options.tenancy.project.id,
      branchId: options.tenancy.branchId,
      userId: options.refreshTokenObj.projectUserId,
      refreshTokenId: options.refreshTokenObj.id,
      isAnonymous: user.is_anonymous,
      teamId: undefined,
      ipInfo,
    },
    {
      refreshTokenId: options.refreshTokenObj.id,
      billingTeamId,
    }
  );

  return await generateAccessTokenForUser({
    tenancy: options.tenancy,
    projectUserId: options.refreshTokenObj.projectUserId,
    sessionId: options.refreshTokenObj.id,
    user,
    apiUrl: options.apiUrl,
  });
}

export async function generateAccessTokenForExternalAuthSession(options: {
  tenancy: Tenancy,
  externalAuthSession: {
    id: string,
    revokedAt: Date | null,
  },
  providerTokenExpiresAt: Date,
  apiUrl: string,
}) {
  if (options.externalAuthSession.revokedAt != null) {
    return null;
  }

  const prisma = await getPrismaClientForTenancy(options.tenancy);
  const canonicalSession = await prisma.externalAuthSession.findFirst({
    where: {
      tenancyId: options.tenancy.id,
      id: options.externalAuthSession.id,
      revokedAt: null,
    },
    include: {
      externalAuthMethod: {
        include: {
          authMethod: true,
        },
      },
    },
  });
  if (canonicalSession == null) {
    return null;
  }
  const projectUserId = canonicalSession.externalAuthMethod.authMethod.projectUserId;

  let user: UsersCrud["Admin"]["Read"];
  try {
    user = await usersCrudHandlers.adminRead({
      tenancy: options.tenancy,
      user_id: projectUserId,
      allowedErrorTypes: [KnownErrors.UserNotFound],
    });
  } catch (error) {
    // External source-of-truth users can disappear before their local session projection is cleaned up.
    if (KnownErrors.UserNotFound.isInstance(error)) {
      return null;
    }
    throw error;
  }
  const now = new Date();
  const sessionUpdate = await prisma.externalAuthSession.updateMany({
    where: {
      tenancyId: options.tenancy.id,
      id: options.externalAuthSession.id,
      revokedAt: null,
    },
    data: {
      lastActiveAt: now,
    },
  });
  if (sessionUpdate.count === 0) {
    return null;
  }
  const userUpdate = await prisma.projectUser.updateMany({
    where: {
      tenancyId: options.tenancy.id,
      projectUserId,
    },
    data: withExternalDbSyncUpdate({
      lastActiveAt: now,
    }),
  });
  if (userUpdate.count === 0) {
    return null;
  }

  const ipInfo = await getEndUserIpInfoForEvent();
  const billingTeamId = getBillingTeamId(options.tenancy.project);
  await logEvent(
    [SystemEventTypes.SessionActivity],
    {
      projectId: options.tenancy.project.id,
      branchId: options.tenancy.branchId,
      userId: projectUserId,
      sessionId: options.externalAuthSession.id,
      isAnonymous: user.is_anonymous,
      teamId: undefined,
    },
    { billingTeamId },
  );
  await logEvent(
    [SystemEventTypes.TokenRefresh],
    {
      projectId: options.tenancy.project.id,
      branchId: options.tenancy.branchId,
      userId: projectUserId,
      refreshTokenId: options.externalAuthSession.id,
      isAnonymous: user.is_anonymous,
      teamId: undefined,
      ipInfo,
    },
    {
      refreshTokenId: options.externalAuthSession.id,
      billingTeamId,
    },
  );

  return await generateAccessTokenForUser({
    tenancy: options.tenancy,
    projectUserId,
    sessionId: options.externalAuthSession.id,
    user,
    apiUrl: options.apiUrl,
    // External sessions are re-exchanged on demand, so keep their tokens short-lived and roughly
    // bounded by the provider credential that authorized it. However, we enforce a 30s minimum:
    // some providers (eg. Clerk) hand out tokens that live only ~60s and their SDKs serve cached
    // tokens until shortly before expiry, so tying our expiry strictly to theirs could produce
    // tokens the SDK immediately considers stale (it requires fresh tokens to live at least 20s)
    // and degenerate into a hot re-exchange loop. This means our token can outlive the provider
    // token by up to 30s, which is acceptable — the provider session itself was verified just now.
    expirationTime: new Date(Math.max(
      new Date().getTime() + 30 * 1000,
      Math.min(
        options.providerTokenExpiresAt.getTime(),
        new Date().getTime() + 5 * 60 * 1000,
      ),
    )),
  });
}

type CreateRefreshTokenOptions = {
  tenancy: Tenancy,
  projectUserId: string,
  expiresAt?: Date,
  isImpersonation?: boolean,
}

type CreateAuthTokensOptions = CreateRefreshTokenOptions & {
  // See `apiUrl` on GenerateAccessTokenOptions — flows through to the signed
  // access token's `iss` claim.
  apiUrl: string,
};

export async function createRefreshTokenObj(options: CreateRefreshTokenOptions) {
  options.expiresAt ??= new Date(Date.now() + 1000 * 60 * 60 * 24 * 365);
  options.isImpersonation ??= false;

  const refreshToken = generateSecureRandomString();

  const refreshTokenObj = await globalPrismaClient.projectUserRefreshToken.create({
    data: {
      tenancyId: options.tenancy.id,
      projectUserId: options.projectUserId,
      refreshToken: refreshToken,
      expiresAt: options.expiresAt,
      isImpersonation: options.isImpersonation,
    },
  });

  return refreshTokenObj;
}

export async function createAuthTokens(options: CreateAuthTokensOptions) {
  const refreshTokenObj = await createRefreshTokenObj(options);

  const accessToken = await generateAccessTokenFromRefreshTokenIfValid({
    tenancy: options.tenancy,
    refreshTokenObj: refreshTokenObj,
    apiUrl: options.apiUrl,
  }) ?? throwErr("Newly generated refresh token is not valid; this should never happen!", { refreshTokenObj });

  return { refreshToken: refreshTokenObj.refreshToken, accessToken };
}

export async function createImpersonationAuthTokens(options: {
  tenancy: Tenancy,
  projectUserId: string,
  expiresInMillis: number,
  apiUrl: string,
}) {
  return await createAuthTokens({
    tenancy: options.tenancy,
    projectUserId: options.projectUserId,
    expiresAt: new Date(Date.now() + options.expiresInMillis),
    isImpersonation: true,
    apiUrl: options.apiUrl,
  });
}

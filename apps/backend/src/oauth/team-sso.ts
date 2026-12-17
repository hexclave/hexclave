import { withExternalDbSyncUpdate } from "@/lib/external-db-sync";
import { completeTeamSso } from "@/lib/team-identity";
import type { Tenancy } from "@/lib/tenancies";
import { getPrismaClientForTenancy, retryTransaction } from "@/prisma-client";
import { KnownErrors } from "@hexclave/shared";
import type { OAuthUserInfo } from "./utils";

export type OAuthTeamSso = {
  providerId: string,
  providerFingerprint: string,
  subject: string,
  verifiedEmail: string | null,
};

export function getOidcSignInProof(
  flow: { type: "authenticate" | "link", providerId?: string, providerFingerprint?: string },
  providerId: string,
  providerFingerprint: string | null,
  userInfo: OAuthUserInfo,
): OAuthTeamSso | undefined {
  if (flow.type !== "authenticate" || providerFingerprint == null
    || flow.providerId !== providerId || flow.providerFingerprint !== providerFingerprint) return undefined;
  return {
    providerId,
    providerFingerprint,
    subject: userInfo.accountId,
    verifiedEmail: userInfo.emailVerified ? userInfo.email ?? null : null,
  };
}

export async function completeOAuthTeamSso(options: {
  tenancy: Tenancy,
  projectUserId: string,
  teamSso: OAuthTeamSso,
  refreshToken: string,
  oauthSession?: { id: string, expiresAt?: Date },
}) {
  const { tenancy, projectUserId, teamSso, refreshToken, oauthSession } = options;
  const prisma = await getPrismaClientForTenancy(tenancy);
  const notify = await retryTransaction(prisma, async (tx) => {
    const where = { tenancyId: tenancy.id, projectUserId, refreshToken, isImpersonation: false };
    const session = oauthSession == null
      ? await tx.projectUserRefreshToken.findUnique({ where, select: { id: true } })
      : (await tx.projectUserRefreshToken.updateManyAndReturn({
        where: { ...where, id: oauthSession.id },
        data: withExternalDbSyncUpdate({ expiresAt: oauthSession.expiresAt }),
        select: { id: true },
      }))[0];
    if (!session) throw new KnownErrors.RefreshTokenNotFoundOrExpired();
    return await completeTeamSso(tx, { tenancy, projectUserId, refreshTokenId: session.id, teamSso });
  });
  notify?.();
}

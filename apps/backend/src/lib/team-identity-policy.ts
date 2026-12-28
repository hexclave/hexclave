import { getOrUndefined } from '@hexclave/shared/dist/utils/objects';
import { createHash } from 'node:crypto';
import type { Tenancy } from './tenancies';

export function hashDirectoryToken(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

// A provider ID is a mutable project setting, not an issuer. Reusing its ID
// must never silently transfer trust to a different issuer or application.
export function getOidcFingerprint(tenancy: Tenancy, providerId: string): string | null {
  const provider = getOrUndefined(tenancy.config.auth.oauth.providers, providerId);
  if (provider?.type !== 'custom_oidc' || provider.isShared || !provider.allowSignIn || !provider.issuerUrl || !provider.clientId || !provider.clientSecret) return null;
  return createHash('sha256').update(JSON.stringify([provider.issuerUrl, provider.clientId])).digest('hex');
}

export function isSignInProof(value: unknown): value is { providerId: string, subject: string, verifiedEmail: string | null, providerFingerprint: string } {
  return typeof value === 'object' && value != null
    && 'providerId' in value && typeof value.providerId === 'string' && value.providerId.length > 0
    && 'subject' in value && typeof value.subject === 'string' && value.subject.length > 0
    && 'verifiedEmail' in value && (value.verifiedEmail == null || typeof value.verifiedEmail === 'string')
    && 'providerFingerprint' in value && typeof value.providerFingerprint === 'string';
}

// SCIM usernames are only a bootstrap identifier. Once an account has signed
// in, even a renamed mailbox or a recycled address must not change its owner.
export function matchesDirectoryUser(
  record: { active: boolean, userName: string, subject: string | null, projectUserId: string | null },
  login: { projectUserId: string, subject: string, verifiedEmail: string | null },
) {
  if (!record.active) return false;
  if (record.subject != null || record.projectUserId != null) {
    return record.subject === login.subject && record.projectUserId === login.projectUserId;
  }
  return login.verifiedEmail != null && login.verifiedEmail.trim().toLowerCase() === record.userName;
}

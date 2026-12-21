import { extractScopes } from "@hexclave/shared/dist/utils/strings";
import { OAuthUserInfo, validateUserInfo } from "../utils";
import { OAuthBaseProvider, TokenSet } from "./base";

// Users can only decline scopes beyond sign-in on Google's consent screen, and Google reports sign-in
// scopes under their full URLs (a requested `email` comes back as `.../auth/userinfo.email`). Keeping the
// requested spelling lets later requests that use the short name still match.
const googleSignInScopes = new Set(["openid", "email", "profile"]);

export function getGoogleGrantedScopes(options: { reportedScope: string | undefined, requestedScopes: string[] }): string[] | undefined {
  if (options.reportedScope === undefined) {
    return undefined;
  }
  const requestedSignInScopes = options.requestedScopes.filter((scope) => googleSignInScopes.has(scope));
  return [...new Set([...extractScopes(options.reportedScope), ...requestedSignInScopes])];
}

export class GoogleProvider extends OAuthBaseProvider {
  private constructor(
    ...args: ConstructorParameters<typeof OAuthBaseProvider>
  ) {
    super(...args);
  }

  static async create(options: {
    clientId: string,
    clientSecret: string,
    redirectUri: string,
  }) {
    const { redirectUri, ...rest } = options;
    return new GoogleProvider(...await OAuthBaseProvider.createConstructorArgs({
      issuer: "https://accounts.google.com",
      authorizationEndpoint: "https://accounts.google.com/o/oauth2/v2/auth",
      tokenEndpoint: "https://oauth2.googleapis.com/token",
      userinfoEndpoint: "https://openidconnect.googleapis.com/v1/userinfo",
      redirectUri,
      openid: true,
      jwksUri: "https://www.googleapis.com/oauth2/v3/certs",
      baseScope: "https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile",
      authorizationExtraParams: {
        prompt: "consent",
        include_granted_scopes: "true",
      },
      ...rest,
    }));
  }

  async postProcessUserInfo(tokenSet: TokenSet): Promise<OAuthUserInfo> {
    const rawUserInfo = await this.oauthClient.userinfo(tokenSet.accessToken);
    return validateUserInfo({
      accountId: rawUserInfo.sub,
      displayName: rawUserInfo.name,
      email: rawUserInfo.email,
      profileImageUrl: rawUserInfo.picture,
      emailVerified: rawUserInfo.email_verified,
    });
  }

  protected parseGrantedScopes(options: { reportedScope: string | undefined, requestedScopes: string[] }): string[] | undefined {
    return getGoogleGrantedScopes(options);
  }

  async checkAccessTokenValidity(accessToken: string): Promise<boolean> {
    const res = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });
    return res.ok;
  }
}

import.meta.vitest?.describe("getGoogleGrantedScopes(...)", () => {
  const { test } = import.meta.vitest!;
  const userinfoEmail = "https://www.googleapis.com/auth/userinfo.email";
  const userinfoProfile = "https://www.googleapis.com/auth/userinfo.profile";
  const calendar = "https://www.googleapis.com/auth/calendar.events.owned";

  test("returns undefined when Google does not report scopes", ({ expect }) => {
    expect(getGoogleGrantedScopes({ reportedScope: undefined, requestedScopes: [userinfoEmail, calendar] })).toBeUndefined();
  });

  test("leaves out a requested scope the user declined", ({ expect }) => {
    expect(getGoogleGrantedScopes({
      reportedScope: `${userinfoProfile} ${userinfoEmail} openid`,
      requestedScopes: [userinfoEmail, userinfoProfile, calendar],
    })).toEqual([userinfoProfile, userinfoEmail, "openid"]);
  });

  test("keeps requested sign-in scopes that Google reports under their full names", ({ expect }) => {
    expect(getGoogleGrantedScopes({
      reportedScope: `${userinfoEmail} ${userinfoProfile} openid`,
      requestedScopes: [userinfoEmail, userinfoProfile, "email", "profile", "openid"],
    })).toEqual([userinfoEmail, userinfoProfile, "openid", "email", "profile"]);
  });

  test("does not add sign-in scopes that were not requested", ({ expect }) => {
    expect(getGoogleGrantedScopes({
      reportedScope: userinfoEmail,
      requestedScopes: [userinfoEmail],
    })).toEqual([userinfoEmail]);
  });

  test("keeps requested sign-in scopes but not a declined scope after a refresh without a scope", ({ expect }) => {
    expect(getGoogleGrantedScopes({
      reportedScope: `${userinfoEmail} openid ${userinfoProfile}`,
      requestedScopes: [userinfoEmail, userinfoProfile, "email", "profile", calendar],
    })).toEqual([userinfoEmail, "openid", userinfoProfile, "email", "profile"]);
  });

  test("does not keep a declinable scope that Google did not report", ({ expect }) => {
    expect(getGoogleGrantedScopes({
      reportedScope: `${userinfoEmail} ${userinfoProfile}`,
      requestedScopes: [userinfoEmail, userinfoProfile, "https://www.google.com/m8/feeds"],
    })).toEqual([userinfoEmail, userinfoProfile]);
  });
});

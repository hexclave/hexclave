import { Prisma } from "@/generated/prisma/client";
import { uploadAndGetUrl } from "@/s3";
import { KnownErrors } from "@hexclave/shared";
import { CompleteConfig, EnvironmentConfigOverrideOverride, ProjectConfigOverrideOverride } from "@hexclave/shared/dist/config/schema";
import { AdminUserProjectsCrud, ProjectsCrud } from "@hexclave/shared/dist/interface/crud/projects";
import { UsersCrud } from "@hexclave/shared/dist/interface/crud/users";
import { getEnvVariable } from "@hexclave/shared/dist/utils/env";
import { HexclaveAssertionError } from "@hexclave/shared/dist/utils/errors";
import { filterUndefined, typedFromEntries } from "@hexclave/shared/dist/utils/objects";
import { generateUuid } from "@hexclave/shared/dist/utils/uuids";
import { RawQuery, getPrismaClientForTenancy, globalPrismaClient, rawQuery, retryTransaction } from "../prisma-client";
import type { JwtSigningAlgorithm } from "@hexclave/shared/dist/utils/jwt-algorithms";
import { overrideEnvironmentConfigOverride, overrideProjectConfigOverride } from "./config";
import { DEFAULT_BRANCH_ID, getSoleTenancyFromProjectBranch } from "./tenancies";

export async function listManagedProjectIds(projectUser: UsersCrud["Admin"]["Read"]) {
  const internalTenancy = await getSoleTenancyFromProjectBranch("internal", DEFAULT_BRANCH_ID);
  const internalPrisma = await getPrismaClientForTenancy(internalTenancy);
  const teams = await internalPrisma.team.findMany({
    where: {
      tenancyId: internalTenancy.id,
      teamMembers: {
        some: {
          projectUserId: projectUser.id,
        }
      }
    },
  });
  const projectIds = await globalPrismaClient.project.findMany({
    where: {
      ownerTeamId: {
        in: teams.map((team) => team.teamId),
      },
    },
    select: {
      id: true,
    },
  });
  return projectIds.map((project) => project.id);
}

export function getProjectQuery(projectId: string): RawQuery<Promise<Omit<ProjectsCrud["Admin"]["Read"], "config"> | null>> {
  return {
    supportedPrismaClients: ["global"],
    readOnlyQuery: true,
    sql: Prisma.sql`
          SELECT "Project".*
          FROM "Project"
          WHERE "Project"."id" = ${projectId}
        `,
    postProcess: async (queryResult) => {
      if (queryResult.length > 1) {
        throw new HexclaveAssertionError(`Expected 0 or 1 projects with id ${projectId}, got ${queryResult.length}`, { queryResult });
      }
      if (queryResult.length === 0) {
        return null;
      }
      const row = queryResult[0];
      const onboardingState = row.onboardingState;
      if (onboardingState != null && (typeof onboardingState !== "object" || Array.isArray(onboardingState))) {
        throw new HexclaveAssertionError("Expected Project.onboardingState to be an object or null.", {
          projectId,
          onboardingState,
        });
      }
      return {
        id: row.id,
        display_name: row.displayName,
        description: row.description,
        logo_url: row.logoUrl,
        logo_full_url: row.logoFullUrl,
        logo_dark_mode_url: row.logoDarkModeUrl,
        logo_full_dark_mode_url: row.logoFullDarkModeUrl,
        created_at_millis: new Date(row.createdAt + "Z").getTime(),
        is_production_mode: row.isProductionMode,
        is_development_environment: row.isDevelopmentEnvironment,
        owner_team_id: row.ownerTeamId,
        onboarding_status: row.onboardingStatus,
        onboarding_state: onboardingState ?? undefined,
        pushed_config_error: null,
        config_warnings: [],
      };
    },
  };
}

export async function getProject(projectId: string): Promise<Omit<ProjectsCrud["Admin"]["Read"], "config"> | null> {
  const result = await rawQuery(globalPrismaClient, getProjectQuery(projectId));
  return result;
}

export async function createOrUpdateProjectWithLegacyConfig(
  options: {
    sourceOfTruth?: ProjectConfigOverrideOverride["sourceOfTruth"],
  } & ({
    type: "create",
    projectId?: string,
    /** The algorithm the new project signs access tokens with. Defaults to the config default. */
    jwtSigningAlgorithm?: JwtSigningAlgorithm,
    data: Omit<AdminUserProjectsCrud["Admin"]["Create"], "owner_team_id"> & { owner_team_id: string | null },
  } | {
    type: "update",
    projectId: string,
    /** The old config is specific to a tenancy, so this branchId specifies which tenancy it will update */
    branchId: string,
    data: ProjectsCrud["Admin"]["Update"],
  })
) {
  const logoFields = ['logo_url', 'logo_full_url', 'logo_dark_mode_url', 'logo_full_dark_mode_url'] as const;
  const logoUrls: Record<string, string | null | undefined> = {};

  for (const field of logoFields) {
    if (options.data[field] !== undefined) {
      logoUrls[field] = await uploadAndGetUrl(options.data[field], "project-logos");
    }
  }

  const [projectId, branchId] = await retryTransaction(globalPrismaClient, async (tx) => {
    const onboardingColumnExistsRows = await tx.$queryRaw<Array<{ onboardingStatusExists: boolean, onboardingStateExists: boolean }>>`
      SELECT EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'Project'
          AND column_name = 'onboardingStatus'
      ) AS "onboardingStatusExists",
      EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'Project'
          AND column_name = 'onboardingState'
      ) AS "onboardingStateExists"
    `;
    const onboardingStatusColumnExists = onboardingColumnExistsRows[0]?.onboardingStatusExists === true;
    const onboardingStateColumnExists = onboardingColumnExistsRows[0]?.onboardingStateExists === true;

    let project: Prisma.ProjectGetPayload<{}>;
    let branchId: string;
    if (options.type === "create") {
      branchId = DEFAULT_BRANCH_ID;
      const createData: Prisma.ProjectCreateInput = {
        id: options.projectId ?? generateUuid(),
        displayName: options.data.display_name,
        description: options.data.description ?? "",
        isProductionMode: options.data.is_production_mode ?? false,
        ownerTeamId: options.data.owner_team_id,
        logoUrl: logoUrls['logo_url'],
        logoFullUrl: logoUrls['logo_full_url'],
        logoDarkModeUrl: logoUrls['logo_dark_mode_url'],
        logoFullDarkModeUrl: logoUrls['logo_full_dark_mode_url'],
      };
      if (onboardingStatusColumnExists && options.data.onboarding_status !== undefined) {
        createData.onboardingStatus = options.data.onboarding_status;
      }
      project = await tx.project.create({
        data: createData,
      });
      await tx.tenancy.create({
        data: {
          projectId: project.id,
          branchId,
          organizationId: null,
          hasNoOrganization: "TRUE",
        },
      });
    } else {
      const projectFound = await tx.project.findUnique({
        where: {
          id: options.projectId,
        },
      });

      if (!projectFound) {
        throw new KnownErrors.ProjectNotFound(options.projectId);
      }

      const updateData: Prisma.ProjectUpdateInput = {
        displayName: options.data.display_name,
        description: options.data.description === null ? "" : options.data.description,
        isProductionMode: options.data.is_production_mode,
        logoUrl: logoUrls['logo_url'],
        logoFullUrl: logoUrls['logo_full_url'],
        logoDarkModeUrl: logoUrls['logo_dark_mode_url'],
        logoFullDarkModeUrl: logoUrls['logo_full_dark_mode_url'],
      };
      if (onboardingStatusColumnExists && options.data.onboarding_status !== undefined) {
        updateData.onboardingStatus = options.data.onboarding_status;
      }

      project = await tx.project.update({
        where: {
          id: projectFound.id,
        },
        data: updateData,
      });
      branchId = options.branchId;
    }

    if (onboardingStateColumnExists && options.data.onboarding_state !== undefined) {
      const onboardingStateString = options.data.onboarding_state == null
        ? null
        : JSON.stringify(options.data.onboarding_state);
      await tx.$executeRaw`
        UPDATE "Project"
        SET "onboardingState" = ${onboardingStateString}::jsonb
        WHERE "id" = ${project.id}
      `;
    }

    return [project.id, branchId];
  });

  // Metadata-only onboarding updates should stay cheap and avoid touching config
  // source state; creation still needs the default project config override.
  if (options.type === "create" || options.sourceOfTruth !== undefined) {
    await overrideProjectConfigOverride({
      projectId: projectId,
      projectConfigOverrideOverride: {
        sourceOfTruth: options.sourceOfTruth || (JSON.parse(getEnvVariable("STACK_OVERRIDE_SOURCE_OF_TRUTH", "null")) ?? undefined),
        ...options.type === "create" && options.jwtSigningAlgorithm !== undefined ? {
          "project.jwtSigningAlgorithm": options.jwtSigningAlgorithm,
        } : {},
      },
      // a new project has no access tokens signed with a previous algorithm
      recordJwtSigningAlgorithmSwitch: options.type !== "create",
    });
  }

  // Update environment config override
  const translateDefaultPermissions = (permissions: { id: string }[] | undefined) => {
    return permissions ? typedFromEntries(permissions.map((permission) => [permission.id, true])) : undefined;
  };
  const dataOptions = options.data.config || {};

  // When the legacy oauth_providers array is provided, it replaces the entire
  // auth.oauth.providers config. Custom OIDC entries aren't representable in the
  // legacy format, so we preserve them by merging them back in for update operations.
  let oauthProvidersOverride: CompleteConfig['auth']['oauth']['providers'] | undefined;
  if (dataOptions.oauth_providers) {
    const standardEntries = typedFromEntries(dataOptions.oauth_providers.map((provider) => {
      return [
        provider.id,
        {
          type: provider.id,
          isShared: provider.type === "shared",
          clientId: provider.client_id,
          clientSecret: provider.client_secret,
          appleTeamId: provider.apple_team_id,
          appleKeyId: provider.apple_key_id,
          applePrivateKey: provider.apple_private_key,
          // Injecting the hexclave-branded callback for new providers is the
          // dashboard's job; this legacy path leaves it unset so providers fall
          // back to the stack-auth callback.
          customCallbackUrl: undefined,
          facebookConfigId: provider.facebook_config_id,
          microsoftTenantId: provider.microsoft_tenant_id,
          appleBundles: provider.apple_bundle_ids ? typedFromEntries(provider.apple_bundle_ids.map(bundleId => [generateUuid(), { bundleId }] as const)) : undefined,
          allowSignIn: true,
          allowConnectedAccounts: true,
        } satisfies CompleteConfig['auth']['oauth']['providers'][string]
      ];
    }));
    if (options.type === "update") {
      const tenancy = await getSoleTenancyFromProjectBranch(projectId, branchId);
      const customOidcEntries = typedFromEntries(
        Object.entries(tenancy.config.auth.oauth.providers)
          .filter(([_, p]) => p.type === "custom_oidc")
      );
      oauthProvidersOverride = { ...customOidcEntries, ...standardEntries };
    } else {
      oauthProvidersOverride = standardEntries;
    }
  }

  const configOverrideOverride: EnvironmentConfigOverrideOverride = filterUndefined({
    // ======================= auth =======================
    'auth.allowSignUp': dataOptions.sign_up_enabled,
    'auth.password.allowSignIn': dataOptions.credential_enabled,
    'auth.otp.allowSignIn': dataOptions.magic_link_enabled,
    'auth.passkey.allowSignIn': dataOptions.passkey_enabled,
    'auth.oauth.accountMergeStrategy': dataOptions.oauth_account_merge_strategy,
    'auth.oauth.providers': oauthProvidersOverride,
    // ======================= users =======================
    'users.allowClientUserDeletion': dataOptions.client_user_deletion_enabled,
    // ======================= teams =======================
    'teams.allowClientTeamCreation': dataOptions.client_team_creation_enabled,
    'teams.createPersonalTeamOnSignUp': dataOptions.create_team_on_sign_up,
    // ======================= domains =======================
    'domains.allowLocalhost': dataOptions.allow_localhost,
    'domains.trustedDomains': dataOptions.domains ? typedFromEntries(dataOptions.domains.map((domain) => {
      return [
        generateUuid(),
        {
          baseUrl: domain.domain,
          handlerPath: domain.handler_path,
        } satisfies CompleteConfig['domains']['trustedDomains'][string],
      ];
    })) : undefined,
    // ======================= api keys =======================
    'apiKeys.enabled.user': dataOptions.allow_user_api_keys,
    'apiKeys.enabled.team': dataOptions.allow_team_api_keys,
    // ======================= emails =======================
    'emails.server': dataOptions.email_config ? {
      isShared: dataOptions.email_config.type === 'shared',
      host: dataOptions.email_config.host,
      port: dataOptions.email_config.port,
      username: dataOptions.email_config.username,
      password: dataOptions.email_config.password,
      senderName: dataOptions.email_config.sender_name,
      senderEmail: dataOptions.email_config.sender_email,
      provider: "smtp",
      managedSubdomain: undefined,
      managedSenderLocalPart: undefined,
    } satisfies CompleteConfig['emails']['server'] : undefined,
    'emails.selectedThemeId': dataOptions.email_theme,
    // ======================= rbac =======================
    'rbac.defaultPermissions.teamMember': translateDefaultPermissions(dataOptions.team_member_default_permissions),
    'rbac.defaultPermissions.teamCreator': translateDefaultPermissions(dataOptions.team_creator_default_permissions),
    'rbac.defaultPermissions.signUp': translateDefaultPermissions(dataOptions.user_default_permissions),
    // ======================= onboarding =======================
    'onboarding.requireEmailVerification': dataOptions.require_email_verification,
  });

  if (options.type === "create") {
    configOverrideOverride['rbac.permissions.team_member'] ??= {
      description: "Default permission for team members",
      scope: "team",
      containedPermissionIds: {
        '$read_members': true,
        '$invite_members': true,
      },
    } satisfies CompleteConfig['rbac']['permissions'][string];
    configOverrideOverride['rbac.permissions.team_admin'] ??= {
      description: "Default permission for team admins",
      scope: "team",
      containedPermissionIds: {
        '$update_team': true,
        '$delete_team': true,
        '$read_members': true,
        '$remove_members': true,
        '$invite_members': true,
        '$manage_api_keys': true,
      },
    } satisfies CompleteConfig['rbac']['permissions'][string];

    configOverrideOverride['rbac.defaultPermissions.teamCreator'] ??= { 'team_admin': true };
    configOverrideOverride['rbac.defaultPermissions.teamMember'] ??= { 'team_member': true };

    configOverrideOverride['auth.password.allowSignIn'] ??= true;

    configOverrideOverride['apps.installed.authentication.enabled'] ??= true;
    configOverrideOverride['apps.installed.emails.enabled'] ??= true;
  }
  if (options.type === "create" || Object.keys(configOverrideOverride).length > 0) {
    await overrideEnvironmentConfigOverride({
      projectId: projectId,
      branchId: branchId,
      environmentConfigOverrideOverride: configOverrideOverride,
    });
  }
  if (options.type === "create" && options.data.is_development_environment !== undefined) {
    await globalPrismaClient.$executeRaw`
      UPDATE "Project"
      SET "isDevelopmentEnvironment" = ${options.data.is_development_environment}
      WHERE "id" = ${projectId}
    `;
  }
  const result = await getProject(projectId);
  if (!result) {
    throw new HexclaveAssertionError("Project not found after creation/update", { projectId });
  }
  return result;
}

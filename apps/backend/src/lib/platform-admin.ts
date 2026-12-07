import { KnownErrors } from "@hexclave/shared";
import { UsersCrud } from "@hexclave/shared/dist/interface/crud/users";
import { StatusError } from "@hexclave/shared/dist/utils/errors";
import { listManagedProjectIds } from "./projects";

// Authorization for platform-wide (cross-customer) internal endpoints.
//
// Being a signed-in user of the "internal" project is NOT sufficient: the
// internal project's publishable client key is public and, on deployments with
// open dashboard sign-up, anyone can create an internal-project account (in their
// own team). Access is therefore gated on membership of the team that OWNS the
// internal project — i.e. the platform team. That is exactly what
// `listManagedProjectIds` encodes (a user manages a project when they belong to
// its owner team), so the internal project appears in that list only for platform
// team members.

const INTERNAL_PROJECT_ID = "internal";

export async function isPlatformAdmin(user: UsersCrud["Admin"]["Read"]): Promise<boolean> {
  const managedProjectIds = await listManagedProjectIds(user);
  return managedProjectIds.includes(INTERNAL_PROJECT_ID);
}

// The user check isn't redundant with a route's auth schema: client auth is
// satisfied by the (public) publishable key alone.
export async function ensureInternalProjectPlatformAdmin(auth: {
  project: { id: string },
  user?: UsersCrud["Admin"]["Read"] | null,
}): Promise<UsersCrud["Admin"]["Read"]> {
  if (auth.user == null) {
    throw new KnownErrors.UserAuthenticationRequired();
  }
  if (auth.project.id !== INTERNAL_PROJECT_ID) {
    throw new KnownErrors.ExpectedInternalProject();
  }
  if (!(await isPlatformAdmin(auth.user))) {
    throw new StatusError(403, "This is only available to Hexclave platform admins.");
  }
  return auth.user;
}

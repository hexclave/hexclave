import { describe, expect, it } from "vitest";
import { KnownError, KnownErrors } from "./known-errors";

describe("team member removal errors", () => {
  it.each([
    KnownErrors.TeamMemberManagedByScim,
    KnownErrors.CannotRemoveLastDashboardTeamMember,
    KnownErrors.CannotRemoveLastDashboardTeamManager,
  ])("round-trips $errorCode through the SDK error format", ErrorType => {
    const error = new ErrorType();
    const decoded = KnownError.fromJson({ code: error.errorCode, message: error.humanReadableMessage });
    expect(ErrorType.isInstance(decoded)).toBe(true);
    expect(decoded.statusCode).toBe(409);
    expect(decoded.humanReadableMessage).toBe(error.humanReadableMessage);
  });
});

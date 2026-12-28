/**
 * Returns the recipient emails that an invitation may have been sent to for it to belong to the given email contact
 * channel.
 *
 * Invitations store their recipient normalized, but contact channels aren't guaranteed to be (eg. updating a channel's
 * value without also passing its type skips normalization), so a channel matches both its raw and its lowercased value.
 * This deliberately doesn't use `normalizeEmail`, which throws on malformed values; a malformed channel should just not
 * match anything.
 */
export function getInvitationEmailsForContactChannel(contactChannelValue: string): string[] {
  return [...new Set([contactChannelValue, contactChannelValue.trim().toLowerCase()])];
}

import.meta.vitest?.test("getInvitationEmailsForContactChannel", ({ expect }) => {
  expect(getInvitationEmailsForContactChannel("bob@example.com")).toEqual(["bob@example.com"]);
  expect(getInvitationEmailsForContactChannel("Bob@Example.com")).toEqual(["Bob@Example.com", "bob@example.com"]);
  expect(getInvitationEmailsForContactChannel("not an email")).toEqual(["not an email"]);
});

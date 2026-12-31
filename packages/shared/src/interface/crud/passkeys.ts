import { CrudTypeOf, createCrud } from "../../crud";
import { passkeyCreatedAtMillisSchema, passkeyDisplayNameSchema, passkeyIdSchema, passkeyIsSyncedSchema, userIdSchema, yupMixed, yupObject } from "../../schema-fields";

export const passkeysClientReadSchema = yupObject({
  id: passkeyIdSchema.defined(),
  user_id: userIdSchema.defined(),
  display_name: passkeyDisplayNameSchema.defined(),
  created_at_millis: passkeyCreatedAtMillisSchema.defined(),
  is_synced: passkeyIsSyncedSchema.defined(),
}).defined();

export const passkeysClientUpdateSchema = yupObject({
  display_name: passkeyDisplayNameSchema.optional(),
}).defined();

export const passkeysCrud = createCrud({
  clientReadSchema: passkeysClientReadSchema,
  clientUpdateSchema: passkeysClientUpdateSchema,
  clientDeleteSchema: yupMixed(),
  docs: {
    clientList: {
      summary: "List passkeys",
      description: "Retrieves a list of all passkeys for the current user. `user_id` must be `me` or the ID of the current user.",
      tags: ["Passkey"],
    },
    serverList: {
      summary: "List passkeys",
      description: "Retrieves a list of all passkeys, optionally filtered by user.",
      tags: ["Passkey"],
    },
    clientUpdate: {
      summary: "Update a passkey",
      description: "Updates a passkey for a given user. Only the values provided will be updated.",
      tags: ["Passkey"],
    },
    clientDelete: {
      summary: "Delete a passkey",
      description: "Removes a passkey for a given user. The user will no longer be able to sign in with it. Clients cannot delete the user's only remaining sign-in method.",
      tags: ["Passkey"],
    },
  },
});
export type PasskeysCrud = CrudTypeOf<typeof passkeysCrud>;

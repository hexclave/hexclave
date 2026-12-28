import { CrudTypeOf, createCrud } from "../../crud";
import { passkeyCreatedAtMillisSchema, passkeyIdSchema, passkeyIsSyncedSchema, userIdSchema, yupMixed, yupObject } from "../../schema-fields";

export const passkeysClientReadSchema = yupObject({
  id: passkeyIdSchema.defined(),
  user_id: userIdSchema.defined(),
  created_at_millis: passkeyCreatedAtMillisSchema.defined(),
  is_synced: passkeyIsSyncedSchema.defined(),
}).defined();

export const passkeysCrud = createCrud({
  clientReadSchema: passkeysClientReadSchema,
  clientDeleteSchema: yupMixed(),
  docs: {
    clientList: {
      summary: "List passkeys",
      description: "Retrieves a list of all passkeys for a user.",
      tags: ["Passkey"],
    },
    clientDelete: {
      summary: "Delete a passkey",
      description: "Removes a passkey for a given user. The user will no longer be able to sign in with it.",
      tags: ["Passkey"],
    },
  },
});
export type PasskeysCrud = CrudTypeOf<typeof passkeysCrud>;

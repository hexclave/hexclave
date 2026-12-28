import { adaptSchema, clientOrHigherAuthTypeSchema, yupNumber, yupObject, yupString } from '@hexclave/shared/dist/schema-fields';
import type { AnyObjectSchema } from 'yup';

export const identityRequest = yupObject({
  auth: yupObject({
    type: clientOrHigherAuthTypeSchema,
    user: adaptSchema.optional(),
    tenancy: adaptSchema.defined(),
    project: adaptSchema.defined(),
    branchId: adaptSchema.defined(),
    refreshTokenId: adaptSchema.optional(),
  }).defined(),
  params: yupObject({ team_id: yupString().uuid().defined() }).defined(),
});

export const providerSchema = yupObject({ id: yupString().defined(), display_name: yupString().defined() }).defined();

export function jsonResponse<T extends AnyObjectSchema>(body: T) {
  return yupObject({
    statusCode: yupNumber().oneOf([200]).defined(),
    bodyType: yupString().oneOf(['json']).defined(),
    body,
  });
}

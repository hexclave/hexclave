import { createVerificationCodeHandler } from "@/route-handlers/verification-code-handler";
import { VerificationCodeType } from "@/generated/prisma/client";
import { productSchema, yupBoolean, yupNumber, yupObject, yupString } from "@hexclave/shared/dist/schema-fields";

export const purchaseUrlVerificationCodeHandler = createVerificationCodeHandler({
  type: VerificationCodeType.PURCHASE_URL,
  method: yupObject({}),
  data: yupObject({
    tenancyId: yupString().defined(),
    customerId: yupString().defined(),
    productId: yupString(),
    product: productSchema,
    stripeCustomerId: yupString().optional(),
    stripeAccountId: yupString().optional(),
    chargesEnabled: yupBoolean().optional(),
    createdByAccessType: yupString().oneOf(["client", "server", "admin"] as const).optional(),
  }),
  response: yupObject({
    statusCode: yupNumber().oneOf([200]).defined(),
    bodyType: yupString().oneOf(["success"]).defined(),
  }),
  async handler() {
    return { statusCode: 200, bodyType: "success" };
  },
});

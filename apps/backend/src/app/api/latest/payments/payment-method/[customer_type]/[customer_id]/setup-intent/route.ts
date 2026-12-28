import { ensureClientCanAccessCustomer, ensureStripeCustomerForCustomer } from "@/lib/payments";
import { getStripeForAccount } from "@/lib/stripe";
import { getPrismaClientForTenancy, globalPrismaClient } from "@/prisma-client";
import { createSmartRouteHandler } from "@/route-handlers/smart-route-handler";
import { adaptSchema, clientOrHigherAuthTypeSchema, yupNumber, yupObject, yupString } from "@hexclave/shared/dist/schema-fields";
import { StatusError } from "@hexclave/shared/dist/utils/errors";

export const POST = createSmartRouteHandler({
  metadata: {
    summary: "Create a setup intent to update default payment method",
    hidden: true,
    tags: ["Payments"],
  },
  request: yupObject({
    auth: yupObject({
      type: clientOrHigherAuthTypeSchema.defined(),
      project: adaptSchema.defined(),
      tenancy: adaptSchema.defined(),
    }).defined(),
    params: yupObject({
      customer_type: yupString().oneOf(["user", "team"]).defined(),
      customer_id: yupString().defined(),
    }).defined(),
    body: yupObject({}).default(() => ({})).defined(),
  }),
  response: yupObject({
    statusCode: yupNumber().oneOf([200]).defined(),
    bodyType: yupString().oneOf(["json"]).defined(),
    body: yupObject({
      client_secret: yupString().defined(),
      stripe_account_id: yupString().defined(),
    }).defined(),
  }),
  handler: async ({ auth, params }, fullReq) => {
    if (auth.type === "client") {
      await ensureClientCanAccessCustomer({
        customerType: params.customer_type,
        customerId: params.customer_id,
        user: fullReq.auth?.user,
        refreshTokenId: fullReq.auth?.refreshTokenId,
        tenancy: auth.tenancy,
        forbiddenMessage: "Clients can only manage their own payment method.",
      });
    }

    const prisma = await getPrismaClientForTenancy(auth.tenancy);
    const stripe = await getStripeForAccount({ tenancy: auth.tenancy });
    const stripeCustomer = await ensureStripeCustomerForCustomer({
      stripe,
      prisma,
      tenancyId: auth.tenancy.id,
      customerType: params.customer_type,
      customerId: params.customer_id,
    });

    const setupIntent = await stripe.setupIntents.create({
      customer: stripeCustomer.id,
      usage: "off_session",
      payment_method_types: ["card"],
    });
    if (!setupIntent.client_secret) {
      throw new StatusError(500, "No client secret returned from Stripe.");
    }

    const project = await globalPrismaClient.project.findUnique({
      where: { id: auth.tenancy.project.id },
      select: { stripeAccountId: true },
    });
    const stripeAccountId = project?.stripeAccountId;
    if (!stripeAccountId) {
      throw new StatusError(400, "Payments are not set up in this Hexclave project.");
    }

    return {
      statusCode: 200,
      bodyType: "json",
      body: {
        client_secret: setupIntent.client_secret,
        stripe_account_id: stripeAccountId,
      },
    };
  },
});

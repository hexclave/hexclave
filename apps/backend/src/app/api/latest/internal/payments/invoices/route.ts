import { listSubscriptionInvoices, subscriptionInvoiceToAdminRead } from "@/lib/payments/invoices";
import { getPrismaClientForTenancy } from "@/prisma-client";
import { createSmartRouteHandler } from "@/route-handlers/smart-route-handler";
import { adminInvoicesListResponseSchema } from "@hexclave/shared/dist/interface/crud/invoices";
import { adaptSchema, adminAuthTypeSchema, yupNumber, yupObject, yupString } from "@hexclave/shared/dist/schema-fields";
import { StatusError } from "@hexclave/shared/dist/utils/errors";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

/**
 * Lists the project's invoices for the dashboard, newest first. Without a
 * customer filter it lists every invoice in the project; with
 * `customer_type` + `customer_id` it lists one customer's invoices (used by the
 * user/team/customer payments views). Unlike the client-facing
 * `/payments/invoices/[customer_type]/[customer_id]` route, this also supports
 * custom customers and returns the identifying fields an admin needs.
 */
export const GET = createSmartRouteHandler({
  metadata: {
    hidden: true,
  },
  request: yupObject({
    auth: yupObject({
      type: adminAuthTypeSchema.defined(),
      project: adaptSchema.defined(),
      tenancy: adaptSchema.defined(),
    }).defined(),
    query: yupObject({
      cursor: yupString().uuid().optional(),
      // Query params always arrive as strings; validating the range here makes invalid limits a 400
      limit: yupString().test(
        "invoice-limit",
        `limit must be an integer between 1 and ${MAX_LIMIT}`,
        (value) => value === undefined || (/^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= MAX_LIMIT),
      ).optional(),
      customer_type: yupString().oneOf(["user", "team", "custom"]).optional(),
      customer_id: yupString().optional(),
    }).default(() => ({})).defined(),
  }),
  response: yupObject({
    statusCode: yupNumber().oneOf([200]).defined(),
    bodyType: yupString().oneOf(["json"]).defined(),
    body: adminInvoicesListResponseSchema,
  }),
  handler: async ({ auth, query }) => {
    // A customer id is only unique within its customer type, so filtering by
    // just one of the two would be ambiguous (or silently ignored); require
    // both or neither.
    if ((query.customer_type == null) !== (query.customer_id == null)) {
      throw new StatusError(400, "customer_type and customer_id must be provided together.");
    }
    const customer = query.customer_type != null && query.customer_id != null
      ? { customerType: query.customer_type, customerId: query.customer_id }
      : null;

    const prisma = await getPrismaClientForTenancy(auth.tenancy);
    const { invoices, nextCursor } = await listSubscriptionInvoices({
      prisma,
      tenancyId: auth.tenancy.id,
      customer,
      cursor: query.cursor,
      limit: query.limit === undefined ? DEFAULT_LIMIT : Number(query.limit),
    });

    return {
      statusCode: 200,
      bodyType: "json",
      body: {
        items: invoices.map(subscriptionInvoiceToAdminRead),
        next_cursor: nextCursor,
      },
    };
  },
});

import { createSmartRouteHandler } from "@/route-handlers/smart-route-handler";
import { ensureClientCanAccessCustomer } from "@/lib/payments";
import { listCustomerInvoices, normalizeInvoiceStatus } from "@/lib/payments/invoices";
import { getPrismaClientForTenancy } from "@/prisma-client";
import { customerInvoicesListResponseSchema } from "@hexclave/shared/dist/interface/crud/invoices";
import { adaptSchema, clientOrHigherAuthTypeSchema, yupNumber, yupObject, yupString } from "@hexclave/shared/dist/schema-fields";

export const GET = createSmartRouteHandler({
  metadata: {
    summary: "List invoices for a customer",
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
    query: yupObject({
      cursor: yupString().optional(),
      limit: yupString().optional(),
    }).default(() => ({})).defined(),
  }),
  response: yupObject({
    statusCode: yupNumber().oneOf([200]).defined(),
    bodyType: yupString().oneOf(["json"]).defined(),
    body: customerInvoicesListResponseSchema,
  }),
  handler: async ({ auth, params, query }, fullReq) => {
    if (auth.type === "client") {
      await ensureClientCanAccessCustomer({
        customerType: params.customer_type,
        customerId: params.customer_id,
        user: fullReq.auth?.user,
        refreshTokenId: fullReq.auth?.refreshTokenId,
        tenancy: auth.tenancy,
        forbiddenMessage: "Clients can only manage their own billing.",
      });
    }

    const prisma = await getPrismaClientForTenancy(auth.tenancy);
    const limit = yupNumber().min(1).max(100).optional().default(10).validateSync(query.limit);
    const { invoices, nextCursor } = await listCustomerInvoices({
      prisma,
      tenancyId: auth.tenancy.id,
      customer: { customerType: params.customer_type, customerId: params.customer_id },
      // This route has always treated an empty cursor (`?cursor=`) as the first page
      cursor: query.cursor === "" ? undefined : query.cursor,
      limit,
    });

    const items = invoices.map((invoice) => ({
      created_at_millis: invoice.createdAt.getTime(),
      status: normalizeInvoiceStatus(invoice.status),
      amount_total: invoice.amountTotal ?? 0,
      hosted_invoice_url: invoice.hostedInvoiceUrl ?? null,
    }));

    return {
      statusCode: 200,
      bodyType: "json",
      body: {
        items,
        is_paginated: true,
        pagination: {
          next_cursor: nextCursor,
        },
      },
    };
  },
});

import { Prisma } from "@/generated/prisma/client";
import type { PrismaClientTransaction } from "@/prisma-client";
import { INVOICE_STATUSES, type AdminInvoiceRead, type InvoiceStatus } from "@hexclave/shared/dist/interface/crud/invoices";
import { StatusError } from "@hexclave/shared/dist/utils/errors";
import { typedToLowercase, typedToUppercase } from "@hexclave/shared/dist/utils/strings";

/**
 * Shared query logic for listing `SubscriptionInvoice` rows, used by both the
 * customer-facing `GET /payments/invoices/[customer_type]/[customer_id]` route
 * and the admin `GET /internal/payments/invoices` route.
 *
 * Invoices are only ever created by Stripe webhooks for subscriptions (see
 * `upsertStripeInvoice` in `lib/stripe.tsx`), so every invoice belongs to a
 * subscription, and the subscription is what tells us which customer it
 * belongs to.
 */

export type InvoiceCustomerFilter = {
  customerType: "user" | "team" | "custom",
  customerId: string,
};

type InvoicePageOptions = {
  prisma: PrismaClientTransaction,
  tenancyId: string,
  customer: InvoiceCustomerFilter | null,
  cursor: string | undefined,
  limit: number,
};

/**
 * Keyset pagination over (createdAt DESC, id DESC); the cursor is the id of the
 * last invoice on the previous page. This uses the (tenancyId, createdAt) index,
 * so listing the whole project stays cheap.
 */
async function getInvoicePageQuery({ prisma, tenancyId, customer, cursor, limit }: InvoicePageOptions) {
  const where: Prisma.SubscriptionInvoiceWhereInput = {
    tenancyId,
    ...(customer != null ? {
      subscription: {
        customerType: typedToUppercase(customer.customerType),
        customerId: customer.customerId,
      },
    } : {}),
  };

  let paginationWhere: Prisma.SubscriptionInvoiceWhereInput = {};
  if (cursor !== undefined) {
    // Looking the cursor up with the same filter rejects cursors from another customer's list, which would otherwise
    // silently skip invoices.
    const pivot = await prisma.subscriptionInvoice.findFirst({
      where: { ...where, id: cursor },
      select: { createdAt: true },
    });
    if (pivot == null) {
      throw new StatusError(400, "Invalid cursor");
    }
    paginationWhere = {
      OR: [
        { createdAt: { lt: pivot.createdAt } },
        { AND: [{ createdAt: { equals: pivot.createdAt } }, { id: { lt: cursor } }] },
      ],
    };
  }

  return {
    where: { ...where, ...paginationWhere },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    // One more than requested, so that toInvoicePage can tell whether there is a next page
    take: limit + 1,
  } satisfies Prisma.SubscriptionInvoiceFindManyArgs;
}

function toInvoicePage<T extends { id: string }>(rows: T[], limit: number): { invoices: T[], nextCursor: string | null } {
  const invoices = rows.slice(0, limit);
  return {
    invoices,
    nextCursor: rows.length > limit ? invoices[invoices.length - 1].id : null,
  };
}

export async function listCustomerInvoices(options: InvoicePageOptions & { customer: InvoiceCustomerFilter }) {
  const rows = await options.prisma.subscriptionInvoice.findMany(await getInvoicePageQuery(options));
  return toInvoicePage(rows, options.limit);
}

/**
 * Like `listCustomerInvoices`, but can list the whole project and also loads the
 * subscription, including its (potentially large) product snapshot.
 */
export async function listInvoicesForAdmin(options: InvoicePageOptions) {
  const rows = await options.prisma.subscriptionInvoice.findMany({
    ...await getInvoicePageQuery(options),
    include: {
      subscription: {
        select: {
          id: true,
          customerType: true,
          customerId: true,
          productId: true,
          product: true,
        },
      },
    },
  });
  return toInvoicePage(rows, options.limit);
}

/**
 * The `status` column stores whatever Stripe sent us. Stripe documents a fixed
 * set of statuses, but we don't want an unexpected value (e.g. a new status
 * Stripe adds later) to fail response validation and break the whole list, so
 * anything unknown is surfaced as `null` ("unknown") instead.
 */
export function normalizeInvoiceStatus(status: string | null): InvoiceStatus | null {
  return INVOICE_STATUSES.find((knownStatus) => knownStatus === status) ?? null;
}

/**
 * `Subscription.product` is a JSON snapshot of the product config from when the
 * customer purchased, or last switched to, the product. Older snapshots aren't guaranteed to have a display name, so read it
 * defensively rather than assuming the shape.
 */
function getProductDisplayName(product: Prisma.JsonValue): string | null {
  if (typeof product !== "object" || product === null || Array.isArray(product)) {
    return null;
  }
  const displayName = product.displayName;
  return typeof displayName === "string" ? displayName : null;
}

type ListedInvoice = Awaited<ReturnType<typeof listInvoicesForAdmin>>["invoices"][number];

export function subscriptionInvoiceToAdminRead(invoice: ListedInvoice): AdminInvoiceRead {
  return {
    id: invoice.id,
    stripe_invoice_id: invoice.stripeInvoiceId,
    customer_type: typedToLowercase(invoice.subscription.customerType),
    customer_id: invoice.subscription.customerId,
    subscription_id: invoice.subscription.id,
    current_product_id: invoice.subscription.productId,
    current_product_display_name: getProductDisplayName(invoice.subscription.product),
    is_subscription_creation_invoice: invoice.isSubscriptionCreationInvoice,
    status: normalizeInvoiceStatus(invoice.status),
    amount_total: invoice.amountTotal,
    amount_paid: invoice.amountPaid,
    currency: invoice.currency,
    hosted_invoice_url: invoice.hostedInvoiceUrl,
    created_at_millis: invoice.createdAt.getTime(),
    paid_at_millis: invoice.paidAt?.getTime() ?? null,
  };
}

import { getEnvVariable } from "@hexclave/shared/dist/utils/env";
import { urlString } from "@hexclave/shared/dist/utils/urls";
import { randomUUID } from "node:crypto";
import { vi } from "vitest";
import { it } from "../../../../../helpers";
import { Auth, Payments, Project, niceBackendFetch } from "../../../../backend-helpers";
import { createPurchaseCode, setupProjectWithPaymentsConfig } from "../../../../helpers/payments";

const product = {
  displayName: "Invoice Listing Plan",
  customerType: "user",
  serverOnly: false,
  stackable: false,
  prices: { monthly: { USD: "12.00", interval: [1, "month"] } },
  includedItems: {},
};

// Fixed (rather than "now"-relative) timestamps keep `paid_at_millis` stable in
// the inline snapshots below.
const PAID_AT_SECONDS = 1_760_000_000;

/**
 * Sets up a project with payments and returns a helper that creates a
 * `SubscriptionInvoice` row by delivering a mocked Stripe `invoice.updated`
 * webhook. That's the same path production invoices take (see
 * `upsertStripeInvoice`), so the listed rows have the real shape.
 */
async function setupProjectWithInvoiceWebhooks() {
  await setupProjectWithPaymentsConfig({ testMode: false });
  await Project.updateConfig({ "payments.products.invoice-plan": product });
  const accountInfo = await niceBackendFetch("/api/latest/internal/payments/stripe/account-info", { accessType: "admin" });
  if (accountInfo.status !== 200) {
    throw new Error(`Failed to read Stripe account info: ${accountInfo.status}`);
  }
  const accountId: string = accountInfo.body.account_id;

  async function createUserCustomer() {
    const { userId } = await Auth.fastSignUp();
    // The purchase code embeds the tenancy id, which the mocked Stripe account
    // metadata needs in order to route the webhook to this project.
    const code = await createPurchaseCode({ userId, productId: "invoice-plan" });
    const tenancyId = code.split("_")[0];
    const suffix = randomUUID();
    const subscription = {
      id: `sub_invoices_${suffix}`,
      status: "active",
      items: { data: [{ quantity: 1, current_period_start: PAID_AT_SECONDS - 60, current_period_end: PAID_AT_SECONDS + 30 * 24 * 3600 }] },
      metadata: { productId: "invoice-plan", product: JSON.stringify(product), priceId: "monthly" },
      cancel_at_period_end: false,
    };
    const stripeCustomerId = `cus_invoices_${suffix}`;

    async function sendInvoice(invoice: {
      status: "draft" | "open" | "paid" | "uncollectible" | "void",
      total: number,
      amountPaid: number,
      billingReason: "subscription_create" | "subscription_cycle",
      hostedInvoiceUrl: string | null,
      paid: boolean,
    }) {
      const stripeInvoiceId = `in_invoices_${randomUUID()}`;
      const response = await Payments.sendStripeWebhook({
        id: `evt_invoices_${randomUUID()}`,
        type: "invoice.updated",
        created: PAID_AT_SECONDS + 60,
        account: accountId,
        data: {
          object: {
            id: stripeInvoiceId,
            customer: stripeCustomerId,
            status: invoice.status,
            total: invoice.total,
            amount_paid: invoice.amountPaid,
            currency: "usd",
            billing_reason: invoice.billingReason,
            hosted_invoice_url: invoice.hostedInvoiceUrl,
            status_transitions: {
              paid_at: invoice.paid ? PAID_AT_SECONDS : null,
              marked_uncollectible_at: null,
              voided_at: null,
              finalized_at: PAID_AT_SECONDS - 60,
            },
            lines: { data: [{ parent: { subscription_item_details: { subscription: subscription.id } } }] },
            stack_stripe_mock_data: {
              "accounts.retrieve": { metadata: { tenancyId } },
              "customers.retrieve": { metadata: { customerId: userId, customerType: "USER" } },
              "subscriptions.list": { data: [subscription] },
            },
          },
        },
      }, { secret: getEnvVariable("STACK_STRIPE_WEBHOOK_SECRET", "mock_stripe_webhook_secret") });
      if (response.status !== 200) {
        throw new Error(`Stripe webhook was rejected: ${response.status}`);
      }
      return stripeInvoiceId;
    }

    // Mimics the Stripe side of a plan switch: the subscription keeps its id but points to another product, which the
    // next webhook syncs. (The product id isn't synced by webhooks; the plan switch route updates it directly.)
    function switchPlan(newProductId: string, newProduct: typeof product) {
      subscription.metadata = { productId: newProductId, product: JSON.stringify(newProduct), priceId: "monthly" };
    }

    return { userId, sendInvoice, switchPlan };
  }

  return { createUserCustomer };
}

async function waitForAdminInvoiceCount(query: string, expected: number) {
  await vi.waitFor(async () => {
    const response = await niceBackendFetch(`/api/latest/internal/payments/invoices${query}`, { accessType: "admin" });
    if (response.status !== 200) {
      throw new Error(`Unexpected status ${response.status}`);
    }
    if (response.body.items.length !== expected) {
      throw new Error(`Expected ${expected} invoices, got ${response.body.items.length}`);
    }
  }, { timeout: 10_000, interval: 250 });
}

it("returns an empty list for a project without invoices", async ({ expect }) => {
  await Project.createAndSwitch();

  const response = await niceBackendFetch("/api/latest/internal/payments/invoices", { accessType: "admin" });
  expect(response).toMatchInlineSnapshot(`
    NiceResponse {
      "status": 200,
      "body": {
        "items": [],
        "next_cursor": null,
      },
      "headers": Headers { <some fields may have been hidden> },
    }
  `);
});

it("is only accessible with admin access", async ({ expect }) => {
  await Project.createAndSwitch();
  await Auth.fastSignUp();

  const clientResponse = await niceBackendFetch("/api/latest/internal/payments/invoices", { accessType: "client" });
  expect(clientResponse.status).toBe(401);
  expect(clientResponse.body.code).toBe("INSUFFICIENT_ACCESS_TYPE");

  const serverResponse = await niceBackendFetch("/api/latest/internal/payments/invoices", { accessType: "server" });
  expect(serverResponse.status).toBe(401);
  expect(serverResponse.body.code).toBe("INSUFFICIENT_ACCESS_TYPE");
});

it("requires customer_type and customer_id to be provided together", async ({ expect }) => {
  await Project.createAndSwitch();

  const onlyType = await niceBackendFetch("/api/latest/internal/payments/invoices?customer_type=user", { accessType: "admin" });
  expect(onlyType).toMatchInlineSnapshot(`
    NiceResponse {
      "status": 400,
      "body": "customer_type and customer_id must be provided together.",
      "headers": Headers { <some fields may have been hidden> },
    }
  `);

  const onlyId = await niceBackendFetch("/api/latest/internal/payments/invoices?customer_id=abc", { accessType: "admin" });
  expect(onlyId.status).toBe(400);
  expect(onlyId.body).toBe("customer_type and customer_id must be provided together.");
});

it("rejects an unknown cursor", async ({ expect }) => {
  await Project.createAndSwitch();

  const response = await niceBackendFetch(`/api/latest/internal/payments/invoices?cursor=${randomUUID()}`, { accessType: "admin" });
  expect(response).toMatchInlineSnapshot(`
    NiceResponse {
      "status": 400,
      "body": "Invalid cursor",
      "headers": Headers { <some fields may have been hidden> },
    }
  `);
});

it("accepts custom customers in the filter", async ({ expect }) => {
  await Project.createAndSwitch();

  const response = await niceBackendFetch("/api/latest/internal/payments/invoices?customer_type=custom&customer_id=org-123", { accessType: "admin" });
  expect(response.status).toBe(200);
  expect(response.body).toEqual({ items: [], next_cursor: null });
});

it("lists invoices across the project, filters by customer, and paginates", async ({ expect }) => {
  const { createUserCustomer } = await setupProjectWithInvoiceWebhooks();
  const alice = await createUserCustomer();
  const bob = await createUserCustomer();

  await alice.sendInvoice({
    status: "paid",
    total: 1200,
    amountPaid: 1200,
    billingReason: "subscription_create",
    hostedInvoiceUrl: "https://invoice.stripe.com/i/alice-first",
    paid: true,
  });
  await waitForAdminInvoiceCount("", 1);
  await alice.sendInvoice({
    status: "open",
    total: 1200,
    amountPaid: 0,
    billingReason: "subscription_cycle",
    hostedInvoiceUrl: "https://invoice.stripe.com/i/alice-second",
    paid: false,
  });
  await waitForAdminInvoiceCount("", 2);
  await bob.sendInvoice({
    status: "paid",
    total: 1200,
    amountPaid: 1200,
    billingReason: "subscription_create",
    hostedInvoiceUrl: null,
    paid: true,
  });
  await waitForAdminInvoiceCount("", 3);

  // Project-wide: newest first, all customers.
  const all = await niceBackendFetch("/api/latest/internal/payments/invoices", { accessType: "admin" });
  expect(all.status).toBe(200);
  expect(all.body.items.map((invoice: { customer_id: string }) => invoice.customer_id)).toEqual([bob.userId, alice.userId, alice.userId]);
  expect(all.body.items[0].customer_id).toBe(bob.userId);
  expect(all.body.items[1].customer_id).toBe(alice.userId);
  expect(all).toMatchInlineSnapshot(`
    NiceResponse {
      "status": 200,
      "body": {
        "items": [
          {
            "amount_paid": 1200,
            "amount_total": 1200,
            "created_at_millis": <stripped field 'created_at_millis'>,
            "currency": "USD",
            "current_product_display_name": "Invoice Listing Plan",
            "current_product_id": "invoice-plan",
            "customer_id": "<stripped UUID>",
            "customer_type": "user",
            "hosted_invoice_url": null,
            "id": "<stripped UUID>",
            "is_subscription_creation_invoice": true,
            "paid_at_millis": 1760000000000,
            "status": "paid",
            "stripe_invoice_id": "in_invoices_<stripped UUID>",
            "subscription_id": "<stripped UUID>",
          },
          {
            "amount_paid": null,
            "amount_total": 1200,
            "created_at_millis": <stripped field 'created_at_millis'>,
            "currency": "USD",
            "current_product_display_name": "Invoice Listing Plan",
            "current_product_id": "invoice-plan",
            "customer_id": "<stripped UUID>",
            "customer_type": "user",
            "hosted_invoice_url": "https://invoice.stripe.com/i/alice-second",
            "id": "<stripped UUID>",
            "is_subscription_creation_invoice": false,
            "paid_at_millis": null,
            "status": "open",
            "stripe_invoice_id": "in_invoices_<stripped UUID>",
            "subscription_id": "<stripped UUID>",
          },
          {
            "amount_paid": 1200,
            "amount_total": 1200,
            "created_at_millis": <stripped field 'created_at_millis'>,
            "currency": "USD",
            "current_product_display_name": "Invoice Listing Plan",
            "current_product_id": "invoice-plan",
            "customer_id": "<stripped UUID>",
            "customer_type": "user",
            "hosted_invoice_url": "https://invoice.stripe.com/i/alice-first",
            "id": "<stripped UUID>",
            "is_subscription_creation_invoice": true,
            "paid_at_millis": 1760000000000,
            "status": "paid",
            "stripe_invoice_id": "in_invoices_<stripped UUID>",
            "subscription_id": "<stripped UUID>",
          },
        ],
        "next_cursor": null,
      },
      "headers": Headers { <some fields may have been hidden> },
    }
  `);
  // Alice's two invoices belong to the same subscription; Bob's to another.
  expect(all.body.items[1].subscription_id).toBe(all.body.items[2].subscription_id);
  expect(all.body.items[0].subscription_id).not.toBe(all.body.items[1].subscription_id);

  // Filtered to one customer.
  const aliceOnly = await niceBackendFetch(`/api/latest/internal/payments/invoices?customer_type=user&customer_id=${alice.userId}`, { accessType: "admin" });
  expect(aliceOnly.status).toBe(200);
  expect(aliceOnly.body.items.map((invoice: { hosted_invoice_url: string | null }) => invoice.hosted_invoice_url)).toMatchInlineSnapshot(`
    [
      "https://invoice.stripe.com/i/alice-second",
      "https://invoice.stripe.com/i/alice-first",
    ]
  `);

  // The customer id alone isn't enough: the same id under another customer type matches nothing.
  const wrongType = await niceBackendFetch(`/api/latest/internal/payments/invoices?customer_type=team&customer_id=${alice.userId}`, { accessType: "admin" });
  expect(wrongType.status).toBe(200);
  expect(wrongType.body).toEqual({ items: [], next_cursor: null });

  // Cursor pagination walks every invoice exactly once, in order.
  const firstPage = await niceBackendFetch("/api/latest/internal/payments/invoices?limit=2", { accessType: "admin" });
  expect(firstPage.status).toBe(200);
  expect(firstPage.body.items.map((invoice: { id: string }) => invoice.id)).toEqual(all.body.items.slice(0, 2).map((invoice: { id: string }) => invoice.id));
  expect(firstPage.body.next_cursor).toBe(all.body.items[1].id);

  const secondPage = await niceBackendFetch(`/api/latest/internal/payments/invoices?limit=2&cursor=${firstPage.body.next_cursor}`, { accessType: "admin" });
  expect(secondPage.status).toBe(200);
  expect(secondPage.body.items.map((invoice: { id: string }) => invoice.id)).toEqual([all.body.items[2].id]);
  expect(secondPage.body.next_cursor).toBe(null);

  // A page that ends exactly at the last invoice doesn't point to an empty next page.
  const exactPage = await niceBackendFetch("/api/latest/internal/payments/invoices?limit=3", { accessType: "admin" });
  expect(exactPage.body.items).toHaveLength(3);
  expect(exactPage.body.next_cursor).toBe(null);

  // Cursors only work with the filter they came from.
  const otherCustomersCursor = await niceBackendFetch(`/api/latest/internal/payments/invoices?customer_type=user&customer_id=${alice.userId}&cursor=${all.body.items[0].id}`, { accessType: "admin" });
  expect(otherCustomersCursor.status).toBe(400);
  expect(otherCustomersCursor.body).toBe("Invalid cursor");

  // The client-facing per-customer route reads the same rows (it shares the
  // query helper), scoped to the signed-in customer.
  const clientList = await niceBackendFetch(`/api/latest/payments/invoices/user/${bob.userId}`, { accessType: "client" });
  expect(clientList).toMatchInlineSnapshot(`
    NiceResponse {
      "status": 200,
      "body": {
        "is_paginated": true,
        "items": [
          {
            "amount_total": 1200,
            "created_at_millis": <stripped field 'created_at_millis'>,
            "hosted_invoice_url": null,
            "status": "paid",
          },
        ],
        "pagination": { "next_cursor": null },
      },
      "headers": Headers { <some fields may have been hidden> },
    }
  `);
  const clientListWithEmptyCursor = await niceBackendFetch(`/api/latest/payments/invoices/user/${bob.userId}?cursor=`, { accessType: "client" });
  expect(clientListWithEmptyCursor.status).toBe(200);
  expect(clientListWithEmptyCursor.body).toEqual(clientList.body);
}, 60_000);

it("reports the subscription's current product on invoices from before a plan switch", async ({ expect }) => {
  const { createUserCustomer } = await setupProjectWithInvoiceWebhooks();
  const customer = await createUserCustomer();
  const invoice = { status: "paid", total: 1200, amountPaid: 1200, hostedInvoiceUrl: null, paid: true } as const;

  await customer.sendInvoice({ ...invoice, billingReason: "subscription_create" });
  await waitForAdminInvoiceCount("", 1);

  customer.switchPlan("bigger-invoice-plan", { ...product, displayName: "Bigger Invoice Plan" });
  await customer.sendInvoice({ ...invoice, billingReason: "subscription_cycle" });
  await waitForAdminInvoiceCount("", 2);

  const response = await niceBackendFetch("/api/latest/internal/payments/invoices", { accessType: "admin" });
  expect(response.body.items.map((item: { current_product_display_name: string }) => item.current_product_display_name)).toMatchInlineSnapshot(`
    [
      "Bigger Invoice Plan",
      "Bigger Invoice Plan",
    ]
  `);
}, 60_000);

it("returns the negative totals of credit invoices", async ({ expect }) => {
  const { createUserCustomer } = await setupProjectWithInvoiceWebhooks();
  const customer = await createUserCustomer();

  await customer.sendInvoice({ status: "paid", total: -500, amountPaid: 0, billingReason: "subscription_create", hostedInvoiceUrl: null, paid: true });
  await waitForAdminInvoiceCount("", 1);

  const response = await niceBackendFetch("/api/latest/internal/payments/invoices", { accessType: "admin" });
  expect(response.body.items[0].amount_total).toBe(-500);
}, 60_000);

it("rejects invalid limits", async ({ expect }) => {
  await Project.createAndSwitch();
  for (const limit of ["0", "201", "1.5", "abc", "-1"]) {
    const response = await niceBackendFetch(urlString`/api/latest/internal/payments/invoices?limit=${limit}`, { accessType: "admin" });
    expect(response.status, `limit=${limit}`).toBe(400);
    expect(response.body.code).toBe("SCHEMA_ERROR");
  }
});

import type * as yup from "yup";
import { yupArray, yupBoolean, yupNumber, yupObject, yupString } from "../../schema-fields";

// Stripe's invoice statuses (https://docs.stripe.com/invoicing/overview#invoice-statuses).
export const INVOICE_STATUSES = ["draft", "open", "paid", "uncollectible", "void"] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

const invoiceStatusSchema = yupString().oneOf(INVOICE_STATUSES).nullable().defined();

export const customerInvoiceReadSchema = yupObject({
  created_at_millis: yupNumber().defined(),
  status: invoiceStatusSchema,
  amount_total: yupNumber().integer().defined(),
  hosted_invoice_url: yupString().nullable().defined(),
}).defined();

export type CustomerInvoiceRead = yup.InferType<typeof customerInvoiceReadSchema>;

export const customerInvoicesListResponseSchema = yupObject({
  items: yupArray(customerInvoiceReadSchema).defined(),
  is_paginated: yupBoolean().oneOf([true]).defined(),
  pagination: yupObject({
    next_cursor: yupString().nullable().defined(),
  }).defined(),
}).defined();

export type CustomerInvoicesListResponse = yup.InferType<typeof customerInvoicesListResponseSchema>;

export type ListCustomerInvoicesOptions = {
  customer_type: "user" | "team",
  customer_id: string,
  cursor?: string,
  limit?: number,
};

// ─── Admin (dashboard) invoice listing ──────────────────────────────────────
// The client endpoint above only exposes what an end user needs to see about
// their own invoices. The admin endpoint (`GET /internal/payments/invoices`)
// lists invoices across the whole project (optionally filtered to one
// customer) and includes the extra fields the dashboard needs to identify the
// customer, the subscription/product the invoice was for, and the Stripe ids
// to cross-reference in the Stripe dashboard.

export const adminInvoiceReadSchema = yupObject({
  id: yupString().defined(),
  stripe_invoice_id: yupString().defined(),
  customer_type: yupString().oneOf(["user", "team", "custom"]).defined(),
  customer_id: yupString().defined(),
  subscription_id: yupString().defined(),
  // The subscription's product as of now. Invoices don't record which product they were for, so after a plan switch
  // this differs from what older invoices of the same subscription charged for.
  current_product_id: yupString().nullable().defined(),
  current_product_display_name: yupString().nullable().defined(),
  // True for the first invoice of a subscription (Stripe `billing_reason` of
  // `subscription_create`), false for renewals/proration invoices.
  is_subscription_creation_invoice: yupBoolean().defined(),
  status: invoiceStatusSchema,
  // Amounts are integers in the currency's smallest unit, as reported by Stripe.
  amount_total: yupNumber().integer().nullable().defined(),
  amount_paid: yupNumber().integer().nullable().defined(),
  // Uppercase ISO 4217 code. Null for invoices recorded before the currency
  // was tracked.
  currency: yupString().nullable().defined(),
  hosted_invoice_url: yupString().nullable().defined(),
  created_at_millis: yupNumber().defined(),
  paid_at_millis: yupNumber().nullable().defined(),
}).defined();

export type AdminInvoiceRead = yup.InferType<typeof adminInvoiceReadSchema>;

export const adminInvoicesListResponseSchema = yupObject({
  items: yupArray(adminInvoiceReadSchema).defined(),
  next_cursor: yupString().nullable().defined(),
}).defined();

export type AdminInvoicesListResponse = yup.InferType<typeof adminInvoicesListResponseSchema>;

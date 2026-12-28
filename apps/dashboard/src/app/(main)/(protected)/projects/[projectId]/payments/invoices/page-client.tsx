"use client";

import { InvoiceTable } from "@/components/payments/invoice-table";
import { PageLayout } from "../../page-layout";

export default function PageClient() {
  return (
    <PageLayout
      title="Invoices"
      description="Every invoice issued for your customers' subscriptions. Open an invoice to view it or download the PDF."
    >
      <InvoiceTable />
    </PageLayout>
  );
}

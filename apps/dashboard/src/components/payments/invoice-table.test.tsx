import { describe, expect, it, vi } from "vitest";
import { formatInvoiceAmount } from "./invoice-table";

vi.mock("@/app/(main)/(protected)/projects/[projectId]/use-admin-app", () => ({ useAdminApp: vi.fn() }));

describe("formatInvoiceAmount", () => {
  it("formats positive and zero totals", () => {
    expect(formatInvoiceAmount(1200, "USD")).toBe("$12.00");
    expect(formatInvoiceAmount(0, "USD")).toBe("$0.00");
    expect(formatInvoiceAmount(500, "JPY")).toBe("¥500");
  });

  it("formats the negative totals of credit invoices instead of throwing", () => {
    expect(formatInvoiceAmount(-1234, "USD")).toBe("-$12.34");
    expect(formatInvoiceAmount(-5, "USD")).toBe("-$0.05");
    expect(formatInvoiceAmount(-500, "JPY")).toBe("-¥500");
  });

  it("shows a placeholder when the total is unknown", () => {
    expect(formatInvoiceAmount(null, "USD")).toBe("—");
  });
});

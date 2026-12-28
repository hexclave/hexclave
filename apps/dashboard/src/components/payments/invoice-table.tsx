'use client';

import { useAdminApp } from '@/app/(main)/(protected)/projects/[projectId]/use-admin-app';
import { DesignAlert, DesignBadge, DesignButton, type DesignBadgeColor } from '@/components/design-components';
import type { AdminInvoice } from '@hexclave/next';
import { DataGrid, useDataGridUrlState, useDataSource, type DataGridColumnDef, type DataGridDataSource } from '@hexclave/dashboard-ui-components';
import { stripeUnitsToMoneyAmount } from '@hexclave/shared/dist/utils/currencies';
import { SUPPORTED_CURRENCIES } from '@hexclave/shared/dist/utils/currency-constants';
import { captureError } from '@hexclave/shared/dist/utils/errors';
import { ArrowSquareOutIcon, ReceiptIcon } from '@phosphor-icons/react';
import { useCallback, useMemo } from 'react';
import { CustomerCell } from './customer-cell';
import type { CustomerType } from './customer-selector';

const INVOICE_TABLE_PAGE_SIZE = 50;

const DATE_SHORT = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const DATE_LONG = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });

const STATUS_BADGES: Record<NonNullable<AdminInvoice['status']>, { label: string, color: DesignBadgeColor }> = {
  paid: { label: 'Paid', color: 'green' },
  open: { label: 'Open', color: 'blue' },
  draft: { label: 'Draft', color: 'cyan' },
  uncollectible: { label: 'Uncollectible', color: 'red' },
  void: { label: 'Void', color: 'orange' },
};

/**
 * Formats an invoice amount, which Stripe reports in the currency's smallest
 * unit (eg. cents for USD, whole yen for JPY).
 */
export function formatInvoiceAmount(stripeUnits: number | null, currencyCode: string | null): string {
  if (stripeUnits == null) {
    return '—';
  }
  // Hexclave always creates Stripe subscriptions in USD (see the purchase
  // session route), and `currency` is recorded for every invoice Stripe sends
  // us now; it's only null on invoices stored before that column existed,
  // which were therefore USD.
  const code = currencyCode ?? 'USD';
  const currency = SUPPORTED_CURRENCIES.find((supported) => supported.code === code);
  if (currency == null) {
    captureError('invoice-table-unsupported-currency', new Error(`Invoice has a currency the dashboard doesn't know how to format: ${code}`));
    return `${stripeUnits} ${code} (minor units)`;
  }
  // Invoice totals are negative when the customer is owed a credit (eg. proration after a downgrade), but
  // MoneyAmount can't represent negative values, so convert the absolute value and put the sign back.
  const absoluteAmount = Number(stripeUnitsToMoneyAmount(Math.abs(stripeUnits), currency));
  const amount = stripeUnits < 0 ? -absoluteAmount : absoluteAmount;
  return amount.toLocaleString(undefined, {
    style: 'currency',
    currency: currency.code,
    minimumFractionDigits: currency.decimals,
    maximumFractionDigits: currency.decimals,
  });
}

function createInvoiceColumns(options: { showCustomer: boolean }): DataGridColumnDef<AdminInvoice>[] {
  return [
    {
      id: 'createdAt',
      header: 'Date',
      width: 130,
      sortable: false,
      renderCell: ({ row }) => (
        <span className="text-sm text-muted-foreground tabular-nums" title={DATE_LONG.format(row.createdAt)}>
          {DATE_SHORT.format(row.createdAt)}
        </span>
      ),
    },
    ...(options.showCustomer ? [{
      id: 'customer',
      header: 'Customer',
      width: 200,
      minWidth: 140,
      flex: 1,
      sortable: false,
      renderCell: ({ row }) => <CustomerCell customerType={row.customerType} customerId={row.customerId} />,
    } satisfies DataGridColumnDef<AdminInvoice>] : []),
    {
      // Not simply "Product": after a plan switch, older invoices were for a different product than the one shown here.
      id: 'currentProduct',
      header: 'Current product',
      width: 220,
      flex: 1,
      sortable: false,
      cellOverflow: 'wrap',
      renderCell: ({ row }) => (
        <div className="flex min-w-0 flex-col py-1">
          <span className="truncate text-sm font-medium text-foreground" title={row.currentProductId ?? undefined}>
            {row.currentProductDisplayName ?? row.currentProductId ?? 'Unknown product'}
          </span>
          <span className="truncate text-xs text-muted-foreground">
            {/* Not "Renewal", as this also covers eg. prorations after a plan switch */}
            {row.isSubscriptionCreationInvoice ? 'New subscription' : 'Existing subscription'}
          </span>
        </div>
      ),
    },
    {
      id: 'status',
      header: 'Status',
      width: 130,
      sortable: false,
      renderCell: ({ row }) => {
        if (row.status == null) {
          return <span className="text-sm text-muted-foreground">Unknown</span>;
        }
        const badge = STATUS_BADGES[row.status];
        return <DesignBadge label={badge.label} color={badge.color} size="sm" />;
      },
    },
    {
      id: 'amount',
      header: 'Amount',
      width: 120,
      align: 'right',
      sortable: false,
      renderCell: ({ row }) => (
        <span className="text-sm font-medium tabular-nums text-foreground">
          {formatInvoiceAmount(row.amountTotal, row.currency)}
        </span>
      ),
    },
    {
      id: 'invoice',
      header: 'Invoice',
      width: 110,
      sortable: false,
      renderCell: ({ row }) => {
        // User-facing copy here deliberately never names the payment processor;
        // the dashboard presents invoices as Hexclave's own.
        if (row.hostedInvoiceUrl == null) {
          return (
            <span className="text-sm text-muted-foreground" title="No invoice page is available for this invoice (eg. it is still a draft)">
              —
            </span>
          );
        }
        return (
          <a
            href={row.hostedInvoiceUrl}
            target="_blank"
            rel="noopener noreferrer"
            title="View this invoice or download the PDF"
            className="inline-flex items-center gap-1 text-sm font-medium text-foreground underline-offset-4 hover:underline"
          >
            View
            <ArrowSquareOutIcon className="h-3.5 w-3.5" aria-hidden />
          </a>
        );
      },
    },
  ];
}

/**
 * Infinite-scrolling list of invoices, newest first. Without `customer` it
 * lists every invoice in the project (the Payments → Invoices page); with it,
 * only that customer's invoices (the user/team/customer payments views), in
 * which case the customer column is redundant and hidden.
 */
export function InvoiceTable({ customer }: { customer?: { type: CustomerType, id: string } }) {
  const app = useAdminApp();
  const customerType = customer?.type;
  const customerId = customer?.id;

  const dataSource = useMemo<DataGridDataSource<AdminInvoice>>(
    () => async function* (params) {
      const cursor = typeof params.cursor === 'string' ? params.cursor : undefined;
      const pageOptions = { limit: INVOICE_TABLE_PAGE_SIZE, cursor };
      const result = await app.listProjectInvoices(
        customerType != null && customerId != null
          ? { ...pageOptions, customerType, customerId }
          : pageOptions,
      );
      yield {
        rows: result.invoices,
        hasMore: result.nextCursor != null,
        nextCursor: result.nextCursor ?? undefined,
      };
    },
    [app, customerType, customerId],
  );

  const showCustomer = customer == null;
  const columns = useMemo(() => createInvoiceColumns({ showCustomer }), [showCustomer]);
  const getRowId = useCallback((row: AdminInvoice) => row.id, []);
  const [gridState, setGridState] = useDataGridUrlState(columns, { paramPrefix: customer == null ? 'invoices' : `${customer.type}invoices` });

  const gridData = useDataSource({
    dataSource,
    columns,
    getRowId,
    sorting: gridState.sorting,
    quickSearch: gridState.quickSearch,
    pagination: gridState.pagination,
    paginationMode: 'infinite',
  });

  if (gridData.error != null && gridData.rows.length === 0) {
    return (
      <DesignAlert
        variant="error"
        title="Failed to load invoices"
        description={
          <div className="flex flex-col items-start gap-2">
            <span>{gridData.error.message}</span>
            <DesignButton variant="secondary" size="sm" onClick={gridData.reload}>Retry</DesignButton>
          </div>
        }
      />
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {gridData.error != null && (
        <DesignAlert
          variant="error"
          title="Failed to load more invoices"
          description={
            <div className="flex flex-col items-start gap-2">
              <span>{gridData.error.message}</span>
              <DesignButton variant="secondary" size="sm" onClick={gridData.reload}>Retry</DesignButton>
            </div>
          }
        />
      )}
      <DataGrid
        columns={columns}
        rows={gridData.rows}
        getRowId={getRowId}
        isLoading={gridData.isLoading}
        isRefetching={gridData.isRefetching}
        state={gridState}
        onChange={setGridState}
        paginationMode="infinite"
        hasMore={gridData.hasMore}
        isLoadingMore={gridData.isLoadingMore}
        onLoadMore={gridData.loadMore}
        toolbar={false}
        footer={false}
        fillHeight={false}
        rowHeight="auto"
        estimatedRowHeight={52}
        emptyState={
          <div className="mx-auto flex max-w-md flex-col items-center gap-3 py-8 text-center">
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-muted">
              <ReceiptIcon className="h-5 w-5 text-muted-foreground" aria-hidden />
            </div>
            <div className="text-sm font-medium text-foreground">No invoices yet</div>
            <p className="text-sm text-muted-foreground">
              {customer == null
                ? 'Invoices appear here once customers have paid subscriptions.'
                : 'Invoices appear here once this customer has a paid subscription.'}
            </p>
          </div>
        }
      />
    </div>
  );
}

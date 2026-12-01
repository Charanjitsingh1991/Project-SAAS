import { sql } from "drizzle-orm";
import { schema } from "@/db";

/** Open balance of an invoice in the workspace base currency (document balance at the invoice's own rate, as carried in receivables). */
export const invoiceBaseBalanceSql = sql<number>`round((${schema.invoices.total} - ${schema.invoices.amountPaid} - ${schema.invoices.amountCredited}) * ${schema.invoices.exchangeRate})`;

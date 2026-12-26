import type { InvoiceLine } from "@sahlkit/core";
import { newId, type ReminderClaimResult } from "@sahlkit/sync-core";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { syncNow } from "@/lib/api";
import { store } from "@/lib/db";
import { deviceTimeZone } from "@/lib/timezone";

/**
 * TanStack Query over the local-first invoice store: reads are instant
 * and offline (Arabic search included), writes land in SQLite + outbox
 * in one transaction, then a sync round runs. Money is minor units.
 */

export function useInvoiceDashboard() {
  return useQuery({
    queryKey: ["invoice-dashboard"],
    queryFn: async () => {
      store.refreshOverdueNotifications({ timeZone: deviceTimeZone() });
      return store.invoiceDashboard({ timeZone: deviceTimeZone() });
    },
  });
}

export function useClients(search = "") {
  return useQuery({
    queryKey: ["clients", search],
    queryFn: async () => store.listClients(search),
  });
}

/** Cursor-paginated invoice list (50/page over the local index). */
export function useInvoices(search = "") {
  return useInfiniteQuery({
    queryKey: ["invoices", search],
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) =>
      store.listInvoicesPage({
        search,
        limit: 50,
        cursor: pageParam,
        timeZone: deviceTimeZone(),
      }),
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  });
}

export function useUnreadNotifications() {
  return useQuery({
    queryKey: ["notifications-unread"],
    queryFn: async () => store.unreadNotificationCount(),
  });
}

function useInvalidateInvoices() {
  const queryClient = useQueryClient();
  return () => {
    for (const key of [
      "invoices",
      "clients",
      "invoice-dashboard",
      "notifications",
      "notifications-unread",
      "outbox",
      "outbox-error",
    ]) {
      void queryClient.invalidateQueries({ queryKey: [key] });
    }
  };
}

async function writeThenSync<T>(write: () => T, invalidate: () => void): Promise<T> {
  const result = write();
  invalidate();
  await syncNow().catch(() => undefined);
  return result;
}

export function useAddClient() {
  const invalidate = useInvalidateInvoices();
  return useMutation({
    mutationFn: async (input: { name: string; phone: string }) =>
      writeThenSync(
        () =>
          store.upsertClient({
            id: newId("cl"),
            opId: newId("op"),
            name: input.name.trim(),
            phone: input.phone.trim(),
            now: Date.now(),
          }),
        invalidate,
      ),
    onSettled: invalidate,
  });
}

export function useCreateInvoice() {
  const invalidate = useInvalidateInvoices();
  return useMutation({
    mutationFn: async (input: {
      clientId: string;
      lines: InvoiceLine[];
      discountBps: number;
      taxBps: number;
      dueDay: string;
      send: boolean;
    }) =>
      writeThenSync(() => {
        const invoice = store.createInvoice({
          id: newId("inv"),
          opId: newId("op"),
          clientId: input.clientId,
          lines: input.lines,
          discountBps: input.discountBps,
          taxBps: input.taxBps,
          dueDay: input.dueDay,
          now: Date.now(),
          timeZone: deviceTimeZone(),
        });
        if (input.send) {
          store.sendInvoice({
            id: invoice.id,
            opId: newId("op"),
            now: Date.now(),
          });
        }
        return store.getInvoice(invoice.id, Date.now(), deviceTimeZone()) ?? invoice;
      }, invalidate),
    onSettled: invalidate,
  });
}

export function useSendInvoice() {
  const invalidate = useInvalidateInvoices();
  return useMutation({
    mutationFn: async (invoiceId: string) =>
      writeThenSync(
        () =>
          store.sendInvoice({
            id: invoiceId,
            opId: newId("op"),
            now: Date.now(),
          }),
        invalidate,
      ),
    onSettled: invalidate,
  });
}

export function useRecordPayment() {
  const invalidate = useInvalidateInvoices();
  return useMutation({
    mutationFn: async (input: { invoiceId: string; amountMinor: number }) =>
      writeThenSync(
        () =>
          store.recordPayment({
            id: newId("pay"),
            // One key per user intent; the mutation is disabled while
            // pending and the store guard makes replays harmless.
            idempotencyKey: newId("op"),
            invoiceId: input.invoiceId,
            amountMinor: input.amountMinor,
            now: Date.now(),
            timeZone: deviceTimeZone(),
          }),
        invalidate,
      ),
    onSettled: invalidate,
  });
}

export function useClaimReminder() {
  const invalidate = useInvalidateInvoices();
  return useMutation({
    mutationFn: async (invoiceId: string): Promise<ReminderClaimResult> =>
      writeThenSync(
        () =>
          store.claimWhatsAppReminder({
            id: newId("rem"),
            opId: newId("op"),
            invoiceId,
            now: Date.now(),
            timeZone: deviceTimeZone(),
          }),
        invalidate,
      ),
    onSettled: invalidate,
  });
}

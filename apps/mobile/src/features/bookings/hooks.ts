import { newId, type LocalBooking } from "@sahlkit/sync-core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { syncNow } from "@/lib/api";
import { store } from "@/lib/db";

/**
 * TanStack Query over the local-first store: reads are instant and offline,
 * writes land in SQLite + outbox in one transaction, then a sync round runs.
 * The UI never declares success before the server confirms — a booking
 * shows "pending" until the claim verdict comes back.
 */

export function useBookings() {
  return useQuery({
    queryKey: ["bookings"],
    queryFn: async (): Promise<LocalBooking[]> => store.listBookings(),
  });
}

export function useSlots() {
  return useQuery({
    queryKey: ["slots"],
    queryFn: async () => store.listSlots(),
  });
}

/** Sync-health metrics: depth, due, oldest age, attempts, retained. */
export function useOutboxMetrics() {
  return useQuery({
    queryKey: ["outbox-metrics"],
    queryFn: async () => store.outboxMetrics(),
  });
}

export function useOutboxCounts() {
  return useQuery({
    queryKey: ["outbox"],
    queryFn: async () => store.outboxCounts(),
  });
}

function useInvalidate() {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: ["bookings"] });
    void queryClient.invalidateQueries({ queryKey: ["slots"] });
    void queryClient.invalidateQueries({ queryKey: ["outbox"] });
    void queryClient.invalidateQueries({ queryKey: ["outbox-metrics"] });
    void queryClient.invalidateQueries({ queryKey: ["outbox-error"] });
    void queryClient.invalidateQueries({ queryKey: ["invoices"] });
    void queryClient.invalidateQueries({ queryKey: ["clients"] });
    void queryClient.invalidateQueries({ queryKey: ["invoice-dashboard"] });
    void queryClient.invalidateQueries({ queryKey: ["notifications"] });
    void queryClient.invalidateQueries({ queryKey: ["notifications-unread"] });
  };
}

export function useCreateBooking() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async (input: { slotId: string; title: string }) => {
      const booking = store.createBooking({
        id: newId("bk"),
        opId: newId("op"),
        slotId: input.slotId,
        title: input.title,
        now: Date.now(),
      });
      invalidate();
      await syncNow().catch(() => undefined);
      return booking;
    },
    onSettled: invalidate,
  });
}

export function useCancelBooking() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async (id: string) => {
      const ok = store.cancelBooking({
        id,
        opId: newId("op"),
        now: Date.now(),
      });
      invalidate();
      if (ok) await syncNow().catch(() => undefined);
      return ok;
    },
    onSettled: invalidate,
  });
}

export function useSync() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: syncNow,
    onSettled: invalidate,
  });
}

export function useOutboxError() {
  return useQuery({
    queryKey: ["outbox-error"],
    queryFn: async () => store.lastOutboxError(),
  });
}

/** Manual retry: revive every stuck op and sync immediately. */
export function useRetryOutbox() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async () => {
      store.retryOutbox(Date.now());
      return syncNow();
    },
    onSettled: invalidate,
  });
}

/** Explicit discard of legacy stuck ops (the only unsent exit). */
export function useDiscardFailed() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async () => store.discardFailed(),
    onSettled: invalidate,
  });
}

import type {
  NotificationCategory,
  NotificationChannel,
} from "@sahlkit/sync-core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { store } from "@/lib/db";

/** Inbox + preferences over the local store (see sync-core inbox). */

export function useNotifications() {
  return useQuery({
    queryKey: ["notifications"],
    queryFn: async () => store.listNotifications(),
  });
}

export function useNotificationPrefs() {
  return useQuery({
    queryKey: ["notification-prefs"],
    queryFn: async () => store.listNotificationPrefs(),
  });
}

function useInvalidateNotifications() {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: ["notifications"] });
    void queryClient.invalidateQueries({ queryKey: ["notifications-unread"] });
    void queryClient.invalidateQueries({ queryKey: ["notification-prefs"] });
  };
}

export function useMarkNotificationRead() {
  const invalidate = useInvalidateNotifications();
  return useMutation({
    mutationFn: async (id: string) =>
      store.markNotificationRead(id, Date.now()),
    onSettled: invalidate,
  });
}

export function useMarkAllNotificationsRead() {
  const invalidate = useInvalidateNotifications();
  return useMutation({
    mutationFn: async () => store.markAllNotificationsRead(Date.now()),
    onSettled: invalidate,
  });
}

export function useSetNotificationPref() {
  const invalidate = useInvalidateNotifications();
  return useMutation({
    mutationFn: async (input: {
      category: NotificationCategory;
      channel: NotificationChannel;
      enabled: boolean;
    }) => store.setNotificationPref(input.category, input.channel, input.enabled),
    onSettled: invalidate,
  });
}

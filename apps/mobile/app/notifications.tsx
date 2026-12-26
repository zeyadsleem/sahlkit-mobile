import type {
  NotificationCategory,
  NotificationChannel,
} from "@sahlkit/sync-core";
import { BellOff } from "lucide-react-native";
import { Pressable, ScrollView, Switch, View } from "react-native";
import { AppText, Button, Card } from "@/components/ui";
import { identity } from "@/lib/identity";
import {
  useMarkAllNotificationsRead,
  useMarkNotificationRead,
  useNotificationPrefs,
  useNotifications,
  useSetNotificationPref,
} from "@/features/notifications/hooks";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";

const CATEGORY_LABEL: Record<NotificationCategory, Parameters<typeof t>[0]> = {
  invoice: "categoryInvoice",
  payment: "categoryPayment",
  reminder: "categoryReminder",
  sync: "categorySync",
  system: "categorySystem",
};

const CHANNEL_LABEL: Record<NotificationChannel, Parameters<typeof t>[0]> = {
  inbox: "channelInbox",
  push: "channelPush",
  whatsapp: "channelWhatsapp",
};

/** Notifications inbox + per-category/channel preferences. */
export default function NotificationsScreen() {
  const notifications = useNotifications();
  const prefs = useNotificationPrefs();
  const markRead = useMarkNotificationRead();
  const markAll = useMarkAllNotificationsRead();
  const setPref = useSetNotificationPref();

  return (
    <ScrollView
      testID="screen-notifications"
      className="flex-1 bg-neutral-50 dark:bg-neutral-950"
      contentContainerClassName="gap-4 px-4 pt-4 pb-10"
    >
      <View className="flex-row items-center justify-between gap-3">
        <AppText className="flex-1 text-xl font-semibold text-neutral-900 dark:text-neutral-50">
          {t("notificationsInbox")}
        </AppText>
        <Button
          testID="mark-all-read"
          label={t("markAllRead")}
          variant="ghost"
          loading={markAll.isPending}
          onPress={() => markAll.mutate()}
        />
      </View>

      {(notifications.data ?? []).length === 0 ? (
        <View testID="notifications-empty" className="items-center gap-3 py-10">
          <BellOff size={36} color={identity.primary} />
          <AppText className="text-base text-neutral-500 dark:text-neutral-400">
            {t("noNotifications")}
          </AppText>
        </View>
      ) : (
        (notifications.data ?? []).map((notification) => (
          <Pressable
            testID={`notification-${notification.id}`}
            key={notification.id}
            accessibilityRole="button"
            accessibilityLabel={notification.title}
            onPress={() => markRead.mutate(notification.id)}
          >
            <Card
              className={cn(
                notification.readAt === null &&
                  "border-brand dark:border-brand-dark",
              )}
            >
              <AppText className="text-base font-semibold text-neutral-900 dark:text-neutral-50">
                {notification.title}
              </AppText>
              <AppText className="mt-1 text-sm leading-5 text-neutral-600 dark:text-neutral-300">
                {notification.body}
              </AppText>
              <AppText className="mt-1 text-sm text-neutral-500 dark:text-neutral-400">
                {t(CATEGORY_LABEL[notification.category])}
                {notification.readAt === null ? ` · ${t("unread")}` : ""}
              </AppText>
            </Card>
          </Pressable>
        ))
      )}

      <Card className="gap-3">
        <AppText className="text-base font-semibold text-neutral-900 dark:text-neutral-50">
          {t("notificationPrefs")}
        </AppText>
        {(prefs.data ?? []).map((pref) => (
          <View
            key={`${pref.category}:${pref.channel}`}
            className="min-h-[44px] flex-row items-center justify-between gap-3"
          >
            <AppText className="flex-1 text-sm text-neutral-700 dark:text-neutral-200">
              {t(CATEGORY_LABEL[pref.category])} — {t(CHANNEL_LABEL[pref.channel])}
            </AppText>
            <Switch
              testID={`pref-${pref.category}-${pref.channel}`}
              value={pref.enabled}
              accessibilityLabel={`${t(CATEGORY_LABEL[pref.category])} ${t(CHANNEL_LABEL[pref.channel])}`}
              onValueChange={(enabled) =>
                setPref.mutate({
                  category: pref.category,
                  channel: pref.channel,
                  enabled,
                })
              }
            />
          </View>
        ))}
      </Card>
    </ScrollView>
  );
}

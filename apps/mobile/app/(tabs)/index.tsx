import { FlashList } from "@shopify/flash-list";
import { router } from "expo-router";
import { CalendarX, RefreshCw, TriangleAlert } from "lucide-react-native";
import { identity } from "@/lib/identity";
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  View,
} from "react-native";
import { AppText, Button, Card } from "@/components/ui";
import { BookingCard } from "@/features/bookings/components/BookingCard";
import {
  useBookings,
  useCancelBooking,
  useDiscardFailed,
  useOutboxCounts,
  useOutboxError,
  useRetryOutbox,
  useSlots,
  useSync,
} from "@/features/bookings/hooks";
import { t } from "@/lib/i18n";

/** Page: thin composition over the bookings feature. */
export default function BookingsScreen() {
  const bookings = useBookings();
  const slots = useSlots();
  const outbox = useOutboxCounts();
  const outboxError = useOutboxError();
  const cancel = useCancelBooking();
  const sync = useSync();
  const retryOutbox = useRetryOutbox();
  const discardFailed = useDiscardFailed();

  const pending = outbox.data?.pending ?? 0;
  const failed = outbox.data?.failed ?? 0;
  const stuck = failed > 0 || (pending > 0 && outboxError.data);

  return (
    <View testID="screen-bookings" className="flex-1 bg-neutral-50 px-4 pt-4 dark:bg-neutral-950">
      <View className="mb-3 flex-row items-center justify-between gap-3">
        <AppText className="flex-1 text-sm leading-5 text-neutral-500 dark:text-neutral-400">
          {t("offlineNote")}
          {pending > 0 ? ` · ${pending} ${t("pending")}` : ""}
        </AppText>
        <Pressable
          testID="sync-now"
          accessibilityRole="button"
          accessibilityLabel={t("syncNow")}
          accessibilityState={{ busy: sync.isPending }}
          disabled={sync.isPending}
          onPress={() => sync.mutate()}
          className="h-11 w-11 items-center justify-center rounded-full border border-neutral-300 dark:border-neutral-700"
        >
          {sync.isPending ? (
            <ActivityIndicator size="small" color={identity.primary} />
          ) : (
            <RefreshCw size={20} color={identity.primary} />
          )}
        </Pressable>
      </View>

      {stuck ? (
        <Card className="mb-3 border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950">
          <View className="flex-row items-start gap-2">
            <TriangleAlert size={20} color="#b45309" />
            <AppText className="flex-1 text-sm leading-5 text-amber-900 dark:text-amber-100">
              {t("syncFailed")}
              {failed > 0 ? ` · ${failed} ${t("failedOps")}` : ""}
            </AppText>
          </View>
          <View className="mt-3 gap-2">
            <Button
              testID="retry-sync"
              label={t("retrySync")}
              loading={retryOutbox.isPending}
              onPress={() => retryOutbox.mutate()}
            />
            {failed > 0 ? (
              <Button
                testID="discard-failed"
                label={t("discardFailed")}
                variant="ghost"
                loading={discardFailed.isPending}
                onPress={() => discardFailed.mutate()}
              />
            ) : null}
          </View>
        </Card>
      ) : null}

      {bookings.isPending ? (
        <View className="flex-1 items-center justify-center gap-3">
          <ActivityIndicator size="large" color={identity.primary} />
          <AppText className="text-base text-neutral-500 dark:text-neutral-400">
            {t("loading")}
          </AppText>
        </View>
      ) : bookings.isError ? (
        <View className="flex-1 items-center justify-center gap-3 px-6">
          <TriangleAlert size={36} color="#b45309" />
          <AppText className="text-center text-base text-neutral-700 dark:text-neutral-200">
            {t("loadError")}
          </AppText>
          <Button label={t("retry")} onPress={() => void bookings.refetch()} />
        </View>
      ) : (
        <FlashList
          data={bookings.data ?? []}
          keyExtractor={(item) => item.id}
          refreshControl={
            <RefreshControl
              refreshing={sync.isPending}
              onRefresh={() => sync.mutate()}
              tintColor={identity.primary}
              colors={[identity.primary]}
            />
          }
          renderItem={({ item }) => (
            <BookingCard
              booking={item}
              slot={slots.data?.find((s) => s.id === item.slotId)}
              onCancel={(id) => cancel.mutate(id)}
            />
          )}
          ListEmptyComponent={
            <View className="mt-16 items-center gap-3 px-6">
              <CalendarX size={40} color={identity.primary} />
              <AppText className="text-center text-base text-neutral-500 dark:text-neutral-400">
                {t("empty")}
              </AppText>
              <Button testID="book-now" label={t("bookNow")} onPress={() => router.navigate("/new")} />
            </View>
          }
        />
      )}
    </View>
  );
}

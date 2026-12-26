import type { Slot } from "@sahlkit/contract";
import type { LocalBooking } from "@sahlkit/sync-core";
import { format } from "date-fns";
import { arEG, enUS } from "date-fns/locale";
import { View } from "react-native";
import { AppText, Badge, Button, Card } from "@/components/ui";
import { getLocale, t } from "@/lib/i18n";

const tone = {
  pending: "amber",
  confirmed: "green",
  rejected: "red",
  cancelled: "neutral",
} as const;

export function BookingCard({
  booking,
  slot,
  onCancel,
}: {
  booking: LocalBooking;
  slot: Slot | undefined;
  onCancel: (id: string) => void;
}) {
  const locale = getLocale() === "ar" ? arEG : enUS;
  return (
    <Card testID={`booking-card-${booking.id}`} className="mb-3">
      <View className="flex-row items-start justify-between gap-3">
        <View className="flex-1">
          <AppText className="text-base font-semibold text-neutral-900 dark:text-neutral-50">
            {booking.title}
          </AppText>
          <AppText className="mt-1 text-sm text-neutral-500 dark:text-neutral-400">
            {slot?.title ?? booking.slotId}
            {slot ? ` · ${format(slot.startsAt, "PPp", { locale })}` : ""}
          </AppText>
        </View>
        <Badge label={t(booking.status)} tone={tone[booking.status]} />
      </View>
      {booking.status === "pending" || booking.status === "confirmed" ? (
        <View className="mt-3">
          <Button
            testID={`booking-cancel-${booking.id}`}
            label={t("cancel")}
            variant="ghost"
            onPress={() => onCancel(booking.id)}
          />
        </View>
      ) : null}
    </Card>
  );
}

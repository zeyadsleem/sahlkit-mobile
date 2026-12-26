import { useForm } from "@tanstack/react-form";
import { router } from "expo-router";
import { CalendarX, TriangleAlert } from "lucide-react-native";
import { identity } from "@/lib/identity";
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  TextInput,
  View,
} from "react-native";
import { z } from "zod";
import { AppText, Button, Card } from "@/components/ui";
import { useCreateBooking, useSlots, useSync } from "@/features/bookings/hooks";
import { cn } from "@/lib/cn";
import { FONT_FAMILY } from "@/lib/fonts";
import { t } from "@/lib/i18n";

const schema = z.object({
  title: z.string().min(2, t("titleRequired")).max(200),
  slotId: z.string().min(1, t("slotRequired")),
});

export default function NewBookingScreen() {
  const slots = useSlots();
  const sync = useSync();
  const create = useCreateBooking();

  const form = useForm({
    defaultValues: { title: "", slotId: "" },
    validators: { onChange: schema },
    onSubmit: async ({ value }) => {
      await create.mutateAsync(value);
      form.reset();
      router.navigate("/");
    },
  });

  return (
    <ScrollView
      testID="screen-new-booking"
      className="flex-1 bg-neutral-50 dark:bg-neutral-950"
      contentContainerClassName="gap-4 px-4 pt-4 pb-10"
      refreshControl={
        <RefreshControl
          refreshing={sync.isPending}
          onRefresh={() => sync.mutate()}
          tintColor={identity.primary}
          colors={[identity.primary]}
        />
      }
    >
      <form.Field name="title">
        {(field) => (
          <View>
            <AppText className="mb-1 text-sm font-medium text-neutral-700 dark:text-neutral-300">
              {t("title")}
            </AppText>
            <TextInput
              testID="booking-title-input"
              accessibilityLabel={t("title")}
              value={field.state.value}
              onChangeText={field.handleChange}
              onBlur={field.handleBlur}
              style={{ fontFamily: FONT_FAMILY.regular }}
              className="min-h-[48px] rounded-xl border border-neutral-300 bg-white px-3 py-3 text-base text-neutral-900 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-50"
            />
            {field.state.meta.isTouched && field.state.meta.errors.length > 0 ? (
              <AppText className="mt-1 text-sm text-red-600 dark:text-red-400">
                {String(field.state.meta.errors[0]?.message ?? "")}
              </AppText>
            ) : null}
          </View>
        )}
      </form.Field>

      <form.Field name="slotId">
        {(field) => (
          <View className="gap-2">
            <AppText className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
              {t("slot")}
            </AppText>
            {slots.isPending ? (
              <View className="items-center gap-2 py-8">
                <ActivityIndicator size="large" color={identity.primary} />
                <AppText className="text-base text-neutral-500 dark:text-neutral-400">
                  {t("loading")}
                </AppText>
              </View>
            ) : slots.isError ? (
              <View className="items-center gap-3 py-8">
                <TriangleAlert size={32} color="#b45309" />
                <AppText className="text-center text-base text-neutral-700 dark:text-neutral-200">
                  {t("loadError")}
                </AppText>
                <Button label={t("retry")} onPress={() => void slots.refetch()} />
              </View>
            ) : (slots.data ?? []).length === 0 ? (
              <View className="items-center gap-2 py-8">
                <CalendarX size={36} color={identity.primary} />
                <AppText className="text-center text-base font-medium text-neutral-700 dark:text-neutral-200">
                  {t("noSlots")}
                </AppText>
                <AppText className="text-center text-sm text-neutral-500 dark:text-neutral-400">
                  {t("noSlotsBody")}
                </AppText>
                <Button
                  label={t("refresh")}
                  variant="ghost"
                  loading={sync.isPending}
                  onPress={() => sync.mutate()}
                />
              </View>
            ) : (
              (slots.data ?? []).map((slot) => {
                const left = Math.max(0, slot.capacity - slot.taken);
                const selected = field.state.value === slot.id;
                return (
                  <Pressable
                    testID={`slot-option-${slot.id}`}
                    key={slot.id}
                    accessibilityRole="radio"
                    accessibilityState={{ selected, disabled: left === 0 }}
                    accessibilityLabel={`${slot.title}, ${left} ${t("seatsLeft")}`}
                    disabled={left === 0}
                    onPress={() => field.handleChange(slot.id)}
                    className="min-h-[44px]"
                  >
                    <Card
                      className={cn(
                        selected && "border-brand dark:border-brand-dark",
                        left === 0 && "opacity-50",
                      )}
                    >
                      <AppText className="text-base font-medium text-neutral-900 dark:text-neutral-50">
                        {slot.title}
                      </AppText>
                      <AppText className="mt-1 text-sm text-neutral-500 dark:text-neutral-400">
                        {left} {t("seatsLeft")}
                      </AppText>
                    </Card>
                  </Pressable>
                );
              })
            )}
            {field.state.meta.isTouched && field.state.meta.errors.length > 0 ? (
              <AppText className="mt-1 text-sm text-red-600 dark:text-red-400">
                {String(field.state.meta.errors[0]?.message ?? "")}
              </AppText>
            ) : null}
          </View>
        )}
      </form.Field>

      {create.isError ? (
        <AppText className="text-sm text-red-600 dark:text-red-400">{t("authFailed")}</AppText>
      ) : null}

      <form.Subscribe selector={(s) => [s.canSubmit, s.isSubmitting] as const}>
        {([canSubmit, isSubmitting]) => (
          <Button
            testID="booking-create"
            label={t("create")}
            disabled={!canSubmit}
            loading={isSubmitting || create.isPending}
            onPress={() => void form.handleSubmit()}
          />
        )}
      </form.Subscribe>
    </ScrollView>
  );
}

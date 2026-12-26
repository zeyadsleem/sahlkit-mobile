import {
  addDaysToDayKey,
  dayKeyInTimeZone,
  formatMoney,
  isDayKey,
  parseMoneyInput,
  percentToBps,
} from "@sahlkit/core";
import { FlashList } from "@shopify/flash-list";
import { router } from "expo-router";
import { Bell, ReceiptText } from "lucide-react-native";
import { useState } from "react";
import { Pressable, RefreshControl, TextInput, View } from "react-native";
import { AppText, Button, Card } from "@/components/ui";
import { InvoiceCard } from "@/features/invoices/components/InvoiceCard";
import { identity } from "@/lib/identity";
import {
  useAddClient,
  useClients,
  useCreateInvoice,
  useInvoiceDashboard,
  useInvoices,
  useUnreadNotifications,
} from "@/features/invoices/hooks";
import { useSync } from "@/features/bookings/hooks";
import { cn } from "@/lib/cn";
import { FONT_FAMILY } from "@/lib/fonts";
import { getLocale, t } from "@/lib/i18n";
import { deviceTimeZone } from "@/lib/timezone";

interface LineDraft {
  description: string;
  qty: string;
  price: string;
}

const inputClass =
  "min-h-[48px] rounded-xl border border-neutral-300 bg-white px-3 py-3 text-base text-neutral-900 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-50";

function Field({
  label,
  value,
  onChangeText,
  keyboardType,
  flex,
  testID,
}: {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  keyboardType?: "default" | "decimal-pad" | "phone-pad";
  flex?: boolean;
  testID?: string;
}) {
  return (
    <View {...(flex ? { className: "flex-1" } : {})}>
      <AppText className="mb-1 text-sm font-medium text-neutral-700 dark:text-neutral-300">
        {label}
      </AppText>
      <TextInput
        {...(testID ? { testID } : {})}
        value={value}
        onChangeText={onChangeText}
        keyboardType={keyboardType ?? "default"}
        accessibilityLabel={label}
        style={{ fontFamily: FONT_FAMILY.regular }}
        className={inputClass}
      />
    </View>
  );
}

/** Page: thin composition over the invoices feature. */
export default function InvoicesScreen() {
  const [search, setSearch] = useState("");
  const [clientName, setClientName] = useState("");
  const [clientPhone, setClientPhone] = useState("");
  const [selectedClientId, setSelectedClientId] = useState("");
  const [lines, setLines] = useState<LineDraft[]>([
    { description: "", qty: "1", price: "" },
  ]);
  const [discount, setDiscount] = useState("0");
  const [tax, setTax] = useState("0");
  const [dueDay, setDueDay] = useState(() =>
    addDaysToDayKey(dayKeyInTimeZone(Date.now(), deviceTimeZone()), 14),
  );
  const [formError, setFormError] = useState("");

  const dashboard = useInvoiceDashboard();
  const clients = useClients();
  const invoices = useInvoices(search);
  const unread = useUnreadNotifications();
  const sync = useSync();
  const addClient = useAddClient();
  const createInvoice = useCreateInvoice();

  const locale = getLocale() === "ar" ? "ar-EG" : "en-EG";
  const money = (minor: number) => formatMoney(minor, { locale });

  const submitClient = () => {
    if (clientName.trim().length < 2) {
      setFormError(t("formInvalid"));
      return;
    }
    setFormError("");
    addClient.mutate(
      { name: clientName, phone: clientPhone },
      {
        onSuccess: (client) => {
          setSelectedClientId(client.id);
          setClientName("");
          setClientPhone("");
        },
      },
    );
  };

  const submitInvoice = (send: boolean) => {
    const parsedLines = lines
      .map((line) => {
        const qty = Number(line.qty.replace(",", "."));
        const unitPriceMinor = parseMoneyInput(line.price);
        if (!line.description.trim() || !(qty > 0) || unitPriceMinor === null) {
          return null;
        }
        return {
          description: line.description.trim(),
          qtyMilli: Math.round(qty * 1000),
          unitPriceMinor,
        };
      })
      .filter((line) => line !== null);
    if (!selectedClientId || parsedLines.length === 0) {
      setFormError(t("formInvalid"));
      return;
    }
    if (!isDayKey(dueDay)) {
      setFormError(t("invalidDueDate"));
      return;
    }
    let discountBps = 0;
    let taxBps = 0;
    try {
      discountBps = percentToBps(Number(discount.replace(",", ".")) || 0);
      taxBps = percentToBps(Number(tax.replace(",", ".")) || 0);
    } catch {
      setFormError(t("formInvalid"));
      return;
    }
    setFormError("");
    createInvoice.mutate(
      {
        clientId: selectedClientId,
        lines: parsedLines,
        discountBps,
        taxBps,
        dueDay,
        send,
      },
      {
        onSuccess: () =>
          setLines([{ description: "", qty: "1", price: "" }]),
      },
    );
  };

  const header = (
    <View className="gap-4 pb-4">
      <View className="flex-row items-center justify-between gap-3">
        <AppText className="flex-1 text-sm leading-5 text-neutral-500 dark:text-neutral-400">
          {t("offlineNote")}
        </AppText>
        <Pressable
          testID="notifications-button"
          accessibilityRole="button"
          accessibilityLabel={`${t("notificationsInbox")} (${unread.data ?? 0} ${t("unread")})`}
          onPress={() => router.navigate("/notifications")}
          className="h-11 min-w-[44px] flex-row items-center justify-center gap-1 rounded-full border border-neutral-300 px-2 dark:border-neutral-700"
        >
          <Bell size={20} color={identity.primary} />
          {(unread.data ?? 0) > 0 ? (
            <AppText className="text-sm font-semibold text-neutral-900 dark:text-neutral-50">
              {unread.data}
            </AppText>
          ) : null}
        </Pressable>
      </View>

      <View className="flex-row gap-2">
        {[
          { label: t("monthIncome"), value: dashboard.data?.monthIncomeMinor ?? 0 },
          { label: t("dueAmount"), value: dashboard.data?.dueMinor ?? 0 },
          { label: t("overdueAmount"), value: dashboard.data?.overdueMinor ?? 0 },
        ].map((bucket) => (
          <Card key={bucket.label} className="flex-1">
            <AppText className="text-sm text-neutral-500 dark:text-neutral-400">
              {bucket.label}
            </AppText>
            <AppText className="mt-1 text-base font-semibold text-neutral-900 dark:text-neutral-50">
              {money(bucket.value)}
            </AppText>
          </Card>
        ))}
      </View>

      <TextInput
        testID="invoice-search"
        value={search}
        onChangeText={setSearch}
        placeholder={t("searchInvoices")}
        accessibilityLabel={t("searchInvoices")}
        style={{ fontFamily: FONT_FAMILY.regular }}
        className={inputClass}
      />

      <Card className="gap-3">
        <AppText className="text-base font-semibold text-neutral-900 dark:text-neutral-50">
          {t("clients")}
        </AppText>
        {(clients.data ?? []).length === 0 ? (
          <AppText className="text-sm text-neutral-500 dark:text-neutral-400">
            {t("noClients")}
          </AppText>
        ) : (
          <View className="flex-row flex-wrap gap-2">
            {(clients.data ?? []).map((client) => (
              <Pressable
                testID={`client-option-${client.id}`}
                key={client.id}
                accessibilityRole="radio"
                accessibilityState={{ selected: selectedClientId === client.id }}
                accessibilityLabel={client.name}
                onPress={() => setSelectedClientId(client.id)}
                className={cn(
                  "min-h-[44px] justify-center rounded-full border px-4 py-2",
                  selectedClientId === client.id
                    ? "border-brand bg-brand dark:border-brand-dark dark:bg-brand-dark"
                    : "border-neutral-300 dark:border-neutral-700",
                )}
              >
                <AppText
                  className={cn(
                    "text-sm font-medium",
                    selectedClientId === client.id
                      ? "text-white dark:text-neutral-950"
                      : "text-neutral-900 dark:text-neutral-100",
                  )}
                >
                  {client.name}
                </AppText>
              </Pressable>
            ))}
          </View>
        )}
        <Field testID="client-name" label={t("clientName")} value={clientName} onChangeText={setClientName} />
        <Field
          testID="client-phone"
          label={t("clientPhone")}
          value={clientPhone}
          onChangeText={setClientPhone}
          keyboardType="phone-pad"
        />
        <Button
          testID="add-client"
          label={t("addClient")}
          variant="ghost"
          loading={addClient.isPending}
          onPress={submitClient}
        />
      </Card>

      <Card className="gap-3">
        <AppText className="text-base font-semibold text-neutral-900 dark:text-neutral-50">
          {t("newInvoice")}
        </AppText>
        <AppText className="text-sm text-neutral-500 dark:text-neutral-400">
          {t("selectClient")}
        </AppText>
        {lines.map((line, index) => (
          <View key={index} className="gap-2">
            <Field
              testID={`line-description-${index}`}
              label={t("lineDescription")}
              value={line.description}
              onChangeText={(value) =>
                setLines((prev) =>
                  prev.map((l, i) => (i === index ? { ...l, description: value } : l)),
                )
              }
            />
            <View className="flex-row gap-2">
              <Field
                testID={`line-qty-${index}`}
                label={t("quantity")}
                value={line.qty}
                keyboardType="decimal-pad"
                flex
                onChangeText={(value) =>
                  setLines((prev) =>
                    prev.map((l, i) => (i === index ? { ...l, qty: value } : l)),
                  )
                }
              />
              <Field
                testID={`line-price-${index}`}
                label={t("unitPrice")}
                value={line.price}
                keyboardType="decimal-pad"
                flex
                onChangeText={(value) =>
                  setLines((prev) =>
                    prev.map((l, i) => (i === index ? { ...l, price: value } : l)),
                  )
                }
              />
            </View>
          </View>
        ))}
        <Button
          testID="add-line"
          label={t("addLine")}
          variant="ghost"
          onPress={() =>
            setLines((prev) => [...prev, { description: "", qty: "1", price: "" }])
          }
        />
        <View className="flex-row gap-2">
          <Field
            testID="discount-percent"
            label={t("discountPercent")}
            value={discount}
            keyboardType="decimal-pad"
            flex
            onChangeText={setDiscount}
          />
          <Field
            testID="tax-percent"
            label={t("taxPercent")}
            value={tax}
            keyboardType="decimal-pad"
            flex
            onChangeText={setTax}
          />
        </View>
        <Field testID="due-date" label={t("dueDate")} value={dueDay} onChangeText={setDueDay} />
        {formError ? (
          <AppText className="text-sm text-red-600 dark:text-red-400">{formError}</AppText>
        ) : null}
        <View className="flex-row gap-2">
          <View className="flex-1">
            <Button
              testID="create-draft"
              label={t("createDraft")}
              variant="ghost"
              loading={createInvoice.isPending}
              onPress={() => submitInvoice(false)}
            />
          </View>
          <View className="flex-1">
            <Button
              testID="create-and-send"
              label={t("createAndSend")}
              loading={createInvoice.isPending}
              onPress={() => submitInvoice(true)}
            />
          </View>
        </View>
      </Card>
    </View>
  );

  return (
    <View testID="screen-invoices" className="flex-1 bg-neutral-50 px-4 pt-4 dark:bg-neutral-950">
      <FlashList
        data={invoices.data?.pages.flatMap((page) => page.items) ?? []}
        keyExtractor={(item) => item.id}
        onEndReachedThreshold={0.5}
        onEndReached={() => {
          if (invoices.hasNextPage && !invoices.isFetchingNextPage) {
            void invoices.fetchNextPage();
          }
        }}
        ListFooterComponent={
          invoices.isFetchingNextPage ? (
            <View className="items-center py-4">
              <AppText className="text-sm text-neutral-500 dark:text-neutral-400">
                {t("loading")}
              </AppText>
            </View>
          ) : null
        }
        ListHeaderComponent={header}
        refreshControl={
          <RefreshControl
            refreshing={sync.isPending}
            onRefresh={() => sync.mutate()}
            tintColor={identity.primary}
            colors={[identity.primary]}
          />
        }
        renderItem={({ item }) => <InvoiceCard invoice={item} />}
        ListEmptyComponent={
          <View testID="invoices-empty" className="mt-10 items-center gap-3 px-6">
            <ReceiptText size={40} color={identity.primary} />
            <AppText className="text-center text-base text-neutral-500 dark:text-neutral-400">
              {t("noInvoices")}
            </AppText>
          </View>
        }
      />
    </View>
  );
}

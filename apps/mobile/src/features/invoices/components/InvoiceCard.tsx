import { formatMoney, parseMoneyInput } from "@sahlkit/core";
import type { LocalInvoice } from "@sahlkit/sync-core";
import { MessageCircle, Send } from "lucide-react-native";
import { useState } from "react";
import { Linking, Pressable, TextInput, View } from "react-native";
import { AppText, Badge, Button, Card } from "@/components/ui";
import { identity } from "@/lib/identity";
import {
  useClaimReminder,
  useRecordPayment,
  useSendInvoice,
} from "@/features/invoices/hooks";
import { FONT_FAMILY } from "@/lib/fonts";
import { getLocale, t } from "@/lib/i18n";

const STATUS_LABEL = {
  draft: "invoiceDraft",
  sent: "invoiceSent",
  paid: "invoicePaid",
  overdue: "invoiceOverdue",
  cancelled: "invoiceCancelled",
} as const;

const STATUS_TONE = {
  draft: "neutral",
  sent: "amber",
  paid: "green",
  overdue: "red",
  cancelled: "neutral",
} as const;

export function InvoiceCard({ invoice }: { invoice: LocalInvoice }) {
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const send = useSendInvoice();
  const pay = useRecordPayment();
  const remind = useClaimReminder();
  const locale = getLocale() === "ar" ? "ar-EG" : "en-EG";
  const money = (minor: number) =>
    formatMoney(minor, { currency: invoice.currency, locale });
  const payable =
    invoice.status === "sent" && invoice.remainingMinor > 0;

  const submitPayment = () => {
    const amountMinor = parseMoneyInput(amount, invoice.currency);
    if (!amountMinor || amountMinor <= 0) {
      setNote(t("invalidAmount"));
      return;
    }
    setNote("");
    pay.mutate(
      { invoiceId: invoice.id, amountMinor },
      {
        onSuccess: () => setAmount(""),
        onError: () => setNote(t("paymentFailed")),
      },
    );
  };

  const submitReminder = () => {
    remind.mutate(invoice.id, {
      onSuccess: (result) => {
        if (result.claimed && result.link) {
          setNote("");
          void Linking.openURL(result.link);
        } else {
          setNote(t("alreadyReminded"));
        }
      },
    });
  };

  return (
    <Card testID={`invoice-card-${invoice.id}`} className="mb-3 gap-2">
      <View className="flex-row items-center justify-between gap-2">
        <AppText className="flex-1 text-base font-semibold text-neutral-900 dark:text-neutral-50">
          {t("invoiceNumber")} {invoice.number} — {invoice.clientName}
        </AppText>
        <Badge
          label={t(STATUS_LABEL[invoice.derivedStatus])}
          tone={STATUS_TONE[invoice.derivedStatus]}
        />
      </View>
      {invoice.serverNumber === null ? (
        <AppText testID={`invoice-local-note-${invoice.id}`} className="text-sm text-neutral-500 dark:text-neutral-400">
          {t("localNumberNote")}
        </AppText>
      ) : null}
      {invoice.rejectedPaymentsMinor > 0 ? (
        <AppText testID={`invoice-payment-rejected-${invoice.id}`} className="text-sm text-red-600 dark:text-red-400">
          {t("paymentRejectedNote")}: {money(invoice.rejectedPaymentsMinor)}
        </AppText>
      ) : null}
      <AppText className="text-sm text-neutral-600 dark:text-neutral-300">
        {invoice.lines.map((line) => line.description).join("، ")}
      </AppText>
      <View className="flex-row flex-wrap gap-x-4 gap-y-1">
        <AppText className="text-sm text-neutral-700 dark:text-neutral-200">
          {t("total")}: {money(invoice.totalMinor)}
        </AppText>
        <AppText className="text-sm text-neutral-700 dark:text-neutral-200">
          {t("remaining")}: {money(invoice.remainingMinor)}
        </AppText>
        <AppText className="text-sm text-neutral-500 dark:text-neutral-400">
          {t("dueDate")}: {invoice.dueDay}
        </AppText>
      </View>

      {invoice.status === "draft" ? (
        <Button
          testID={`invoice-send-${invoice.id}`}
          label={t("sendInvoice")}
          loading={send.isPending}
          onPress={() => send.mutate(invoice.id)}
        />
      ) : null}

      {payable ? (
        <View className="gap-2">
          <View className="flex-row items-center gap-2">
            <TextInput
              testID={`invoice-payment-amount-${invoice.id}`}
              value={amount}
              onChangeText={setAmount}
              keyboardType="decimal-pad"
              placeholder={t("paymentAmount")}
              accessibilityLabel={t("paymentAmount")}
              style={{ fontFamily: FONT_FAMILY.regular }}
              className="min-h-[48px] flex-1 rounded-xl border border-neutral-300 bg-white px-3 py-3 text-base text-neutral-900 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-50"
            />
            <View className="flex-1">
              <Button
                testID={`invoice-record-payment-${invoice.id}`}
                label={t("recordPayment")}
                loading={pay.isPending}
                onPress={submitPayment}
              />
            </View>
          </View>
          <Pressable
            testID={`invoice-whatsapp-${invoice.id}`}
            accessibilityRole="button"
            accessibilityLabel={t("whatsappReminder")}
            disabled={remind.isPending}
            onPress={submitReminder}
            className="min-h-[44px] flex-row items-center justify-center gap-2 rounded-xl border border-neutral-300 px-4 py-3 dark:border-neutral-700"
          >
            <MessageCircle size={18} color={identity.primary} />
            <AppText className="text-base font-semibold text-neutral-900 dark:text-neutral-100">
              {t("whatsappReminder")}
            </AppText>
            <Send size={16} color={identity.primary} />
          </Pressable>
        </View>
      ) : null}
      {note ? (
        <AppText className="text-sm text-red-600 dark:text-red-400">{note}</AppText>
      ) : null}
    </Card>
  );
}

import { Tabs } from "expo-router";
import { CalendarCheck, CalendarPlus, ReceiptText, Settings } from "lucide-react-native";
import { t } from "@/lib/i18n";

export default function TabsLayout() {
  return (
    <Tabs screenOptions={{ headerShown: true }}>
      <Tabs.Screen
        name="index"
        options={{
          tabBarButtonTestID: "tab-bookings",
          title: t("bookings"),
          tabBarIcon: ({ color, size }) => (
            <CalendarCheck color={color} size={size} />
          ),
        }}
      />
      <Tabs.Screen
        name="new"
        options={{
          tabBarButtonTestID: "tab-new-booking",
          title: t("newBooking"),
          tabBarIcon: ({ color, size }) => (
            <CalendarPlus color={color} size={size} />
          ),
        }}
      />
      <Tabs.Screen
        name="invoices"
        options={{
          tabBarButtonTestID: "tab-invoices",
          title: t("invoices"),
          tabBarIcon: ({ color, size }) => (
            <ReceiptText color={color} size={size} />
          ),
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          tabBarButtonTestID: "tab-settings",
          title: t("settings"),
          tabBarIcon: ({ color, size }) => (
            <Settings color={color} size={size} />
          ),
        }}
      />
    </Tabs>
  );
}

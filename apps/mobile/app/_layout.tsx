import "../global.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as Network from "expo-network";
import { Stack } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { useEffect, useRef, useState } from "react";
import { AppState, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { syncNow } from "@/lib/api";
import { ErrorView } from "@/components/error-view";
import { adoptOwner, LOCAL_OWNER } from "@/lib/account";
import { useSession } from "@/lib/auth";
import { useAppFonts } from "@/lib/fonts";
import { applyPersistedPreferences, t } from "@/lib/i18n";
import { initDb } from "@/lib/db";

// Restore theme + locale + RTL direction BEFORE first render, so the
// first frame is already correct (previously saved but never restored).
applyPersistedPreferences();
initDb();
void SplashScreen.preventAutoHideAsync().catch(() => undefined);

export default function RootLayout() {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { staleTime: 5_000, retry: 1 },
          mutations: { retry: 0 },
        },
      }),
  );
  const { loaded: fontsLoaded, error: fontError } = useAppFonts();
  const session = useSession();
  const sessionUserId = session.data?.user?.id ?? null;
  const sessionPending = session.isPending;
  const adoptedFor = useRef<string | null>(null);

  // Account isolation: any session change (sign-in, sign-out, expiry,
  // account switch) wipes the previous owner's local data first.
  useEffect(() => {
    if (sessionPending) return; // never wipe on a transient loading null
    const next = sessionUserId ?? LOCAL_OWNER;
    if (adoptedFor.current === next) return;
    adoptedFor.current = next;
    if (adoptOwner(next, queryClient)) {
      void syncNow()
        .catch(() => undefined)
        .then(() => queryClient.invalidateQueries());
    }
  }, [sessionPending, sessionUserId, queryClient]);

  useEffect(() => {
    if (fontsLoaded || fontError) {
      // Font failure must never block the app: fall back to system font.
      void SplashScreen.hideAsync().catch(() => undefined);
    }
  }, [fontsLoaded, fontError]);

  useEffect(() => {
    const run = () => {
      void syncNow()
        .catch(() => undefined)
        .then(() => queryClient.invalidateQueries());
    };
    run();
    const appState = AppState.addEventListener("change", (state) => {
      if (state === "active") run();
    });
    // Sync the moment connectivity returns (outbox ops are due then;
    // retryOutbox is not needed — backoff caps at 5 minutes, and a
    // manual retry button exists for immediate forcing).
    let wasConnected = true;
    const network = Network.addNetworkStateListener((state) => {
      const connected =
        state.isConnected === true && state.isInternetReachable !== false;
      if (connected && !wasConnected) run();
      wasConnected = connected;
    });
    return () => {
      appState.remove();
      network.remove();
    };
  }, [queryClient]);

  if (!fontsLoaded && !fontError) {
    return <View style={{ flex: 1 }} />;
  }

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <QueryClientProvider client={queryClient}>
          <StatusBar style="auto" />
          <Stack screenOptions={{ headerShown: false, animation: "slide_from_right", animationDuration: 280, gestureEnabled: true }}>
            <Stack.Screen name="(tabs)" />
            <Stack.Screen name="reset-password" />
            <Stack.Screen
              name="notifications"
              options={{ headerShown: true, title: t("notificationsInbox") }}
            />
          </Stack>
        </QueryClientProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

/** Beautiful, detail-free crash screen with retry (expo-router convention). */
export function ErrorBoundary({ retry }: { error: Error; retry: () => Promise<void> }) {
  return (
    <ErrorView
      title={t("errorTitle")}
      body={t("errorBody")}
      onRetry={() => void retry()}
    />
  );
}

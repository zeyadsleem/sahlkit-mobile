import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";
import { api } from "./api";
import { env } from "./env";
import { settings } from "./storage";

/**
 * Push notifications — optional and never blocking.
 * Without an EAS project id (EXPO_PUBLIC_EAS_PROJECT_ID) or on a simulator,
 * setup returns a declared status instead of throwing. No Expo account is
 * required to run the template; a token is only requested on explicit opt-in.
 */
export type PushStatus =
  | "registered"
  | "permission-denied"
  | "not-a-device"
  | "no-project-id"
  | "error";

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: false,
    shouldSetBadge: false,
  }),
});

export async function registerForPush(): Promise<PushStatus> {
  try {
    if (!Device.isDevice) return "not-a-device";
    if (!env.easProjectId) return "no-project-id";

    if (Platform.OS === "android") {
      await Notifications.setNotificationChannelAsync("default", {
        name: "default",
        importance: Notifications.AndroidImportance.DEFAULT,
      });
    }

    const existing = await Notifications.getPermissionsAsync();
    const granted =
      existing.granted ||
      (await Notifications.requestPermissionsAsync()).granted;
    if (!granted) return "permission-denied";

    const { data: token } = await Notifications.getExpoPushTokenAsync({
      projectId: env.easProjectId,
    });
    await api.devices.registerPushToken({
      token,
      platform: Platform.OS === "ios" ? "ios" : "android",
    });
    // Remembered so sign-out can unregister exactly this device.
    settings.set("pushToken", token);
    return "registered";
  } catch {
    return "error";
  }
}

/**
 * Sign-out cleanup: unregister this device's token server-side (while the
 * session is still valid — call BEFORE signOut) so the next account on a
 * shared device never receives the previous account's notifications.
 * Best-effort: local state is cleared regardless.
 */
export async function unregisterPush(): Promise<void> {
  const token = settings.get("pushToken");
  settings.remove("pushToken");
  if (!token) return;
  try {
    await api.devices.unregisterPushToken({ token });
  } catch {
    // Offline at sign-out: server row is pruned later via
    // DeviceNotRegistered, and re-registering reassigns the token.
  }
}

/** Ask the server to send a real test push to this account's devices. */
export async function sendTestPush(): Promise<{ sent: number; pruned: number }> {
  const res = await api.devices.sendTestPush({});
  return { sent: res.sent, pruned: res.pruned };
}

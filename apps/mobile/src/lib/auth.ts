import { expoClient } from "@better-auth/expo/client";
import { createAuthClient } from "better-auth/react";
import * as SecureStore from "expo-secure-store";
import { env } from "./env";

/**
 * Better Auth via @better-auth/expo. Session cookies live in SecureStore
 * (never MMKV/localStorage). If the API has auth disabled (no secret),
 * sign-in returns an error and the app keeps working local-first.
 */
export const authClient = createAuthClient({
  baseURL: env.apiUrl,
  plugins: [
    expoClient({
      scheme: "sahlkit",
      storagePrefix: "sahlkit",
      storage: SecureStore,
    }),
  ],
});

export const {
  useSession,
  signIn,
  signUp,
  signOut,
  requestPasswordReset,
  resetPassword,
} = authClient;

/** Cookie header for the oRPC client, read from SecureStore. */
export async function getAuthCookie(): Promise<string | null> {
  try {
    const raw = await SecureStore.getItemAsync("sahlkit_cookie");
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<
      string,
      { value?: string } | string
    >;
    const parts = Object.entries(parsed)
      .map(([name, v]) =>
        typeof v === "string" ? `${name}=${v}` : v.value ? `${name}=${v.value}` : null,
      )
      .filter((p): p is string => p !== null);
    return parts.length > 0 ? parts.join("; ") : null;
  } catch {
    return null;
  }
}

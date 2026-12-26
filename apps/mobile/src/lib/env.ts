/**
 * Public env only. Everything is optional: with no API reachable the app
 * still runs fully local-first and syncs when the backend appears.
 * No secrets ever ship in the mobile bundle.
 */
export const env = {
  apiUrl: process.env.EXPO_PUBLIC_API_URL ?? "http://localhost:8787",
  easProjectId: process.env.EXPO_PUBLIC_EAS_PROJECT_ID ?? "",
  /**
   * Local-dev only: sync without a session cookie against an API running
   * with ENVIRONMENT=development + ALLOW_DEV_USER=true on localhost.
   * Default false — signed-out sync is skipped, never attempted blindly.
   */
  devUserSync: process.env.EXPO_PUBLIC_DEV_USER === "true",
};

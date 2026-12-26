import { useForm } from "@tanstack/react-form";
import { useQueryClient } from "@tanstack/react-query";
import { Eye, EyeOff } from "lucide-react-native";
import { useState } from "react";
import { identity } from "@/lib/identity";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  TextInput,
  View,
} from "react-native";
import { z } from "zod";
import { AppText, Button, Card } from "@/components/ui";
import { adoptOwner, signOutAndWipe } from "@/lib/account";
import { syncNow } from "@/lib/api";
import {
  requestPasswordReset,
  signIn,
  signUp,
  useSession,
} from "@/lib/auth";
import { cn } from "@/lib/cn";
import { FONT_FAMILY } from "@/lib/fonts";
import {
  getLocale,
  getTheme,
  setLocale,
  setTheme,
  t,
  type Locale,
  type ThemeMode,
} from "@/lib/i18n";
import {
  registerForPush,
  sendTestPush,
  type PushStatus,
} from "@/lib/notifications";
import { passwordStrength, validatePassword } from "@/lib/password-policy";
import { storageBackend } from "@/lib/storage";

type AuthMode = "signIn" | "signUp" | "forgot";

const inputClass =
  "min-h-[48px] flex-1 rounded-xl border border-neutral-300 bg-white px-3 py-3 text-base text-neutral-900 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-50";

function FieldError({ message }: { message: string | undefined }) {
  if (!message) return null;
  return <AppText className="mt-1 text-sm text-red-600 dark:text-red-400">{message}</AppText>;
}

export default function SettingsScreen() {
  const queryClient = useQueryClient();
  const [theme, setThemeState] = useState<ThemeMode>(getTheme());
  const [locale, setLocaleState] = useState<Locale>(getLocale());
  const [pushStatus, setPushStatus] = useState<PushStatus | null>(null);
  const [pushMessage, setPushMessage] = useState<string | null>(null);
  const [pushBusy, setPushBusy] = useState(false);
  const [mode, setMode] = useState<AuthMode>("signIn");
  const [authError, setAuthError] = useState<string | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const session = useSession();

  const schema = z
    .object({
      name: z.string().max(100),
      email: z.email(t("emailInvalid")),
      password: z.string(),
    })
    .superRefine((v, ctx) => {
      if (mode === "signUp") {
        if (v.name.trim().length < 2) {
          ctx.addIssue({ code: "custom", path: ["name"], message: t("nameRequired") });
        }
        if (validatePassword(v.password, { email: v.email, name: v.name }).length) {
          ctx.addIssue({ code: "custom", path: ["password"], message: t("passwordHint") });
        }
      }
      if (mode === "signIn" && v.password.length === 0) {
        ctx.addIssue({ code: "custom", path: ["password"], message: t("passwordHint") });
      }
    });

  const form = useForm({
    defaultValues: { name: "", email: "", password: "" },
    validators: { onChange: schema },
    onSubmit: async ({ value }) => {
      setAuthError(null);
      setAuthNotice(null);
      try {
        if (mode === "forgot") {
          // Generic response either way: never reveal whether the
          // email is registered.
          await requestPasswordReset({
            email: value.email,
            redirectTo: "sahlkit://reset-password",
          });
          setAuthNotice(t("resetSent"));
          return;
        }
        const result =
          mode === "signUp"
            ? await signUp.email(value)
            : await signIn.email({
                email: value.email,
                password: value.password,
              });
        if (result.error) {
          setAuthError(
            mode === "signIn" ? t("invalidCredentials") : t("authFailed"),
          );
          return;
        }
        const userId = result.data?.user?.id;
        if (userId) {
          // Wipe the previous owner's local data, then pull this
          // account's bookings.
          adoptOwner(userId, queryClient);
          await syncNow().catch(() => undefined);
          await queryClient.invalidateQueries();
        }
        form.reset();
      } catch {
        setAuthError(t("authFailed"));
      }
    },
  });

  const pushStatusText: Record<PushStatus, string> = {
    registered: t("pushRegistered"),
    "permission-denied": t("pushDenied"),
    "not-a-device": t("pushNotDevice"),
    "no-project-id": t("pushNoProject"),
    error: t("pushError"),
  };

  const switchMode = (next: AuthMode) => {
    setMode(next);
    setAuthError(null);
    setAuthNotice(null);
  };

  return (
    <ScrollView testID="screen-settings" className="flex-1 bg-neutral-50 px-4 pt-4 dark:bg-neutral-950">
      <View className="gap-4 pb-10">
        <Card>
          <AppText className="mb-3 text-base font-semibold text-neutral-900 dark:text-neutral-50">
            {t("theme")}
          </AppText>
          <View className="flex-row gap-2">
            {(["light", "dark", "system"] as const).map((m) => (
              <View key={m} className="flex-1">
                <Button
                  testID={`theme-${m}`}
                  label={t(m)}
                  variant={theme === m ? "primary" : "ghost"}
                  onPress={() => {
                    setTheme(m);
                    setThemeState(m);
                  }}
                />
              </View>
            ))}
          </View>
        </Card>

        <Card>
          <AppText className="mb-3 text-base font-semibold text-neutral-900 dark:text-neutral-50">
            {t("language")}
          </AppText>
          <View className="flex-row gap-2">
            {(["ar", "en"] as const).map((l) => (
              <View key={l} className="flex-1">
                <Button
                  testID={`locale-${l}`}
                  label={l === "ar" ? "العربية" : "English"}
                  variant={locale === l ? "primary" : "ghost"}
                  onPress={() => {
                    setLocale(l);
                    setLocaleState(l);
                  }}
                />
              </View>
            ))}
          </View>
          <AppText className="mt-2 text-sm text-neutral-500 dark:text-neutral-400">
            {t("restartNote")}
          </AppText>
        </Card>

        <Card>
          <AppText className="mb-3 text-base font-semibold text-neutral-900 dark:text-neutral-50">
            {t("notifications")}
          </AppText>
          <View className="gap-2">
            <Button
              testID="enable-notifications"
              label={t("enableNotifications")}
              variant="ghost"
              loading={pushBusy}
              onPress={() => {
                setPushBusy(true);
                setPushMessage(null);
                void registerForPush()
                  .then(setPushStatus)
                  .finally(() => setPushBusy(false));
              }}
            />
            {session.data?.user ? (
              <Button
                testID="send-test-push"
                label={t("sendTestPush")}
                variant="ghost"
                loading={pushBusy}
                onPress={() => {
                  setPushBusy(true);
                  void sendTestPush()
                    .then((r) =>
                      setPushMessage(r.sent > 0 ? t("pushSent") : t("pushNone")),
                    )
                    .catch(() => setPushMessage(t("pushError")))
                    .finally(() => setPushBusy(false));
                }}
              />
            ) : null}
          </View>
          {pushStatus ? (
            <AppText className="mt-2 text-sm text-neutral-500 dark:text-neutral-400">
              {pushStatusText[pushStatus]}
            </AppText>
          ) : null}
          {pushMessage ? (
            <AppText className="mt-2 text-sm text-neutral-500 dark:text-neutral-400">
              {pushMessage}
            </AppText>
          ) : null}
        </Card>

        <Card>
          {session.isPending ? (
            <View className="items-center gap-2 py-4">
              <ActivityIndicator size="large" color={identity.primary} />
              <AppText className="text-base text-neutral-500 dark:text-neutral-400">
                {t("loading")}
              </AppText>
            </View>
          ) : session.data?.user ? (
            <View className="gap-3">
              <AppText className="text-sm text-neutral-500 dark:text-neutral-400">
                {t("signedInAs")}
              </AppText>
              <AppText testID="signed-in-as" className="text-base font-medium text-neutral-900 dark:text-neutral-50">
                {session.data.user.name} · {session.data.user.email}
              </AppText>
              <Button
                testID="sign-out"
                label={t("signOut")}
                variant="ghost"
                loading={signingOut}
                onPress={() => {
                  setSigningOut(true);
                  void signOutAndWipe(queryClient).finally(() =>
                    setSigningOut(false),
                  );
                }}
              />
            </View>
          ) : (
            <View className="gap-3">
              {/* Sign-in and sign-up are separate, explicit modes — the
                  old single button guessed from whether name was filled. */}
              <View className="flex-row gap-2">
                <View className="flex-1">
                  <Button
                    testID="auth-mode-sign-in"
                    label={t("signIn")}
                    variant={mode === "signIn" ? "primary" : "ghost"}
                    onPress={() => switchMode("signIn")}
                  />
                </View>
                <View className="flex-1">
                  <Button
                    testID="auth-mode-sign-up"
                    label={t("createAccount")}
                    variant={mode === "signUp" ? "primary" : "ghost"}
                    onPress={() => switchMode("signUp")}
                  />
                </View>
              </View>
              <AppText className="text-sm leading-5 text-neutral-500 dark:text-neutral-400">
                {t("signInToSync")}
              </AppText>

              {mode === "signUp" ? (
                <form.Field name="name">
                  {(field) => (
                    <View>
                      <TextInput
                        testID="auth-name"
                        accessibilityLabel={t("name")}
                        placeholder={t("name")}
                        autoCapitalize="words"
                        autoComplete="name"
                        value={field.state.value}
                        onChangeText={field.handleChange}
                        onBlur={field.handleBlur}
                        style={{ fontFamily: FONT_FAMILY.regular }}
                        className={inputClass}
                      />
                      <FieldError
                        message={
                          field.state.meta.isTouched
                            ? field.state.meta.errors[0]?.message
                            : undefined
                        }
                      />
                    </View>
                  )}
                </form.Field>
              ) : null}

              <form.Field name="email">
                {(field) => (
                  <View>
                    <TextInput
                      testID="auth-email"
                      accessibilityLabel={t("email")}
                      placeholder={t("email")}
                      autoCapitalize="none"
                      autoComplete="email"
                      keyboardType="email-address"
                      value={field.state.value}
                      onChangeText={field.handleChange}
                      onBlur={field.handleBlur}
                      style={{ fontFamily: FONT_FAMILY.regular }}
                      className={inputClass}
                    />
                    <FieldError
                      message={
                        field.state.meta.isTouched
                          ? field.state.meta.errors[0]?.message
                          : undefined
                      }
                    />
                  </View>
                )}
              </form.Field>

              {mode !== "forgot" ? (
                <form.Field name="password">
                  {(field) => (
                    <View>
                      <View className="flex-row items-center gap-2">
                        <TextInput
                          testID="auth-password"
                          accessibilityLabel={t("password")}
                          placeholder={t("password")}
                          secureTextEntry={!showPassword}
                          autoCapitalize="none"
                          autoComplete={
                            mode === "signUp" ? "new-password" : "current-password"
                          }
                          value={field.state.value}
                          onChangeText={field.handleChange}
                          onBlur={field.handleBlur}
                          style={{ fontFamily: FONT_FAMILY.regular }}
                          className={inputClass}
                        />
                        <Pressable
                          testID="auth-toggle-password"
                          accessibilityRole="button"
                          accessibilityLabel={
                            showPassword ? t("hidePassword") : t("showPassword")
                          }
                          onPress={() => setShowPassword((v) => !v)}
                          className="h-11 w-11 items-center justify-center rounded-full border border-neutral-300 dark:border-neutral-700"
                        >
                          {showPassword ? (
                            <EyeOff size={20} color={identity.primary} />
                          ) : (
                            <Eye size={20} color={identity.primary} />
                          )}
                        </Pressable>
                      </View>
                      <FieldError
                        message={
                          field.state.meta.isTouched
                            ? field.state.meta.errors[0]?.message
                            : undefined
                        }
                      />
                    </View>
                  )}
                </form.Field>
              ) : null}

              {mode === "signUp" ? (
                <form.Subscribe selector={(st) => st.values.password}>
                  {(pw) =>
                    pw ? (
                      <View className="gap-1">
                        <View className="flex-row gap-1">
                          {[1, 2, 3, 4].map((i) => (
                            <View
                              key={i}
                              className={cn(
                                "h-1.5 flex-1 rounded-full",
                                i <= passwordStrength(pw)
                                  ? passwordStrength(pw) <= 1
                                    ? "bg-red-500"
                                    : passwordStrength(pw) === 2
                                      ? "bg-amber-500"
                                      : "bg-emerald-500"
                                  : "bg-neutral-300 dark:bg-neutral-700",
                              )}
                            />
                          ))}
                        </View>
                        <AppText className="text-[13px] text-neutral-500 dark:text-neutral-400">
                          {passwordStrength(pw) <= 1
                            ? t("passwordWeak")
                            : passwordStrength(pw) === 2
                              ? t("passwordFair")
                              : passwordStrength(pw) === 3
                                ? t("passwordGood")
                                : t("passwordStrong")}{" "}
                          · {t("passwordHint")}
                        </AppText>
                      </View>
                    ) : null
                  }
                </form.Subscribe>
              ) : null}

              {authError ? (
                <AppText className="text-sm text-red-600 dark:text-red-400">{authError}</AppText>
              ) : null}
              {authNotice ? (
                <AppText className="text-sm leading-5 text-emerald-700 dark:text-emerald-300">
                  {authNotice}
                </AppText>
              ) : null}

              <form.Subscribe
                selector={(s) => [s.canSubmit, s.isSubmitting] as const}
              >
                {([canSubmit, isSubmitting]) => (
                  <Button
                    testID="auth-submit"
                    label={
                      mode === "forgot"
                        ? t("sendResetLink")
                        : mode === "signUp"
                          ? t("createAccount")
                          : t("signIn")
                    }
                    disabled={!canSubmit}
                    loading={isSubmitting}
                    onPress={() => void form.handleSubmit()}
                  />
                )}
              </form.Subscribe>

              {mode === "signIn" ? (
                <Pressable
                  testID="auth-forgot"
                  accessibilityRole="button"
                  onPress={() => switchMode("forgot")}
                  className="min-h-[44px] items-center justify-center"
                >
                  <AppText className="text-base font-medium text-brand dark:text-brand-dark">
                    {t("forgotPassword")}
                  </AppText>
                </Pressable>
              ) : (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => switchMode("signIn")}
                  className="min-h-[44px] items-center justify-center"
                >
                  <AppText className="text-base font-medium text-brand dark:text-brand-dark">
                    {t("haveAccount")}
                  </AppText>
                </Pressable>
              )}
            </View>
          )}
        </Card>

        <AppText className="text-center text-[13px] text-neutral-500 dark:text-neutral-400">
          storage: {storageBackend}
        </AppText>
      </View>
    </ScrollView>
  );
}

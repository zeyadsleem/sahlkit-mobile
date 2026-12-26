import { useForm } from "@tanstack/react-form";
import { router, useLocalSearchParams } from "expo-router";
import { Eye, EyeOff, KeyRound } from "lucide-react-native";
import { useState } from "react";
import { Pressable, TextInput, View } from "react-native";
import { z } from "zod";
import { AppText, Button, Card } from "@/components/ui";
import { resetPassword } from "@/lib/auth";
import { FONT_FAMILY } from "@/lib/fonts";
import { t } from "@/lib/i18n";
import { validatePassword } from "@/lib/password-policy";
import { identity } from "@/lib/identity";

/**
 * Deep-link target for password-reset emails:
 * sahlkit://reset-password?token=...
 * The token comes from the email link, never from the requesting device.
 */
export default function ResetPasswordScreen() {
  const { token } = useLocalSearchParams<{ token?: string }>();
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  const form = useForm({
    defaultValues: { password: "" },
    validators: {
      onChange: z.object({
        password: z
          .string()
          .refine((pw) => validatePassword(pw).length === 0, t("passwordHint")),
      }),
    },
    onSubmit: async ({ value }) => {
      setError(null);
      if (!token) {
        setError(t("authFailed"));
        return;
      }
      try {
        const result = await resetPassword({
          newPassword: value.password,
          token,
        });
        if (result.error) {
          setError(t("authFailed"));
          return;
        }
        setDone(true);
      } catch {
        setError(t("authFailed"));
      }
    },
  });

  return (
    <View className="flex-1 justify-center bg-neutral-50 px-4 dark:bg-neutral-950">
      <Card>
        <View className="mb-4 items-center gap-2">
          <KeyRound size={36} color={identity.primary} />
          <AppText className="text-xl font-bold text-neutral-900 dark:text-neutral-50">
            {t("resetPassword")}
          </AppText>
        </View>
        {done ? (
          <View className="gap-3">
            <AppText className="text-center text-base leading-6 text-emerald-700 dark:text-emerald-300">
              {t("passwordUpdated")}
            </AppText>
            <Button
              label={t("signIn")}
              onPress={() => router.navigate("/settings")}
            />
          </View>
        ) : (
          <View className="gap-3">
            <form.Field name="password">
              {(field) => (
                <View>
                  <View className="flex-row items-center gap-2">
                    <TextInput
                      placeholder={t("newPassword")}
                      secureTextEntry={!showPassword}
                      autoCapitalize="none"
                      autoComplete="new-password"
                      value={field.state.value}
                      onChangeText={field.handleChange}
                      onBlur={field.handleBlur}
                      style={{ fontFamily: FONT_FAMILY.regular }}
                      className="min-h-[48px] flex-1 rounded-xl border border-neutral-300 bg-white px-3 py-3 text-base text-neutral-900 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-50"
                    />
                    <Pressable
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
                  {field.state.meta.isTouched &&
                  field.state.meta.errors.length > 0 ? (
                    <AppText className="mt-1 text-sm text-red-600 dark:text-red-400">
                      {String(field.state.meta.errors[0]?.message ?? "")}
                    </AppText>
                  ) : null}
                </View>
              )}
            </form.Field>
            {error ? (
              <AppText className="text-sm text-red-600 dark:text-red-400">{error}</AppText>
            ) : null}
            <form.Subscribe
              selector={(s) => [s.canSubmit, s.isSubmitting] as const}
            >
              {([canSubmit, isSubmitting]) => (
                <Button
                  label={t("resetPassword")}
                  disabled={!canSubmit || !token}
                  loading={isSubmitting}
                  onPress={() => void form.handleSubmit()}
                />
              )}
            </form.Subscribe>
            <Button
              label={t("backHome")}
              variant="ghost"
              onPress={() => router.navigate("/")}
            />
          </View>
        )}
      </Card>
    </View>
  );
}

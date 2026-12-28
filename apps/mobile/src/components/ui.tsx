import type { ReactNode } from "react";
import { identity } from "@/lib/identity";
import {
  ActivityIndicator,
  Pressable,
  Text,
  View,
  type TextProps,
} from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { cn } from "@/lib/cn";
import { fontFamilyForClass } from "@/lib/fonts";

/**
 * Shared primitives only — the template is an engine, not a look
 * (docs/identity.md). Project components come from the project's Stitch
 * design; a component joins this file only after succeeding in a real
 * project and Zeyad approving it on his phone (promotion rule).
 *
 * App text: bundled Arabic font (neutral default; a project's DESIGN.md
 * may name another family — see docs/stitch-workflow.md) on every
 * string, family chosen by the font-weight utility in className. Use
 * this instead of RN Text everywhere so Arabic never falls back to a
 * mismatched system font.
 */
export function AppText({ className, style, ...props }: TextProps) {
  return (
    <Text
      {...(className ? { className } : {})}
      style={[{ fontFamily: fontFamilyForClass(className) }, style]}
      {...props}
    />
  );
}

export function Card({
  children,
  className,
  testID,
}: {
  children: ReactNode;
  className?: string;
  testID?: string;
}) {
  return (
    <View
      {...(testID ? { testID } : {})}
      // Corner radius is a design token (identity.json from the
      // project's DESIGN.md), never a hardcoded template look.
      style={{ borderRadius: identity.radiusCard }}
      className={cn(
        "border border-neutral-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900",
        className,
      )}
    >
      {children}
    </View>
  );
}

export function Button({
  label,
  onPress,
  variant = "primary",
  disabled = false,
  loading = false,
  testID,
}: {
  label: string;
  onPress: () => void;
  variant?: "primary" | "ghost" | "danger";
  disabled?: boolean;
  loading?: boolean;
  /** Stable Maestro/E2E selector (see .maestro/ + docs/testing.md). */
  testID?: string;
}) {
  const scale = useSharedValue(1);
  const animated = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));
  const inactive = disabled || loading;
  return (
    <Animated.View style={animated}>
      <Pressable
        {...(testID ? { testID } : {})}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ disabled: inactive, busy: loading }}
        disabled={inactive}
        onPress={onPress}
        onPressIn={() => {
          scale.value = withSpring(0.97);
        }}
        onPressOut={() => {
          scale.value = withSpring(1);
        }}
        style={{ borderRadius: identity.radiusControl }}
        className={cn(
          // min-h 44px: minimum comfortable touch target (WCAG / HIG).
          "min-h-[44px] flex-row items-center justify-center gap-2 px-4 py-3",
          variant === "primary" && "bg-brand dark:bg-brand-dark",
          variant === "ghost" &&
            "border border-neutral-300 dark:border-neutral-700",
          variant === "danger" && "bg-red-600",
          inactive && "opacity-50",
        )}
      >
        {loading ? (
          <ActivityIndicator
            size="small"
            color={variant === "ghost" ? identity.primary : "#ffffff"}
          />
        ) : null}
        <AppText
          className={cn(
            "text-base font-semibold",
            variant === "ghost"
              ? "text-neutral-900 dark:text-neutral-100"
              : variant === "primary"
                ? "text-white dark:text-neutral-950"
                : "text-white",
          )}
        >
          {label}
        </AppText>
      </Pressable>
    </Animated.View>
  );
}

export function Badge({
  label,
  tone,
}: {
  label: string;
  tone: "amber" | "green" | "red" | "neutral";
}) {
  return (
    <View
      className={cn(
        "self-start rounded-full px-2.5 py-1",
        tone === "amber" && "bg-amber-100 dark:bg-amber-900",
        tone === "green" && "bg-emerald-100 dark:bg-emerald-900",
        tone === "red" && "bg-red-100 dark:bg-red-900",
        tone === "neutral" && "bg-neutral-200 dark:bg-neutral-800",
      )}
    >
      <AppText className="text-[13px] font-semibold text-neutral-800 dark:text-neutral-100">
        {label}
      </AppText>
    </View>
  );
}

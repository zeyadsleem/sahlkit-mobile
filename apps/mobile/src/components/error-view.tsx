import { Link } from "expo-router";
import { Compass } from "lucide-react-native";
import { View } from "react-native";
import Animated, { FadeInDown, ZoomIn } from "react-native-reanimated";
import { AppText, Button } from "@/components/ui";
import { t } from "@/lib/i18n";
import { identity } from "@/lib/identity";

/** Animation-first error screen: gentle staggered entrance, no details leaked. */
export function ErrorView({
  title,
  body,
  onRetry,
}: {
  title: string;
  body: string;
  onRetry?: () => void;
}) {
  return (
    <View className="flex-1 items-center justify-center gap-3 bg-neutral-50 px-6 dark:bg-neutral-950">
      <Animated.View
        entering={ZoomIn.duration(450)}
        className="mb-2 h-20 w-20 items-center justify-center rounded-3xl bg-teal-100 dark:bg-teal-900"
      >
        <Compass size={40} color={identity.primary} />
      </Animated.View>
      <Animated.View entering={FadeInDown.delay(80).duration(450)}>
        <AppText className="text-center text-2xl font-bold text-neutral-900 dark:text-neutral-50">
          {title}
        </AppText>
      </Animated.View>
      <Animated.View entering={FadeInDown.delay(160).duration(450)}>
        <AppText className="text-center text-base leading-6 text-neutral-500 dark:text-neutral-400">
          {body}
        </AppText>
      </Animated.View>
      <Animated.View entering={FadeInDown.delay(240).duration(450)} className="mt-4 w-full gap-2">
        {onRetry ? <Button label={t("retry")} onPress={onRetry} /> : null}
        <Link href="/" asChild>
          <Button label={t("backHome")} variant={onRetry ? "ghost" : "primary"} onPress={() => undefined} />
        </Link>
      </Animated.View>
    </View>
  );
}

import {
  Image,
  type ImageContentFit,
  type ImageProps,
  type ImageSource,
} from "expo-image";
import type { DimensionValue, ImageStyle, StyleProp } from "react-native";

/**
 * The one way to render images in this template (docs/assets.md).
 * Wraps expo-image (memory+disk cache, downscaling, transitions) and
 * forces the layout contract that prevents scroll jank and layout jump:
 * every image declares its aspect ratio (or exact width+height) up front.
 *
 * Bundled image (optimized variant from assets/images/, see
 * scripts/optimize-assets.mjs):
 *   <AppImage source={require("../../assets/images/hero-800.webp")}
 *     aspectRatio={4 / 3} accessibilityLabel="…" />
 *
 * Remote image with size variants (the React Native equivalent of srcset —
 * expo-image picks the source that best fits the container and screen
 * scale, so always give width/height per variant):
 *   <AppImage variants={[
 *       { uri: `${url}?w=400`, width: 400, height: 300 },
 *       { uri: `${url}?w=800`, width: 800, height: 600 },
 *       { uri: `${url}?w=1200`, width: 1200, height: 900 },
 *     ]} aspectRatio={4 / 3} recyclingKey={item.id} />
 *
 * In FlashList rows pass recyclingKey={item.id} so a recycled cell never
 * flashes the previous row's image.
 */
export interface AppImageVariant {
  uri: string;
  width: number;
  height: number;
  /** Stable cache key when the URI contains expiring signatures. */
  cacheKey?: string;
  headers?: Record<string, string>;
}

type AppImageSize =
  | {
      /** width / height, e.g. 16 / 9. Reserves space before load: no jump. */
      aspectRatio: number;
      width?: DimensionValue;
      height?: DimensionValue;
    }
  | { aspectRatio?: never; width: number; height: number };

export type AppImageProps = AppImageSize & {
  /** Single source: remote URL, { uri }, or require() of a bundled .webp. */
  source?: ImageProps["source"];
  /** Multiple sizes of the same image; expo-image selects the best fit. */
  variants?: readonly AppImageVariant[];
  contentFit?: ImageContentFit;
  /** Blurhash/thumbhash string or small placeholder source from the API. */
  placeholder?: ImageProps["placeholder"];
  /** Cross-fade duration in ms when the image (or row) changes. */
  transition?: number;
  /** FlashList recycling identity; use the row id. */
  recyclingKey?: string;
  priority?: ImageProps["priority"];
  accessibilityLabel?: string;
  /** Radius/margins/background. Size props above win over style size. */
  style?: StyleProp<ImageStyle>;
};

export function AppImage({
  source,
  variants,
  aspectRatio,
  width,
  height,
  contentFit = "cover",
  placeholder,
  transition = 200,
  recyclingKey,
  priority,
  accessibilityLabel,
  style,
}: AppImageProps) {
  const resolvedSource: ImageProps["source"] =
    variants && variants.length > 0
      ? variants.map(
          (variant): ImageSource => ({
            uri: variant.uri,
            width: variant.width,
            height: variant.height,
            ...(variant.cacheKey ? { cacheKey: variant.cacheKey } : {}),
            ...(variant.headers ? { headers: variant.headers } : {}),
          }),
        )
      : source;
  return (
    <Image
      source={resolvedSource ?? null}
      contentFit={contentFit}
      placeholderContentFit={contentFit}
      cachePolicy="memory-disk"
      transition={transition}
      allowDownscaling
      {...(placeholder !== undefined ? { placeholder } : {})}
      {...(recyclingKey !== undefined ? { recyclingKey } : {})}
      {...(priority !== undefined ? { priority } : {})}
      {...(accessibilityLabel !== undefined
        ? { accessibilityLabel, accessible: true }
        : { accessible: false })}
      style={[
        style,
        {
          ...(aspectRatio !== undefined ? { aspectRatio } : {}),
          ...(width !== undefined ? { width } : {}),
          ...(height !== undefined ? { height } : {}),
        },
      ]}
    />
  );
}

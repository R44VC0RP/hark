import { useMemo, useState } from "react";
import { Image, StyleSheet, View } from "react-native";
import { initialOf } from "../lib/teams";
import { Text } from "./text";
import { colors, radius } from "./tokens";

/**
 * Avatars and thumbnails (DESIGN.md 3.4, 3.6). A remote image when there is
 * one, otherwise a crafted monogram tile: a deep editorial colour picked from
 * the name, a diagonal sheen and shade, an ordered-dither texture on larger
 * tiles, and the white initial. Never a remote placeholder image. Every image
 * has an explicit size. Pure `View`s: no gradient or SVG packages.
 */

/** A monogram tile's colours: the base, and the lighter hue its sheen glows with. */
export interface TilePalette {
  base: string;
  glow: string;
}

/** Ten muted-rich editorial palettes; every one holds white text at 20 pt. */
const PALETTES: readonly TilePalette[] = [
  { base: "#0B4F41", glow: "#3C8F74" }, // deep pine
  { base: "#2B4C6F", glow: "#5D86AE" }, // slate blue
  { base: "#3E3F7A", glow: "#7173B8" }, // warm indigo
  { base: "#63395B", glow: "#A06A93" }, // muted plum
  { base: "#8B4232", glow: "#C67A5E" }, // terracotta
  { base: "#7A5A1E", glow: "#BE9548" }, // deep ochre
  { base: "#1A5E63", glow: "#4D9A9C" }, // ocean teal
  { base: "#2C2D2B", glow: "#6A6C66" }, // charcoal
  { base: "#3B5934", glow: "#72955F" }, // moss
  { base: "#6E2B3A", glow: "#AD5D6C" }, // burgundy
];

/**
 * The same name always gets the same palette, on every device: FNV-1a over
 * the trimmed, lower-cased name, folded so short names spread across all ten.
 */
export function tilePalette(name: string): TilePalette {
  let hash = 0x811c9dc5;
  for (const char of name.trim().toLowerCase()) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  hash = (hash ^ (hash >>> 16)) >>> 0;
  return PALETTES[hash % PALETTES.length] as TilePalette;
}

/** 4×4 Bayer thresholds (0–15) for the ordered dither. */
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5] as const;
/** Tiles this size and up get the dot-dither texture; smaller ones stay clean. */
const DITHER_MIN_SIZE = 28;

interface Dot {
  key: string;
  left: number;
  top: number;
}

/**
 * The dither's dots: none in the lit top-left half, growing denser toward
 * the shaded bottom-right corner, so the texture reads as a printed gradient
 * and never crosses the initial's centre.
 */
function ditherDots(size: number): { dots: Dot[]; dot: number } {
  const step = size >= 56 ? 4.5 : size >= 40 ? 4 : 3.5;
  const dot = size >= 40 ? 1.5 : 1.25;
  const cells = Math.floor(size / step);
  const offset = (size - cells * step) / 2 + (step - dot) / 2;
  const dots: Dot[] = [];
  for (let row = 0; row < cells; row += 1) {
    for (let col = 0; col < cells; col += 1) {
      // 0 at the top-left corner, 2 at the bottom-right.
      const along = ((row + col + 1) * step) / size;
      const density = Math.min(0.7, Math.max(0, (along - 1.05) / 0.95) * 0.7);
      if ((BAYER[(row % 4) * 4 + (col % 4)] ?? 15) / 16 < density) {
        dots.push({ key: `${row}-${col}`, left: offset + col * step, top: offset + row * step });
      }
    }
  }
  return { dots, dot };
}

/** A diamond centred on a corner: it fills the triangle within `reach` (in pt, along both edges) of that corner. */
function cornerDiamond(reach: number, corner: "start" | "end", size: number) {
  const side = reach * Math.SQRT2;
  const centre = corner === "start" ? 0 : size;
  return {
    position: "absolute" as const,
    width: side,
    height: side,
    left: centre - side / 2,
    top: centre - side / 2,
    transform: [{ rotate: "45deg" }],
  };
}

function MonogramTile({
  name,
  size,
  borderRadius,
}: {
  name: string;
  size: number;
  borderRadius: number;
}) {
  const palette = tilePalette(name);
  const dither = useMemo(() => (size >= DITHER_MIN_SIZE ? ditherDots(size) : null), [size]);
  const frame = { width: size, height: size, borderRadius };
  const fontSize = Math.round(size * 0.46);
  return (
    <View style={[styles.letterTile, frame, { backgroundColor: palette.base }]}>
      {/* Stepped diagonal sheen from the top-left, in the palette's own glow. */}
      <View
        pointerEvents="none"
        style={[
          cornerDiamond(size * 1.05, "start", size),
          styles.sheenWide,
          { backgroundColor: palette.glow },
        ]}
      />
      <View
        pointerEvents="none"
        style={[
          cornerDiamond(size * 0.55, "start", size),
          styles.sheenNear,
          { backgroundColor: palette.glow },
        ]}
      />
      {/* A soft darker edge toward the bottom-right. */}
      <View pointerEvents="none" style={[cornerDiamond(size * 0.6, "end", size), styles.shade]} />
      {dither
        ? dither.dots.map((dot) => (
            <View
              key={dot.key}
              pointerEvents="none"
              style={[
                styles.dot,
                {
                  left: dot.left,
                  top: dot.top,
                  width: dither.dot,
                  height: dither.dot,
                  borderRadius: dither.dot / 2,
                },
              ]}
            />
          ))
        : null}
      <Text
        allowFontScaling={false}
        style={[styles.initial, { fontSize, lineHeight: Math.round(size * 0.56) }]}
        weight="700"
      >
        {initialOf(name)}
      </Text>
      <View pointerEvents="none" style={[styles.ring, { borderRadius }]} />
    </View>
  );
}

interface ImageTileProps {
  name: string;
  url?: string | null;
  size: number;
  borderRadius: number;
}

function ImageTile({ name, url, size, borderRadius }: ImageTileProps) {
  // M-25: a failed image only falls back for that URL; a new URL tries again.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const frame = { width: size, height: size, borderRadius };
  if (url && failedUrl !== url) {
    return (
      <Image
        accessibilityIgnoresInvertColors
        onError={() => setFailedUrl(url)}
        source={{ uri: url }}
        style={[styles.image, frame]}
      />
    );
  }
  return <MonogramTile borderRadius={borderRadius} name={name} size={size} />;
}

/** A person or team: photo or initial, in a circle. */
export function Avatar({
  name,
  image,
  size = 36,
}: {
  name: string;
  image?: string | null;
  size?: number;
}) {
  return <ImageTile borderRadius={size / 2} name={name} size={size} url={image} />;
}

/** The service that sent something (24, 30 or 32 pt): its image or its initial. */
export function SourceAvatar({
  name,
  url,
  size = 32,
}: {
  name: string;
  url?: string | null;
  size?: number;
}) {
  return <ImageTile borderRadius={size / 2} name={name} size={size} url={url} />;
}

/** A project's 40-pt rounded thumbnail: its latest image or a letter tile. */
export function Thumbnail({
  name,
  url,
  size = 40,
}: {
  name: string;
  url?: string | null;
  size?: number;
}) {
  return <ImageTile borderRadius={radius.thumb} name={name} size={size} url={url} />;
}

const styles = StyleSheet.create({
  image: {
    flexShrink: 0,
    borderCurve: "continuous",
    backgroundColor: colors.fill,
  },
  letterTile: {
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
    borderCurve: "continuous",
  },
  sheenWide: {
    opacity: 0.32,
  },
  sheenNear: {
    opacity: 0.3,
  },
  shade: {
    backgroundColor: "rgba(0,0,0,0.2)",
  },
  dot: {
    position: "absolute",
    backgroundColor: "rgba(255,255,255,0.2)",
  },
  initial: {
    color: "#FFFFFF",
    letterSpacing: 0,
    textAlign: "center",
    includeFontPadding: false,
    textShadowColor: "rgba(0,0,0,0.25)",
    textShadowOffset: { width: 0, height: 0.5 },
    textShadowRadius: 1,
  },
  ring: {
    ...StyleSheet.absoluteFill,
    borderCurve: "continuous",
    borderWidth: 1,
    borderColor: "rgba(0,0,0,0.08)",
  },
});

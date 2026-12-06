import { HARK_PAGE_SOUND_CATALOG, type HarkPageSound, harkPageSoundSchema } from "@hark/contracts";
import * as Device from "expo-device";
import { Stack, useLocalSearchParams } from "expo-router";
import { SymbolView } from "expo-symbols";
import { createVideoPlayer, type VideoPlayer, type VideoSource } from "expo-video";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../../src/lib/api";
import { alertFailure } from "../../../src/lib/haptics";
import { isPad } from "../../../src/lib/layout";
import { ErrorState, isNetworkError, LoadingState } from "../../../src/ui/empty-state";
import { List, Row, Section } from "../../../src/ui/list";
import { colors } from "../../../src/ui/tokens";

const simulatorPreview = __DEV__ && !Device.isDevice;
/** Preview snippets stop automatically so a 28 s alarm does not keep ringing. */
const PREVIEW_DURATION_MS = 4_500;

const SOUND_ASSETS: Record<HarkPageSound, VideoSource> = {
  classic: require("../../../assets/sounds/hark-page.caf") as number,
  beacon: require("../../../assets/sounds/hark-beacon.caf") as number,
  pager: require("../../../assets/sounds/hark-pager.caf") as number,
  sonar: require("../../../assets/sounds/hark-sonar.caf") as number,
  radar: require("../../../assets/sounds/hark-radar.caf") as number,
  klaxon: require("../../../assets/sounds/hark-klaxon.caf") as number,
  chime_rise: require("../../../assets/sounds/hark-chime-rise.caf") as number,
  wind_chimes: require("../../../assets/sounds/hark-wind-chimes.caf") as number,
};

const CRITICAL_VOLUMES: ReadonlyArray<{ value: number; label: string }> = [
  { value: 0.5, label: "50%" },
  { value: 0.75, label: "75%" },
  { value: 1, label: "100% (Full)" },
];

function parseInitialSound(raw: string | undefined): HarkPageSound | null {
  const parsed = harkPageSoundSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

function parseInitialVolume(raw: string | undefined): number | null {
  if (!raw) return null;
  const num = Number(raw);
  return Number.isFinite(num) && num >= 0.2 && num <= 1 ? num : null;
}

function volumeMatches(current: number, target: number): boolean {
  return Math.abs(current - target) < 0.01;
}

/**
 * Page Sound picker, pushed from On Call › Paging: tap a tone to select it and
 * hear a short preview, and set the Critical Alert volume for silent/muted mode.
 */
export default function PageSoundScreen() {
  const params = useLocalSearchParams<{ sound?: string; volume?: string }>();
  const initialSound = parseInitialSound(
    typeof params.sound === "string" ? params.sound : undefined,
  );
  const initialVolume = parseInitialVolume(
    typeof params.volume === "string" ? params.volume : undefined,
  );

  const [sound, setSound] = useState<HarkPageSound>(initialSound ?? "classic");
  const [volume, setVolume] = useState<number>(initialVolume ?? 1);
  const [loaded, setLoaded] = useState<boolean>(
    simulatorPreview || (initialSound !== null && initialVolume !== null),
  );
  const [failure, setFailure] = useState<"network" | "other" | null>(null);
  const [playing, setPlaying] = useState<HarkPageSound | null>(null);

  const playerRef = useRef<VideoPlayer | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadedRef = useRef(loaded);
  const dirtySoundRef = useRef(false);
  const dirtyVolumeRef = useRef(false);

  const stopPreview = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const active = playerRef.current;
    playerRef.current = null;
    if (active) {
      try {
        active.pause();
      } catch {
        // Ignore audio teardown failures in headless/simulator environments.
      }
      try {
        active.release();
      } catch {
        // Ignore release errors if native object is already disposed.
      }
    }
    setPlaying(null);
  }, []);

  const playPreview = useCallback(
    (id: HarkPageSound, previewVolume: number) => {
      stopPreview();
      try {
        const player = createVideoPlayer(SOUND_ASSETS[id]);
        player.loop = false;
        player.volume = Math.min(1, Math.max(0.2, previewVolume));
        player.audioMixingMode = "duckOthers";
        player.play();
        playerRef.current = player;
        setPlaying(id);
        timerRef.current = setTimeout(() => {
          stopPreview();
        }, PREVIEW_DURATION_MS);
      } catch {
        stopPreview();
      }
    },
    [stopPreview],
  );

  useEffect(() => stopPreview, [stopPreview]);

  const load = useCallback(async () => {
    if (simulatorPreview) {
      loadedRef.current = true;
      setLoaded(true);
      return;
    }
    try {
      const response = await api.getOncallSettings();
      if (!dirtySoundRef.current) setSound(response.settings.pageSound ?? "classic");
      if (!dirtyVolumeRef.current) setVolume(response.settings.criticalVolume ?? 1);
      loadedRef.current = true;
      setLoaded(true);
      setFailure(null);
    } catch (cause) {
      if (!loadedRef.current) {
        setFailure(isNetworkError(cause) ? "network" : "other");
      }
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const chooseSound = async (next: HarkPageSound) => {
    if (playing === next) {
      stopPreview();
      return;
    }
    playPreview(next, volume);
    if (next === sound) return;

    dirtySoundRef.current = true;
    const previous = sound;
    setSound(next);
    if (simulatorPreview) return;
    try {
      const result = await api.updateOncallSettings({ pageSound: next });
      setSound(result.settings.pageSound ?? next);
    } catch (cause) {
      setSound(previous);
      alertFailure("Couldn’t Save", cause);
    }
  };

  const chooseVolume = async (next: number) => {
    if (playerRef.current) {
      try {
        playerRef.current.volume = next;
      } catch {
        // Ignore volume update errors if preview ended.
      }
    }
    if (volumeMatches(volume, next)) return;

    dirtyVolumeRef.current = true;
    const previous = volume;
    setVolume(next);
    if (simulatorPreview) return;
    try {
      const result = await api.updateOncallSettings({ criticalVolume: next });
      setVolume(result.settings.criticalVolume ?? next);
    } catch (cause) {
      setVolume(previous);
      alertFailure("Couldn’t Save", cause);
    }
  };

  const volumeOptions = CRITICAL_VOLUMES.some((option) => volumeMatches(volume, option.value))
    ? CRITICAL_VOLUMES
    : [...CRITICAL_VOLUMES, { value: volume, label: `${Math.round(volume * 100)}%` }].sort(
        (a, b) => a.value - b.value,
      );

  return (
    <>
      <Stack.Screen options={{ title: "Alert Sound" }} />
      <List>
        {!loaded ? (
          failure ? (
            <ErrorState
              network={failure === "network"}
              onRetry={() => {
                setFailure(null);
                void load();
              }}
              title="Couldn’t Load Alert Sound"
            />
          ) : (
            <LoadingState />
          )
        ) : (
          <>
            <Section footer="Tap a sound to select it and hear a short preview." title="Sound">
              {HARK_PAGE_SOUND_CATALOG.map((item) => {
                const selected = item.id === sound;
                const isPlaying = playing === item.id;
                return (
                  <Row
                    accessibilityHint={
                      isPlaying
                        ? "Stops the sound preview"
                        : "Selects this tone and plays a short preview"
                    }
                    accessibilityState={{ selected }}
                    key={item.id}
                    onPress={() => void chooseSound(item.id)}
                    subtitle={item.description}
                    symbol={isPlaying ? "stop.circle.fill" : "speaker.wave.2"}
                    symbolColor={isPlaying ? "accent" : "secondaryLabel"}
                    title={item.label}
                    trailing={
                      selected ? (
                        <SymbolView
                          name="checkmark"
                          size={17}
                          tintColor={colors.accent}
                          weight="semibold"
                        />
                      ) : null
                    }
                  />
                );
              })}
            </Section>

            <Section
              footer={
                isPad
                  ? "Sets the volume used when Critical Alerts ring when muted."
                  : "Sets the volume used when Critical Alerts ring on silent."
              }
              title="Critical Volume"
            >
              {volumeOptions.map((option) => {
                const selected = volumeMatches(volume, option.value);
                return (
                  <Row
                    accessibilityHint="Sets Critical Alert volume"
                    accessibilityState={{ selected }}
                    key={option.value}
                    onPress={() => void chooseVolume(option.value)}
                    title={option.label}
                    trailing={
                      selected ? (
                        <SymbolView
                          name="checkmark"
                          size={17}
                          tintColor={colors.accent}
                          weight="semibold"
                        />
                      ) : null
                    }
                  />
                );
              })}
            </Section>
          </>
        )}
      </List>
    </>
  );
}

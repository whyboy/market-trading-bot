import type { TradeSoundId, TradeSoundSettings } from "@shared/domain/tradeSounds";

const soundFiles = import.meta.glob<string>("./*.mp3", {
  eager: true,
  query: "?url",
  import: "default",
});

const soundUrls = new Map<string, string>(
  Object.entries(soundFiles).map(([path, url]) => [
    path.replace(/^\.\//, "").replace(/\.mp3$/, ""),
    url,
  ]),
);

export function resolveTradeSoundUrl(id: TradeSoundId): string | null {
  if (id === "none") return null;
  return soundUrls.get(id) ?? null;
}

export function playTradeSound(id: TradeSoundId): void {
  const url = resolveTradeSoundUrl(id);
  if (!url || typeof Audio === "undefined") return;
  try {
    const audio = new Audio(url);
    void audio.play().catch(() => {});
  } catch {
    // Ignore playback errors when audio output is unavailable.
  }
}

export function playTradeFillSounds(
  sides: readonly ("buy" | "sell")[],
  sounds: TradeSoundSettings,
): void {
  const chosen = new Set<TradeSoundId>();
  for (const side of sides) {
    const id = sounds[side];
    if (id !== "none") chosen.add(id);
  }
  for (const id of chosen) playTradeSound(id);
}

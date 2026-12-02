import { z } from "zod";

export const TRADE_SOUND_OPTIONS = [
  { value: "none", label: "无" },
  { value: "universfield-new-notification-010-352755", label: "清脆提示（默认）" },
  { value: "universfield-new-notification-08-352461", label: "柔和提示" },
  { value: "dragon-studio-notification-ping-372479", label: "清亮叮声" },
  { value: "47313572-notification-pluck-off-269290", label: "拨弦提示" },
  { value: "biappsolutions-short-and-bubbly-120528", label: "气泡跃动" },
  { value: "dragon-studio-pop-402324", label: "轻快气泡" },
  { value: "freesound_community-boop-741-mhz-39314", label: "短促蜂鸣" },
  {
    value: "freesound_community-short-success-sound-glockenspiel-treasure-video-game-6346",
    label: "钟琴达成",
  },
  { value: "freesound_community-spring-click-sound-95507", label: "弹簧轻击" },
  { value: "litesaturation-two-symbols-minimal-logo-108965", label: "双音简韵" },
  {
    value: "samuelfjohanns-computer-processing-sound-effects-short-click-select-01-122134",
    label: "微动点按一",
  },
  {
    value: "samuelfjohanns-computer-processing-sound-effects-short-click-select-02-122133",
    label: "微动点按二",
  },
  { value: "soraatwod-punch-416719", label: "重音敲击" },
  { value: "soundreality-finger-snap-179180", label: "清脆响指" },
  { value: "u_scysdwddsp-stone-effect-254998", label: "石击落子" },
  { value: "universfield-menu-button-click-147349", label: "按键轻触一" },
  { value: "universfield-menu-button-click-147356", label: "按键轻触二" },
  { value: "universfield-menu-click-147357", label: "菜单短按" },
  { value: "universfield-ui-button-click-147358", label: "界面点按" },
] as const;

export const TRADE_SOUND_IDS = TRADE_SOUND_OPTIONS.map((option) => option.value) as [
  (typeof TRADE_SOUND_OPTIONS)[number]["value"],
  ...(typeof TRADE_SOUND_OPTIONS)[number]["value"][],
];

export const tradeSoundIdSchema = z.enum(TRADE_SOUND_IDS);
export type TradeSoundId = z.infer<typeof tradeSoundIdSchema>;

export const DEFAULT_TRADE_SOUND_ID: TradeSoundId = "universfield-new-notification-010-352755";

export const tradeSoundSettingsSchema = z.object({
  buy: tradeSoundIdSchema.default(DEFAULT_TRADE_SOUND_ID),
  sell: tradeSoundIdSchema.default(DEFAULT_TRADE_SOUND_ID),
});
export type TradeSoundSettings = z.infer<typeof tradeSoundSettingsSchema>;

export const DEFAULT_TRADE_SOUNDS: TradeSoundSettings = {
  buy: DEFAULT_TRADE_SOUND_ID,
  sell: DEFAULT_TRADE_SOUND_ID,
};

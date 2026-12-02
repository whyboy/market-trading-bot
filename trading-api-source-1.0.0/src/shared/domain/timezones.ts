import { z } from "zod";

export const DEFAULT_TIMEZONE = "Asia/Shanghai";

/** 沿用 KLineChart Pro 0.1.1 原生时区选项。 */
export const TIMEZONES = [
  ["Etc/UTC", "协调世界时（UTC）"],
  ["Pacific/Honolulu", "檀香山"],
  ["America/Juneau", "朱诺"],
  ["America/Los_Angeles", "洛杉矶"],
  ["America/Chicago", "芝加哥"],
  ["America/Toronto", "多伦多"],
  ["America/Sao_Paulo", "圣保罗"],
  ["Europe/London", "伦敦"],
  ["Europe/Berlin", "柏林"],
  ["Asia/Bahrain", "巴林"],
  ["Asia/Dubai", "迪拜"],
  ["Asia/Ashkhabad", "阿什哈巴德"],
  ["Asia/Almaty", "阿拉木图"],
  ["Asia/Bangkok", "曼谷"],
  ["Asia/Shanghai", "北京 / 上海"],
  ["Asia/Tokyo", "东京"],
  ["Australia/Sydney", "悉尼"],
  ["Pacific/Norfolk", "诺福克岛"],
] as const;

export const timezoneSchema = z.enum(TIMEZONES.map(([zone]) => zone));

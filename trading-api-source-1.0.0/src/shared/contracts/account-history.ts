import { z } from "zod";

/** 仅记录账号标识，不包含密码、验证码或登录票据。 */
export const accountHistorySchema = z
  .array(z.string().regex(/^\d{4,32}$/))
  .max(12)
  .optional();

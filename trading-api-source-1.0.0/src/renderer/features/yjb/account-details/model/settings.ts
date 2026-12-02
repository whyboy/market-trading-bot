import { z } from "zod";
const schema = z.object({ scalePercent: z.number().int().min(50).max(200).default(100) });
export const createDefaultAccountDetailsSettings = () => ({ scalePercent: 100 });
export const parseAccountDetailsSettings = (value: unknown) => schema.parse(value);

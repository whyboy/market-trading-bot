import { z } from "zod";

export const watchlistOperationSchema = z.object({
  code: z.string().regex(/^\d{6}$/),
  groupId: z.literal("0"),
  add: z.boolean(),
  state: z.enum([
    "submitting",
    "confirmed",
    "accepted_pending_refresh",
    "unknown",
    "failed",
    "conflict",
  ]),
  message: z.string(),
  errorCode: z.string().nullable(),
  errorMessage: z.string().nullable(),
});
const completedOperationSchema = watchlistOperationSchema.refine(
  (value) => value.state !== "submitting",
  "写请求尚未完成。",
);

export const watchlistAddResultSchema = z
  .object({
    entry: z
      .object({
        code: z.string().regex(/^\d{6}$/),
        selectDate: z.string().nullable(),
        selectPrice: z.string().nullable(),
        selectPriceRaw1e4: z.number().int().positive().max(0xffffffff).nullable(),
        metadataError: z.string().nullable(),
        fixed: z.boolean(),
      })
      .nullable(),
    added: z.boolean(),
  })
  .and(completedOperationSchema);

export const watchlistRemoveResultSchema = z
  .object({
    code: z.string().regex(/^\d{6}$/),
    removed: z.boolean(),
  })
  .and(completedOperationSchema);

export const watchlistSyncResultSchema = z.object({
  accountScope: z.string().min(1),
  membershipRevision: z.number().int().positive(),
});

export const watchlistMembershipSchema = z.object({
  accountScope: z.string().min(1),
  membershipRevision: z.number().int().positive(),
  codes: z.array(z.string().regex(/^\d{6}$/)).max(500),
  operations: z.array(watchlistOperationSchema).max(1024),
  error: z.string().nullable(),
});
export type WatchlistMembership = z.infer<typeof watchlistMembershipSchema>;
export interface StockMembershipStatus {
  included: boolean | undefined;
  accountScope?: string;
  pending?: string;
  error?: string;
}

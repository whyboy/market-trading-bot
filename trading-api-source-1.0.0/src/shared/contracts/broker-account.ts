import { accountHistorySchema } from "./account-history";
import { z } from "zod";
import { brokerLoginSchema, brokerStatusSchema } from "./broker";

export const brokerPreferencesSchema = z
  .object({
    rememberPassword: z.boolean(),
    keepSignedIn: z.boolean(),
    idleLockEnabled: z.boolean().default(false),
  })
  .strict();
export const brokerAccountLoginSchema = brokerLoginSchema.extend({
  // Empty means use the remembered password for this exact account.
  password: brokerLoginSchema.shape.password.or(z.literal("")),
});
export const brokerAccountRecordSchema = brokerPreferencesSchema
  .extend({
    knownAccounts: accountHistorySchema,
    formatVersion: z.literal(1),
    account: brokerLoginSchema.shape.account.or(z.literal("")),
    password: brokerLoginSchema.shape.password.nullable(),
    resumeAllowed: z.boolean(),
  })
  .strict();
export const brokerAccountStatusSchema = brokerStatusSchema.extend({
  knownAccounts: accountHistorySchema,
  account: brokerLoginSchema.shape.account.or(z.literal("")),
  rememberPassword: z.boolean(),
  keepSignedIn: z.boolean(),
  idleLockEnabled: z.boolean(),
  hasSavedPassword: z.boolean(),
  savedPasswordLength: z.number().int().nonnegative().optional(),
  revision: z.number().int().nonnegative(),
  busy: z.boolean(),
});
export const brokerAccountRequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("status") }).strict(),
  z.object({ action: z.literal("login"), credentials: brokerAccountLoginSchema }).strict(),
  z.object({ action: z.literal("logout") }).strict(),
  z.object({ action: z.literal("preferences"), preferences: brokerPreferencesSchema }).strict(),
  z
    .object({ action: z.literal("revealPassword"), account: brokerLoginSchema.shape.account })
    .strict(),
]);
export type BrokerAccountRecord = z.infer<typeof brokerAccountRecordSchema>;
export type BrokerAccountStatus = z.infer<typeof brokerAccountStatusSchema>;
export type BrokerAccountLogin = z.infer<typeof brokerAccountLoginSchema>;
export type BrokerPreferences = z.infer<typeof brokerPreferencesSchema>;
export interface BrokerAccountApi {
  status(): Promise<BrokerAccountStatus>;
  login(credentials: BrokerAccountLogin): Promise<BrokerAccountStatus>;
  logout(): Promise<BrokerAccountStatus>;
  preferences(preferences: BrokerPreferences): Promise<BrokerAccountStatus>;
  revealPassword(account: string): Promise<string>;
}

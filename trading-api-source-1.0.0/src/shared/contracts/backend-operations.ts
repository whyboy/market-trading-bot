import { z } from "zod";
import { brokerRequestSchema } from "./broker";
import { brokerHoldingsEventSchema } from "./broker-holdings";
import { brokerDataChangedSchema, brokerTradeFilledSchema } from "./broker-refresh";

export const backendOperationSchema = z.discriminatedUnion("operation", [
  z.object({
    operation: z.literal("broker"),
    request: brokerRequestSchema,
    deviceId: z.string().uuid().optional(),
  }),
  z.object({
    operation: z.literal("broker-idle-lock"),
    sessionId: z.string().uuid(),
    enabled: z.boolean(),
  }),
]);

export type BackendOperation = z.infer<typeof backendOperationSchema>;

export const engineCommandSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("engine-request"),
    id: z.string().uuid(),
    request: backendOperationSchema,
  }),
  z.object({
    type: z.literal("engine-cancel"),
    id: z.string().uuid(),
  }),
  z.object({
    type: z.literal("engine-broker-demand"),
    owner: z.string().min(1).max(128),
    sessionId: z.string().uuid().nullable(),
    holdings: z.boolean(),
  }),
]);

export type EngineCommand = z.infer<typeof engineCommandSchema>;

const response = z.object({ type: z.literal("engine-response"), id: z.string().uuid() });
const engineResponseSchema = z.discriminatedUnion("success", [
  response.extend({ success: z.literal(true), value: z.unknown() }),
  response.extend({
    success: z.literal(false),
    error: z.string(),
    cancelled: z.boolean().optional(),
    outcomeUnknown: z.boolean().optional(),
    authenticationRejected: z.boolean().optional(),
  }),
]);

export const engineEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("ready"),
    protocolVersion: z.literal(1),
  }),
  engineResponseSchema,
  z.object({
    type: z.literal("engine-broker-holdings"),
    event: brokerHoldingsEventSchema,
  }),
  z.object({
    type: z.literal("engine-broker-changed"),
    event: brokerDataChangedSchema,
  }),
  z.object({
    type: z.literal("engine-broker-filled"),
    event: brokerTradeFilledSchema,
  }),
]);

export type EngineEvent = z.infer<typeof engineEventSchema>;

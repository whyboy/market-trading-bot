import { expect, it } from "vitest";
import { engineEventSchema, type EngineEvent } from "./backend-operations";

const id = "164b533f-eacb-497e-b9e1-29919395fcdd";
const events = [
  { type: "ready", protocolVersion: 1 },
  { type: "engine-response", id, success: true, value: { phase: "signedOut" } },
  {
    type: "engine-response",
    id,
    success: false,
    error: "failed",
    outcomeUnknown: true,
    authenticationRejected: false,
  },
  { type: "engine-response", id, success: false, error: "cancelled", cancelled: true },
  {
    type: "engine-broker-holdings",
    event: { kind: "error", sessionId: id, message: "unavailable" },
  },
  { type: "engine-broker-changed", event: { sessionId: id, reason: "trade", stockCode: null } },
  { type: "engine-broker-filled", event: { sessionId: id, sides: ["sell"] } },
] satisfies EngineEvent[];

it.each(events)("主进程能解析后端事件 $type", (event) => {
  expect(engineEventSchema.parse(event)).toEqual(event);
});

it("无效消息返回校验失败", () => {
  for (const event of [
    { type: "engine-response", id, success: false, value: "unexpected" },
    { type: "engine-response", id, success: 1 },
    { type: "ready", protocolVersion: 2 },
    { type: "unknown" },
  ])
    expect(engineEventSchema.safeParse(event).success).toBe(false);
});

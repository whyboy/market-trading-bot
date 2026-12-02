import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { encodeEnvelope, encodeTable, frame, FrameDecoder, parseEnvelope } from "../protocol";

const mock = vi.hoisted(() => ({ connect: vi.fn() }));
vi.mock("node:tls", () => ({ connect: mock.connect, getCACertificates: () => ["TEST_ROOT"] }));
vi.mock("node:fs", () => ({ readFileSync: () => "TEST_INTERMEDIATE" }));
import { BrokerConnection, BrokerSessionExpired, checkedTables } from "./connection";

class Socket extends EventEmitter {
  setNoDelay = vi.fn();
  destroyed = false;
  localAddress = "127.0.0.1";
  requests: Record<string, unknown>[] = [];
  packets: Buffer[] = [];
  heartbeatReplies = true;
  businessReplies = true;
  write(data: Buffer, callback: () => void) {
    this.packets.push(Buffer.from(data));
    const request = parseEnvelope(new FrameDecoder().feed(data)[0]!);
    this.requests.push(request);
    queueMicrotask(() => {
      if (request["5"] === "32")
        this.emit("data", frame(encodeEnvelope({ "5": "32", "3": "2", "30": "gjzq" })));
      else if (request["5"] === "33") {
        if (this.heartbeatReplies)
          this.emit("data", frame(encodeEnvelope({ "5": "33", "3": "2" })));
      } else if (this.businessReplies) {
        this.emit("data", frame(encodeEnvelope({ "4": "0", "5": "35", "11": "0" })));
        this.emit(
          "data",
          frame(
            encodeEnvelope(
              { "4": String(request["4"]), "5": String(request["5"]), "11": String(request["11"]) },
              {
                "8": encodeTable({ asset_balance: "1" }),
                "69": Buffer.from("vtk=SYNTHETIC_METADATA\0"),
              },
            ),
          ),
        );
      }
      callback();
    });
  }
  destroy() {
    this.destroyed = true;
    this.emit("close");
  }
}
afterEach(() => vi.useRealTimers());
async function connected(socket = new Socket()) {
  mock.connect.mockImplementation(() => {
    queueMicrotask(() => socket.emit("secureConnect"));
    return socket;
  });
  const connection = await BrokerConnection.connect(
    "127.0.0.1",
    19004,
    new AbortController().signal,
  );
  return { socket, connection };
}
it("网关注册回复可省略序号，业务回复严格匹配并保留会话元数据", async () => {
  const socket = new Socket();
  mock.connect.mockImplementation(() => {
    queueMicrotask(() => socket.emit("secureConnect"));
    return socket;
  });
  const signal = new AbortController().signal;
  const connection = await BrokerConnection.connect("127.0.0.1", 17002, signal);
  expect((await connection.request("funds", {}, signal))[0]!.rows[0]!.asset_balance).toBe("1");
  await connection.request("available", {}, signal);
  expect(parseEnvelope(socket.requests[2]!["69"] as Buffer).vtk).toBe("SYNTHETIC_METADATA");
  expect(socket.setNoDelay).toHaveBeenCalledWith(true);
  expect(mock.connect).toHaveBeenCalledWith(
    expect.objectContaining({
      rejectUnauthorized: true,
      allowPartialTrustChain: false,
      servername: "itrade.yongjinbao.com.cn",
      ca: ["TEST_ROOT", "TEST_INTERMEDIATE"],
    }),
  );
  connection.close();
  expect(socket.destroyed).toBe(true);
});

it("空闲连接每12秒发送官方原始心跳，不带业务序号或认证字段", async () => {
  vi.useFakeTimers();
  const { socket, connection } = await connected();
  await vi.advanceTimersByTimeAsync(84_000);
  expect(socket.packets.slice(1).map((packet) => packet.toString("hex"))).toEqual(
    Array.from({ length: 7 }, () => "09000009353d333300333d3200"),
  );
  expect(connection.open).toBe(true);
  connection.close();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(socket.packets).toHaveLength(8);
});

it("连续28秒无数据使连接失效，发送心跳不能冒充已收到响应", async () => {
  vi.useFakeTimers();
  const socket = new Socket();
  socket.heartbeatReplies = false;
  const { connection } = await connected(socket);
  const closed = vi.fn();
  connection.onClose = closed;
  await vi.advanceTimersByTimeAsync(27_999);
  expect(connection.open).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(connection.open).toBe(false);
  expect(closed).toHaveBeenCalledWith(expect.objectContaining({ connectionLost: true }));
  expect(closed).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(socket.requests.filter((request) => request["5"] === "33")).toHaveLength(2);
});

it("无序号心跳不占用业务匹配预算，也不能完成待处理的查询", async () => {
  const { socket, connection } = await connected();
  socket.businessReplies = false;
  const pending = connection.request("funds", {}, new AbortController().signal);
  for (let i = 0; i < 25; i++) socket.emit("data", frame(encodeEnvelope({ "5": "33", "3": "2" })));
  expect(connection.open).toBe(true);
  socket.emit(
    "data",
    frame(
      encodeEnvelope(
        { "4": "103", "5": "30003", "11": "2" },
        { "8": encodeTable({ asset_balance: "7" }) },
      ),
    ),
  );
  expect((await pending)[0]!.rows[0]!.asset_balance).toBe("7");
  connection.close();
});

it("发送普通业务后重排心跳计时，查询和保活各自匹配", async () => {
  vi.useFakeTimers();
  const { socket, connection } = await connected();
  await vi.advanceTimersByTimeAsync(11_000);
  await connection.request("funds", {}, new AbortController().signal);
  await vi.advanceTimersByTimeAsync(11_999);
  expect(socket.requests).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(socket.requests.at(-1)!["5"]).toBe("33");
  connection.close();
});

it("心跳应答不延长业务请求的12秒期限", async () => {
  vi.useFakeTimers();
  const { socket, connection } = await connected();
  socket.businessReplies = false;
  const pending = connection.request("funds", {}, new AbortController().signal);
  const rejected = expect(pending).rejects.toThrow("业务响应超时");
  await vi.advanceTimersByTimeAsync(6000);
  socket.emit("data", frame(encodeEnvelope({ "5": "33", "3": "2" })));
  await vi.advanceTimersByTimeAsync(6000);
  await rejected;
  expect(connection.open).toBe(false);
});

it("103/402的330030是认证失效，不能因TCP仍通而当作普通业务拒绝", async () => {
  const { socket, connection } = await connected();
  socket.businessReplies = false;
  const pending = connection.request("trades", {}, new AbortController().signal);
  const failed = expect(pending).rejects.toMatchObject({
    constructor: BrokerSessionExpired,
    outcomeUnknown: false,
    message: expect.stringContaining("命令 103/402"),
  });
  socket.emit(
    "data",
    frame(
      encodeEnvelope(
        { "4": "103", "5": "402", "11": "2", "7": "-61" },
        {
          "8": encodeTable({ error_no: "330030", error_info: "[330030][登录已过期，请重新登录]" }),
        },
      ),
    ),
  );
  await failed;
  expect(connection.open).toBe(true);
  connection.close();
});

it("认证码按结构化字段识别，不把普通-61或错误文案误当认证失效", () => {
  for (const code of ["330030", "9006"]) {
    expect(() => checkedTables({ "19": code })).toThrow(BrokerSessionExpired);
    expect(() =>
      checkedTables({ "8": encodeTable({ error_no: "-61", error_no_src: code }) }),
    ).toThrow(BrokerSessionExpired);
  }
  try {
    checkedTables({ "7": "-61", "8": encodeTable({ error_no: "-17", error_info: "330030" }) });
    throw new Error("expected rejection");
  } catch (error) {
    expect(error).not.toBeInstanceOf(BrokerSessionExpired);
  }
  expect(() =>
    checkedTables({ "8": encodeTable({ error_no: "330030", entrust_no: "123" }) }),
  ).toThrow(expect.objectContaining({ outcomeUnknown: true }));
});

it("多个304连续发送，乱序回执按序号完成且读取可同时进行", async () => {
  const { socket, connection } = await connected();
  socket.businessReplies = false;
  const signal = new AbortController().signal;
  const pending = [
    connection.request("cancelOrder", { entrust_no: "1" }, signal),
    connection.request("cancelOrder", { entrust_no: "2" }, signal),
    connection.request("funds", {}, signal),
  ];
  expect(socket.requests.slice(1).map((request) => request["5"])).toEqual(["304", "304", "30003"]);
  for (const index of [2, 0, 1]) {
    const request = socket.requests[index + 1]!;
    socket.emit(
      "data",
      frame(
        encodeEnvelope(
          { "4": String(request["4"]), "5": String(request["5"]), "11": String(request["11"]) },
          { "8": encodeTable({ entrust_no: String(index + 1) }) },
        ),
      ),
    );
    expect((await pending[index]!)[0]!.rows[0]!.entrust_no).toBe(String(index + 1));
  }
  connection.close();
});
it("并发304断线时全部结算失败，不遗留在途请求或重发", async () => {
  const { socket, connection } = await connected();
  socket.businessReplies = false;
  const signal = new AbortController().signal;
  const pending = Promise.allSettled([
    connection.request("cancelOrder", {}, signal),
    connection.request("cancelOrder", {}, signal),
  ]);
  socket.emit("close");
  expect((await pending).map((result) => result.status)).toEqual(["rejected", "rejected"]);
  expect(connection.open).toBe(false);
  expect(socket.requests.filter((request) => request["5"] === "304")).toHaveLength(2);
});

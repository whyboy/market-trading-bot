import { expect, it, vi } from "vitest";
import { discoverRoutes, connectRoutes, type Connect } from "./routes";
import { SERVER_NAME, type BrokerTransport } from "./tcp/connection";
import type { Table } from "./protocol";

function fixture(result: unknown, code: unknown = 0) {
  const request = vi.fn<BrokerTransport["request"]>(
    async () =>
      [
        {
          name: "value",
          columns: [{ name: "result", kind: "S" }],
          rows: [{ result: JSON.stringify({ code, result }) }],
        },
      ] satisfies Table[],
  );
  const transport: BrokerTransport = {
    open: true,
    localAddress: "127.0.0.1",
    close: vi.fn(),
    request,
  };
  return { request, transport, connect: vi.fn<Connect>(async () => transport) };
}

it("按iarTrade/iarBiz分别保留下发端口、域名和启用IPv6，坏地址不吞掉其他节点", async () => {
  const f = fixture({
    iarTrade: [
      "bad-json",
      JSON.stringify({ ip: "192.0.2.10", port: 19104 }),
      { ip: "192.0.2.10", port: "19104" },
      { ip: "trade.example.test", port: "19204" },
      { ip: "192.0.2.11", port: 0 },
      { ip: "192.0.2.12", port: 65536 },
      { ip: "https://invalid.example.test/path", port: 19004 },
    ],
    iarBiz: [
      { ip: "192.0.2.20", port: "17102", ipv6: "2001:db8::20", ipv6Open: "1" },
      { ip: "192.0.2.21", port: 17102, ipv6: "2001:db8::21", ipv6Open: "0" },
    ],
    iarSslTrade: [{ ip: "192.0.2.99", port: 19005 }],
  });
  const routes = await discoverRoutes(new AbortController().signal, f.connect);
  expect(routes.endpoints.slice(0, 2)).toEqual([
    { host: "192.0.2.10", port: 19104 },
    { host: "trade.example.test", port: 19204 },
  ]);
  expect(routes.endpoints.filter((r) => r.host === "192.0.2.10")).toHaveLength(1);
  expect(routes.endpoints.some((r) => r.host === "192.0.2.99" || r.host === "192.0.2.12")).toBe(
    false,
  );
  expect(routes.businessEndpoints.slice(0, 3)).toEqual([
    { host: "192.0.2.20", port: 17102 },
    { host: "2001:db8::20", port: 17102 },
    { host: "192.0.2.21", port: 17102 },
  ]);
  expect(routes.businessEndpoints.some((r) => r.host === "2001:db8::21")).toBe(false);
  expect(f.transport.close).toHaveBeenCalledOnce();
});

it("配置入口失败可用App内置IAR业务入口引导，空发布列表使用已核对默认节点", async () => {
  const f = fixture({ iarTrade: [], iarBiz: [] });
  f.connect.mockRejectedValueOnce(new Error("unreachable"));
  const signal = new AbortController().signal;
  const routes = await discoverRoutes(signal, f.connect);
  expect(f.connect.mock.calls.slice(0, 2)).toEqual([
    [SERVER_NAME, 17002, signal],
    ["114.141.171.135", 17002, signal],
  ]);
  expect(routes.endpoints).toContainEqual({ host: "114.141.171.135", port: 19004 });
  expect(routes.businessEndpoints).toContainEqual({ host: "221.236.15.61", port: 17002 });
  expect(f.request).toHaveBeenCalledExactlyOnceWith(
    "configuration",
    expect.objectContaining({ uid: "", user_id: "", client_id: "", mobile_no: "" }),
    signal,
  );
});

it.each([
  [{ iarTrade: [], iarBiz: [] }, 1],
  [null, 0],
  [{ iarSslTrade: [{ ip: "192.0.2.99", port: 19005 }] }, 0],
  [{ iarTrade: [], iarBiz: "not-an-array" }, 0],
])("不从失败或其他协议的配置建立交易连接", async (config, code) => {
  const f = fixture(config, code);
  await expect(discoverRoutes(new AbortController().signal, f.connect)).rejects.toThrow("券商");
  expect(f.connect).toHaveBeenCalledOnce();
  expect(f.transport.close).toHaveBeenCalledOnce();
});

it("取消后关闭迟到连接，不能继续切换节点", async () => {
  const f = fixture({});
  const controller = new AbortController();
  f.connect.mockImplementation(async () => {
    controller.abort();
    return f.transport;
  });
  await expect(
    connectRoutes(
      [
        { host: "192.0.2.1", port: 19004 },
        { host: "192.0.2.2", port: 19004 },
      ],
      controller.signal,
      f.connect,
      "failed",
    ),
  ).rejects.toThrow();
  expect(f.connect).toHaveBeenCalledOnce();
  expect(f.transport.close).toHaveBeenCalledOnce();
  expect(f.request).not.toHaveBeenCalled();
});

import { describe, expect, it } from "vitest";
import { deflateSync } from "node:zlib";
import {
  encodeEnvelope,
  encodeTable,
  frame,
  FrameDecoder,
  MAX_PACKET,
  parseEnvelope,
  parseTables,
} from "./protocol";
import { BrokerConnection, checkedTables } from "./tcp/connection";

describe("国金证券 PackV2", () => {
  it("编码与已验证的 Python 原型合成报文逐字节一致", () => {
    const expected =
      "21010300000000010000000100000013000000006d6f6e65795f7479706500537fffffff643000";
    expect(encodeTable({ money_type: "0" }).toString("hex")).toBe(expected);
  });
  it("拆包和粘包均完整保序，压缩数据按原字段解释", () => {
    const packet = frame(
      encodeEnvelope(
        { "11": "2", "4": "103", "5": "30003", "43": "1" },
        { "8": deflateSync(encodeTable({ asset_balance: "123.45", fund_balance: "0" })) },
      ),
    );
    const stream = Buffer.concat([packet, packet]);
    for (const size of [1, 3, 17, stream.length]) {
      const decoder = new FrameDecoder(),
        frames: Buffer[] = [];
      for (let n = 0; n < stream.length; n += size)
        frames.push(...decoder.feed(stream.subarray(n, n + size)));
      expect(frames).toHaveLength(2);
      for (const data of frames)
        expect(checkedTables(parseEnvelope(data))[0]!.rows[0]).toEqual({
          asset_balance: "123.45",
          fund_balance: "0",
        });
    }
  });
  it("兼容固定宽度空字符与零长度提示，不接受截断", () => {
    const header = Buffer.alloc(20);
    header.set([33, 1, 3, 0]);
    header.writeUInt32BE(2, 4);
    header.writeUInt32BE(1, 8);
    const definitions = Buffer.concat([
      Buffer.from("flag\0C"),
      Buffer.from([0, 0, 0, 1, 0]),
      Buffer.from("amount\0S"),
      Buffer.from([0, 0, 0, 30, 0]),
    ]);
    const data = Buffer.concat([header, definitions, Buffer.from("\0\0"), Buffer.from("123.45\0")]);
    expect(parseTables(data)[0]!.rows[0]).toEqual({ flag: "", amount: "123.45" });
    expect(() => parseTables(data.subarray(0, -1))).toThrow();
  });
  it("拒绝错误长度头、膨胀压缩包和非预期业务，错误不含远端正文", async () => {
    expect(() => new FrameDecoder().feed(Buffer.from([0, 0, 1, 0]))).toThrow();
    const compressed = deflateSync(Buffer.alloc(MAX_PACKET + 1));
    expect(() => parseEnvelope(encodeEnvelope({ "43": "1" }, { "8": compressed }))).toThrow();
    expect(() => checkedTables({ "19": "SYNTHETIC_SECRET" })).toThrow("错误码 未知");
    await expect(
      BrokerConnection.prototype.request.call(
        {} as BrokerConnection,
        "order" as never,
        {},
        new AbortController().signal,
      ),
    ).rejects.toThrow("未实现");
  });
});

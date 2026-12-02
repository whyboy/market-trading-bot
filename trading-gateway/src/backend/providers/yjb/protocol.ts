import { inflateSync } from "node:zlib";

export const MAX_PACKET = 8 * 1024 * 1024;
export type Envelope = Record<string, string | Buffer | string[]>;
export type Row = Record<string, string | Buffer>;
export interface Table {
  name: string;
  columns: { name: string; kind: string }[];
  rows: Row[];
}
export class ProtocolError extends Error {
  constructor() {
    super("国金证券报文格式无效或超过容量限制。");
  }
}
function requireWire(condition: unknown): asserts condition {
  if (!condition) throw new ProtocolError();
}
class Cursor {
  offset = 0;
  constructor(readonly data: Buffer) {
    requireWire(data.length <= MAX_PACKET);
  }
  take(size: number) {
    requireWire(size >= 0 && this.offset + size <= this.data.length);
    const result = this.data.subarray(this.offset, this.offset + size);
    this.offset += size;
    return result;
  }
  text(terminator = 0) {
    const end = this.data.indexOf(terminator, this.offset);
    requireWire(end >= this.offset);
    const bytes = this.take(end - this.offset);
    this.take(1);
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw new ProtocolError();
    }
  }
  uint() {
    return this.take(4).readUInt32BE();
  }
}
export function frame(body: Buffer): Buffer {
  requireWire(body.length > 0 && body.length <= MAX_PACKET);
  const header = Buffer.alloc(4);
  header.writeUIntBE(body.length, 1, 3);
  header[0] = header[1]! ^ header[2]! ^ header[3]!;
  return Buffer.concat([header, body]);
}
export class FrameDecoder {
  private buffer: Buffer = Buffer.alloc(0);
  feed(chunk: Buffer): Buffer[] {
    requireWire(this.buffer.length + chunk.length <= MAX_PACKET + 65536);
    this.buffer = Buffer.concat([this.buffer, chunk]);
    const result: Buffer[] = [];
    while (this.buffer.length >= 4) {
      const header = this.buffer;
      requireWire(header[0] === (header[1]! ^ header[2]! ^ header[3]!));
      const size = header.readUIntBE(1, 3);
      requireWire(size > 0 && size <= MAX_PACKET);
      if (this.buffer.length < size + 4) break;
      result.push(this.buffer.subarray(4, size + 4));
      this.buffer = this.buffer.subarray(size + 4);
    }
    return result;
  }
  clear() {
    this.buffer = Buffer.alloc(0);
  }
}
export function encodeEnvelope(fields: Record<string, string>, raw: Record<string, Buffer> = {}) {
  const parts: Buffer[] = [];
  for (const [key, value] of Object.entries(fields)) {
    requireWire(/^[\w]+$/.test(key) && !value.includes("\0"));
    parts.push(Buffer.from(`${key}=${value}\0`));
  }
  for (const [key, value] of Object.entries(raw)) {
    requireWire(/^\d+$/.test(key));
    parts.push(Buffer.from(`1=${value.length}\0${key}=`), value, Buffer.from([0]));
  }
  const result = Buffer.concat(parts);
  requireWire(result.length <= MAX_PACKET);
  return result;
}
export function parseEnvelope(data: Buffer): Envelope {
  const cursor = new Cursor(data),
    result: Envelope = Object.create(null);
  let entries = 0;
  while (cursor.offset < data.length) {
    requireWire(++entries <= 4096);
    let key = cursor.text(61);
    const value = cursor.text();
    requireWire(/^[\w]+$/.test(key));
    if (key === "1" || key === "2") {
      const binary = key === "1";
      requireWire(/^\d+$/.test(value));
      const count = Number(value);
      requireWire(count <= (binary ? MAX_PACKET : 4096));
      key = cursor.text(61);
      requireWire(/^[\w]+$/.test(key) && result[key] === undefined);
      if (binary) {
        result[key] = cursor.take(count);
        requireWire(cursor.take(1)[0] === 0);
      } else result[key] = Array.from({ length: count }, () => cursor.text());
    } else {
      requireWire(result[key] === undefined);
      result[key] = value;
    }
  }
  if (result["43"] !== undefined && Buffer.isBuffer(result["8"])) {
    try {
      result["8"] = inflateSync(result["8"], { maxOutputLength: MAX_PACKET });
    } catch {
      throw new ProtocolError();
    }
  }
  return result;
}
export function encodeTable(row: Record<string, string> = {}): Buffer {
  const columns: Buffer[] = [],
    values: Buffer[] = [];
  const entries = Object.entries(row);
  requireWire(entries.length <= 4096);
  for (const [key, value] of entries) {
    requireWire(!key.includes("\0") && !value.includes("\0"));
    columns.push(Buffer.from(`${key}\0S`), Buffer.from([127, 255, 255, 255, 100]));
    values.push(Buffer.from(`${value}\0`));
  }
  const body = Buffer.concat([...columns, ...values]),
    header = Buffer.alloc(20);
  header.set([33, 1, 3, 0]);
  header.writeUInt32BE(entries.length, 4);
  header.writeUInt32BE(entries.length ? 1 : 0, 8);
  header.writeUInt32BE(body.length, 12);
  requireWire(body.length + 20 <= MAX_PACKET);
  return Buffer.concat([header, body]);
}
export function parseTables(data: Buffer): Table[] {
  const cursor = new Cursor(data),
    header = cursor.take(3);
  requireWire(header[0] === 33 && header[2] === 3);
  const tables: Table[] = [];
  let totalCells = 0;
  for (let i = 0; i < header[1]!; i++) {
    const name = cursor.text(),
      cols = cursor.uint(),
      rows = cursor.uint(),
      sizeHint = cursor.uint();
    cursor.uint();
    totalCells += cols * rows;
    requireWire(cols <= 4096 && rows <= 100000 && sizeHint <= MAX_PACKET && totalCells <= 1000000);
    const columns: Table["columns"] = [];
    for (let column = 0; column < cols; column++) {
      const name = cursor.text(),
        kind = cursor.take(1).toString("ascii");
      cursor.take(5);
      requireWire(!columns.some((c) => c.name === name));
      columns.push({ name, kind });
    }
    const items: Row[] = [];
    for (let r = 0; r < rows; r++) {
      const row: Row = Object.create(null);
      for (const { name, kind } of columns) {
        if (kind === "R") {
          row[name] = cursor.take(cursor.uint());
          requireWire(cursor.take(1)[0] === 0);
        } else if (kind === "C") {
          const value = cursor.take(2);
          requireWire(value[1] === 0);
          row[name] = value[0] ? String.fromCharCode(value[0]) : "";
        } else row[name] = cursor.text();
      }
      items.push(row);
    }
    // App parser treats sizeHint as advisory; valid responses may leave it zero.
    tables.push({ name, columns, rows: items });
  }
  requireWire(cursor.offset === data.length);
  return tables;
}

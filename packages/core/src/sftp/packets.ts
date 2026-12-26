// SFTP version 3 (draft-ietf-secsh-filexfer-02) on the wire: a packet is uint32 length, byte type, then the
// type's fields. Strings are uint32 length and bytes; paths are UTF-8. Only what the client sends and reads.

export const FXP = {
  INIT: 1, VERSION: 2, OPEN: 3, CLOSE: 4, READ: 5, WRITE: 6, LSTAT: 7, FSTAT: 8, OPENDIR: 11, READDIR: 12,
  REMOVE: 13, MKDIR: 14, RMDIR: 15, REALPATH: 16, STAT: 17, RENAME: 18,
  STATUS: 101, HANDLE: 102, DATA: 103, NAME: 104, ATTRS: 105, EXTENDED: 200, EXTENDED_REPLY: 201,
} as const;

export const FX = {
  OK: 0, EOF: 1, NO_SUCH_FILE: 2, PERMISSION_DENIED: 3, FAILURE: 4, BAD_MESSAGE: 5, NO_CONNECTION: 6,
  CONNECTION_LOST: 7, OP_UNSUPPORTED: 8,
} as const;

export const FXF = { READ: 0x01, WRITE: 0x02, APPEND: 0x04, CREAT: 0x08, TRUNC: 0x10, EXCL: 0x20 } as const;

export const ATTR = { SIZE: 0x1, UIDGID: 0x2, PERMISSIONS: 0x4, ACMODTIME: 0x8, EXTENDED: 0x80000000 } as const;

// The largest packet taken from a server: a READ answer is 32 KiB and a little, a READDIR's a few hundred names.
// A length past this is a broken or hostile stream, not a big answer.
export const MAX_PACKET = 256 * 1024;

export interface RawAttrs {
  size?: number;
  uid?: number;
  gid?: number;
  permissions?: number;
  atime?: number;
  mtime?: number;
}

export class Writer {
  private parts: Uint8Array[] = [];
  private length = 0;

  private push(b: Uint8Array): this {
    this.parts.push(b);
    this.length += b.length;
    return this;
  }
  u8(n: number): this {
    return this.push(Uint8Array.of(n));
  }
  u32(n: number): this {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(n >>> 0);
    return this.push(b);
  }
  u64(n: number): this {
    const b = Buffer.alloc(8);
    b.writeBigUInt64BE(BigInt(n));
    return this.push(b);
  }
  string(s: string | Uint8Array): this {
    const b = typeof s === "string" ? Buffer.from(s, "utf8") : s;
    return this.u32(b.length).push(b);
  }
  attrs(a: RawAttrs): this {
    let flags = 0;
    if (a.size !== undefined) flags |= ATTR.SIZE;
    if (a.uid !== undefined && a.gid !== undefined) flags |= ATTR.UIDGID;
    if (a.permissions !== undefined) flags |= ATTR.PERMISSIONS;
    if (a.atime !== undefined && a.mtime !== undefined) flags |= ATTR.ACMODTIME;
    this.u32(flags);
    if (flags & ATTR.SIZE) this.u64(a.size!);
    if (flags & ATTR.UIDGID) this.u32(a.uid!).u32(a.gid!);
    if (flags & ATTR.PERMISSIONS) this.u32(a.permissions!);
    if (flags & ATTR.ACMODTIME) this.u32(a.atime!).u32(a.mtime!);
    return this;
  }
  bytes(): Buffer {
    return Buffer.concat(this.parts, this.length);
  }
}

// A whole packet: the length, the type, the fields.
export function packet(type: number, fields: Writer): Buffer {
  const body = fields.bytes();
  const head = Buffer.alloc(5);
  head.writeUInt32BE(body.length + 1);
  head[4] = type;
  return Buffer.concat([head, body]);
}

export class ShortPacket extends Error {}

export class Reader {
  private at = 0;
  private readonly b: Buffer;
  constructor(b: Buffer) {
    this.b = b;
  }

  private need(n: number): void {
    if (this.at + n > this.b.length) throw new ShortPacket("sftp: read a packet: it ends inside a field");
  }
  left(): number {
    return this.b.length - this.at;
  }
  u8(): number {
    this.need(1);
    return this.b[this.at++]!;
  }
  u32(): number {
    this.need(4);
    const v = this.b.readUInt32BE(this.at);
    this.at += 4;
    return v;
  }
  u64(): number {
    this.need(8);
    const v = this.b.readBigUInt64BE(this.at);
    this.at += 8;
    if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new ShortPacket("sftp: read a packet: a size past 2^53");
    return Number(v);
  }
  bytes(): Buffer {
    const n = this.u32();
    this.need(n);
    const v = this.b.subarray(this.at, this.at + n);
    this.at += n;
    return v;
  }
  string(): string {
    return this.bytes().toString("utf8");
  }
  attrs(): RawAttrs {
    const flags = this.u32();
    const a: RawAttrs = {};
    if (flags & ATTR.SIZE) a.size = this.u64();
    if (flags & ATTR.UIDGID) {
      a.uid = this.u32();
      a.gid = this.u32();
    }
    if (flags & ATTR.PERMISSIONS) a.permissions = this.u32();
    if (flags & ATTR.ACMODTIME) {
      a.atime = this.u32();
      a.mtime = this.u32();
    }
    if (flags & ATTR.EXTENDED) {
      const n = this.u32();
      for (let i = 0; i < n; i++) {
        this.bytes();
        this.bytes();
      }
    }
    return a;
  }
}

export interface Packet {
  type: number;
  body: Buffer; // the fields after the type
}

export class PacketTooLong extends Error {}

// Takes the stream's chunks as they come and gives back the whole packets in them: a packet may come in many
// chunks, and a chunk may hold many packets.
export class Framer {
  private buf: Buffer = Buffer.alloc(0);

  push(chunk: Uint8Array): Packet[] {
    this.buf = this.buf.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.buf, chunk]);
    const out: Packet[] = [];
    while (this.buf.length >= 4) {
      const len = this.buf.readUInt32BE(0);
      if (len > MAX_PACKET) throw new PacketTooLong(`sftp: read a packet: its length ${len} is over ${MAX_PACKET}`);
      if (len < 1) throw new PacketTooLong("sftp: read a packet: its length is 0");
      if (this.buf.length < 4 + len) break;
      out.push({ type: this.buf[4]!, body: this.buf.subarray(5, 4 + len) });
      this.buf = this.buf.subarray(4 + len);
    }
    return out;
  }
}

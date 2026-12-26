import assert from "node:assert/strict";
import { test } from "node:test";
import { ATTR, FXP, Framer, MAX_PACKET, PacketTooLong, Reader, Writer, packet } from "./packets.ts";

const hex = (s: string) => Buffer.from(s.replace(/\s+/g, ""), "hex");

test("init_and_version_round_trip", () => {
  // INIT: length 5, type 1, version 3.
  assert.deepEqual(packet(FXP.INIT, new Writer().u32(3)), hex("00000005 01 00000003"));
  // VERSION 3 with one extension pair ("a@b", "1"), as a server sends it.
  const version = hex("00000011 02 00000003 00000003 614062 00000001 31");
  const [p] = new Framer().push(version);
  assert.equal(p!.type, FXP.VERSION);
  const r = new Reader(p!.body);
  assert.equal(r.u32(), 3);
  assert.deepEqual([r.string(), r.string()], ["a@b", "1"]);
  assert.equal(r.left(), 0);
});

test("attrs_flags_decode_size_permissions_times", () => {
  // flags SIZE|UIDGID|PERMISSIONS|ACMODTIME|EXTENDED; size 2^32+5; uid 1000, gid 1001; mode 0o100644; atime, mtime;
  // one extended pair the reader skips.
  const b = hex(`
    8000000f
    0000000100000005
    000003e8 000003e9
    000081a4
    5f5e1000 5f5e1001
    00000001 00000001 78 00000001 79
  `);
  const r = new Reader(b);
  assert.deepEqual(r.attrs(), {
    size: 2 ** 32 + 5, uid: 1000, gid: 1001, permissions: 0o100644, atime: 0x5f5e1000, mtime: 0x5f5e1001,
  });
  assert.equal(r.left(), 0);
  // Only what the flags name is there.
  assert.deepEqual(new Reader(hex("00000004 000041ed")).attrs(), { permissions: 0o40755 });
  // And written back the same way.
  assert.deepEqual(new Writer().attrs({ permissions: 0o40755 }).bytes(), hex("00000004 000041ed"));
  assert.deepEqual(new Writer().attrs({}).bytes(), hex("00000000"));
  assert.equal(ATTR.EXTENDED, 0x80000000);
});

test("a_packet_split_across_chunks", () => {
  const whole = packet(FXP.HANDLE, new Writer().u32(7).string("h1"));
  const f = new Framer();
  for (let i = 0; i < whole.length - 1; i++) assert.deepEqual(f.push(whole.subarray(i, i + 1)), []);
  const [p] = f.push(whole.subarray(whole.length - 1));
  assert.equal(p!.type, FXP.HANDLE);
  const r = new Reader(p!.body);
  assert.equal(r.u32(), 7);
  assert.equal(r.string(), "h1");
});

test("two_packets_in_one_chunk", () => {
  const a = packet(FXP.STATUS, new Writer().u32(1).u32(0).string("ok").string(""));
  const b = packet(FXP.DATA, new Writer().u32(2).string(Buffer.from([1, 2, 3])));
  const f = new Framer();
  const got = f.push(Buffer.concat([a, b.subarray(0, 3)]));
  assert.deepEqual(got.map((p) => p.type), [FXP.STATUS]);
  assert.deepEqual(f.push(b.subarray(3)).map((p) => p.type), [FXP.DATA]);
});

test("a_length_over_the_limit_ends_the_connection", () => {
  const f = new Framer();
  const head = Buffer.alloc(4);
  head.writeUInt32BE(MAX_PACKET + 1);
  assert.throws(() => f.push(head), PacketTooLong);
  assert.equal(MAX_PACKET, 256 * 1024);
  // At the limit is taken (as far as it has come).
  head.writeUInt32BE(MAX_PACKET);
  assert.deepEqual(new Framer().push(head), []);
});

test("utf8_names_go_as_bytes", () => {
  const w = new Writer().string("/C:/a b#1%é.txt").bytes();
  assert.equal(w.readUInt32BE(0), Buffer.byteLength("/C:/a b#1%é.txt", "utf8"));
  assert.equal(new Reader(w).string(), "/C:/a b#1%é.txt");
});

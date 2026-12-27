import { test } from "node:test";
import assert from "node:assert/strict";
import { problemsOf } from "./problems.ts";

const file = '# list\n[host.web-1]\naddress = "x"\n\n[host."db 1"]\nvia = "nope"\n';

test("problem_line_is_the_hosts_header", () => {
  const p = problemsOf(
    [
      { file: "a.toml", where: "host.web-1", what: "must be a table" },
      { file: "a.toml", where: 'host."db 1"', what: "bad" },
      { file: "a.toml", where: 'host."db 1".via', what: "unknown way" },
    ],
    () => file,
  );
  assert.deepEqual(
    p.map((x) => x.line),
    [1, 4, 4],
  );
  assert.equal(p[0]!.message, "host.web-1: must be a table");
});

test("unknown_where_is_line_zero", () => {
  const p = problemsOf([{ file: "a.toml", where: "host.nobody", what: "x" }], () => file);
  assert.equal(p[0]!.line, 0);
});

test("a_file_that_can_not_be_read_still_gives_its_problems", () => {
  const p = problemsOf([{ file: "gone.toml", where: "host.a", what: "x" }], () => {
    throw new Error("ENOENT");
  });
  assert.deepEqual(p, [{ file: "gone.toml", line: 0, message: "host.a: x" }]);
  assert.equal(problemsOf([{ file: "g", where: "host.a", what: "x" }], () => undefined)[0]!.line, 0);
});

test("a_problem_sits_on_its_own_line", () => {
  // the fault is in the second file, at its own table; the first file's lines don't count
  const first = '[host.web-1]\naddress = "x"\n';
  const second = '# more\n\n[ host . "db 1" ]  # the db\nvia = "nope"\n\n[credential.ops]\nstore = "x"\n';
  const files: Record<string, string> = { "hosts.toml": first, "hosts.d/a.toml": second };
  const p = problemsOf(
    [
      { file: "hosts.d/a.toml", where: 'host."db 1".via', what: "unknown way" },
      { file: "hosts.d/a.toml", where: "credential.ops.store", what: "bad" },
      { file: "hosts.toml", where: "host.web-1.address", what: "bad" },
    ],
    (f) => files[f],
  );
  assert.deepEqual(
    p.map((x) => [x.file, x.line]),
    [
      ["hosts.d/a.toml", 2],
      ["hosts.d/a.toml", 5],
      ["hosts.toml", 0],
    ],
  );
});

test("a_problem_in_a_sub_table_is_on_the_hosts_first_line", () => {
  const text = 'x = 1\n[host.web-1.rdp]\nport = "no"\n';
  assert.equal(problemsOf([{ file: "a", where: "host.web-1.rdp.port", what: "x" }], () => text)[0]!.line, 1);
  assert.equal(problemsOf([{ file: "a", where: "host.web-1", what: "x" }], () => text)[0]!.line, 1);
});

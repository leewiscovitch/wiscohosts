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

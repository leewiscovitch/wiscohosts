import * as desktop from "./desktop.test.ts";
import * as files from "./files.test.ts";
import * as list from "./list.test.ts";
import * as skeleton from "./skeleton.test.ts";
import * as tree from "./tree.test.ts";

// The suite's runner inside VS Code (@vscode/test-electron loads this file and calls run()): each test in turn,
// a line per test on the console, and a rejection when any failed, which makes the run exit non-zero.
export async function run(): Promise<void> {
  const failed: string[] = [];
  for (const [name, fn] of Object.entries({ ...skeleton.tests, ...tree.tests, ...list.tests, ...files.tests, ...desktop.tests })) {
    try {
      await fn();
      console.log(`ok ${name}`);
    } catch (e) {
      failed.push(name);
      console.log(`not ok ${name}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    }
  }
  if (failed.length > 0) throw new Error(`failed: ${failed.join(", ")}`);
}

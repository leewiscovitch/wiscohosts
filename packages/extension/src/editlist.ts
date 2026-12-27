// "Hosts: edit the list" (no vscode import): the files the pick offers, `hosts.toml` first, then the list's
// other files in the order they were read. `hosts.toml` is offered even when absent (made on a yes).
import { join } from "node:path";

export function listFileChoices(dir: string, files: string[]): string[] {
  const main = join(dir, "hosts.toml");
  return [main, ...files.filter((f) => f !== main)];
}

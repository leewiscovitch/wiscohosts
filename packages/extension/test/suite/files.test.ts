import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import { childEnv, sftpPipe, spawnTransport, SftpClient } from "../../../core/src/index.ts";
import type { Api } from "../../src/commands.ts";
import { toUri } from "../../src/files/uri.ts";
import manifest from "../../package.json" with { type: "json" };

// The files against the sshd run.mjs starts (files-1, its folder HOSTX_FILES_TEST_ROOT on this same machine, so
// what the host holds is also read straight from the disk). Without that sshd these tests say so and pass.
const id = `${manifest.publisher}.${manifest.name}`;
const api = async (): Promise<Api> => (await vscode.extensions.getExtension(id)!.activate()) as Api;
const root = process.env.HOSTX_FILES_TEST_ROOT;
const at = (name: string) => vscode.Uri.parse(toUri("files-1", `${root}/${name}`));

function withSshd(fn: () => Promise<void>): () => Promise<void> {
  return async () => {
    if (root === undefined) {
      console.log("  (no sshd for the files: not run)");
      return;
    }
    await fn();
  };
}

export const tests: Record<string, () => Promise<void>> = {
  open_files_adds_the_host_folder: withSshd(async () => {
    await api();
    const uri = (await vscode.commands.executeCommand("hostx.openFiles", "files-1")) as vscode.Uri | undefined;
    assert.ok(uri, "a folder");
    assert.equal(uri.scheme, "hostx");
    assert.equal(uri.path, root);
    const folder = vscode.workspace.workspaceFolders?.find((f) => f.uri.toString() === uri.toString());
    assert.ok(folder, "in the workspace");
    assert.equal(folder.name, "files-1");
    // a second time: no second folder
    await vscode.commands.executeCommand("hostx.openFiles", "files-1");
    assert.equal(vscode.workspace.workspaceFolders?.filter((f) => f.name === "files-1").length, 1);
  }),

  a_file_opens_is_edited_and_saved_back: withSshd(async () => {
    const a = await api();
    const name = "a b#1%é.txt";
    writeFileSync(join(root!, name), "first line\n");
    const doc = await vscode.workspace.openTextDocument(at(name));
    assert.equal(doc.getText(), "first line\n");
    const editor = await vscode.window.showTextDocument(doc);
    await editor.edit((e) => e.insert(new vscode.Position(1, 0), "second line\n"));
    assert.equal(await doc.save(), true);
    assert.equal(readFileSync(join(root!, name), "utf8"), "first line\nsecond line\n");
    // read again by a second client of its own
    const host = a.tree.current().list.hosts.find((h) => h.name === "files-1")!;
    const c = await SftpClient.open(spawnTransport(sftpPipe(host), childEnv(process.env)), { timeoutMs: 10_000 });
    try {
      assert.equal(Buffer.from(await c.readFile(`${root}/${name}`)).toString("utf8"), "first line\nsecond line\n");
    } finally {
      c.close();
    }
    await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
  }),

  explorer_copy_in_and_out: withSshd(async () => {
    await api();
    const local = vscode.workspace.workspaceFolders![0]!.uri;
    const bytes = randomBytes(9 * 1024 * 1024 + 123); // past the progress notice's 8 MiB
    const src = vscode.Uri.joinPath(local, "in.bin");
    await vscode.workspace.fs.writeFile(src, bytes);
    await vscode.workspace.fs.copy(src, at("copied.bin"), { overwrite: true });
    assert.ok(readFileSync(join(root!, "copied.bin")).equals(bytes), "on the host");
    const back = vscode.Uri.joinPath(local, "back.bin");
    await vscode.workspace.fs.copy(at("copied.bin"), back, { overwrite: true });
    assert.ok(Buffer.from(await vscode.workspace.fs.readFile(back)).equals(bytes), "and back");
    const st = await vscode.workspace.fs.stat(at("copied.bin"));
    assert.equal(st.type, vscode.FileType.File);
    assert.equal(st.size, bytes.length);
    await assert.rejects(
      async () => vscode.workspace.fs.copy(src, at("copied.bin"), { overwrite: false }),
      (e: unknown) => e instanceof vscode.FileSystemError && e.code === "FileExists",
    );
  }),

  // Proof 2 / issue 2: what the files start. The folder listed, a file read and a file written at once, and
  // again after the connection is in use: one ssh for the host. (A terminal is its own ssh, by design.)
  reopen_starts_one_sftp_connection: withSshd(async () => {
    await api();
    const count = () => readFileSync(process.env.HOSTX_SSH_STARTS!, "utf8").split("\n").filter((l) => l.includes("hostx-files-test")).length;
    await vscode.commands.executeCommand("hostx.closeFiles", "files-1");
    await new Promise((r) => setTimeout(r, 300));
    const before = count();
    writeFileSync(join(root!, "reopen.txt"), "x\n");
    const dir = vscode.Uri.parse(toUri("files-1", root!));
    await Promise.all([
      vscode.commands.executeCommand("hostx.openFiles", "files-1"),
      vscode.workspace.fs.readDirectory(dir),
      vscode.workspace.fs.readFile(at("reopen.txt")),
      vscode.workspace.fs.stat(at("reopen.txt")),
      vscode.workspace.openTextDocument(at("reopen.txt")),
    ]);
    await vscode.workspace.fs.readDirectory(dir);
    console.log(`  ssh starts for the files after a reopen: ${count() - before}`);
    assert.ok(count() - before <= 1, `${count() - before} ssh starts for one host`); // measured: 1 on the floor, 0 on stable (not explained: never more than one)
  }),

  delete_a_folder_with_files: withSshd(async () => {
    await api();
    const dir = join(root!, "gone");
    mkdirSync(join(dir, "inner", "deeper"), { recursive: true });
    writeFileSync(join(dir, "a.txt"), "a");
    writeFileSync(join(dir, "inner", "b.txt"), "b");
    writeFileSync(join(dir, "inner", "deeper", "c.txt"), "c");
    const entries = await vscode.workspace.fs.readDirectory(at("gone"));
    assert.deepEqual(entries.sort(), [["a.txt", vscode.FileType.File], ["inner", vscode.FileType.Directory]]);
    await vscode.workspace.fs.delete(at("gone"), { recursive: true, useTrash: false });
    assert.equal(existsSync(dir), false);
    await assert.rejects(
      async () => vscode.workspace.fs.stat(at("gone")),
      (e: unknown) => e instanceof vscode.FileSystemError && e.code === "FileNotFound",
    );
  }),

  a_file_over_the_cap_is_refused_with_the_sentence: withSshd(async () => {
    await api();
    writeFileSync(join(root!, "big.bin"), randomBytes(2 * 1024 * 1024));
    const config = vscode.workspace.getConfiguration("hostx.files");
    await config.update("maxMegabytes", 1, vscode.ConfigurationTarget.Global);
    try {
      await assert.rejects(async () => vscode.workspace.fs.readFile(at("big.bin")), (e: unknown) => {
        assert.ok(e instanceof Error);
        assert.match(e.message, /big\.bin is larger than 1 MB\. Copy it with "hostx cp files-1:.*big\.bin \." in a terminal\./);
        return true;
      });
    } finally {
      await config.update("maxMegabytes", undefined, vscode.ConfigurationTarget.Global);
    }
  }),

  a_host_not_in_the_list_is_a_sentence: async () => {
    await api();
    await assert.rejects(async () => vscode.workspace.fs.stat(vscode.Uri.parse("hostx://no-such-host/etc")), (e: unknown) => {
      assert.ok(e instanceof Error);
      assert.match(e.message, /no-such-host isn't in the list now/);
      return true;
    });
  },
};

// A cancelled write (no vscode import). VS Code shows an error it can't tell from a failure as a modal box
// ("Canceled"), so a cancelled copy into a new file ends as if it were done: the partial file is gone and the
// copy has left nothing behind. A cancelled save of a file that was there must still fail: the editor has to stay
// unsaved.
export function endsQuietly(options: { create: boolean }, existed: boolean): boolean {
  return options.create && !existed;
}

import { SftpError } from "../../../core/src/index.ts";
import { HostGone } from "./uri.ts";

// What went wrong with a host's files, in plain words for a person: the cause, and the next move when there is
// one. ssh's stderr is read for the known lines; anything else gives its last line, never the whole of it.

export interface Cause {
  cause: string;
  next?: string;
}

// The end of ssh's chatter worth quoting: not its "**" banners, not debug lines, not an empty line.
function lastLine(stderr: string): string | undefined {
  return stderr
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("**") && !/^debug\d:/.test(l))
    .at(-1);
}

const KNOWN: [RegExp, (host: string) => Cause][] = [
  [/REMOTE HOST IDENTIFICATION HAS CHANGED/, (h) => ({ cause: "the host's key isn't the one this laptop knows", next: `Open a terminal on ${h} to see what ssh says.` })],
  [/Host key verification failed/, (h) => ({ cause: "this laptop has never met the host", next: `Open a terminal on ${h} once and answer ssh's question, then try again.` })],
  [/agent refused operation|Permission denied \(publickey/, (h) => ({ cause: "the SSH key wasn't offered or wasn't taken", next: `Answer your key agent's prompt, or open a terminal on ${h} to see what ssh says.` })],
  [/ENOENT|is not recognized as an internal or external command/, () => ({ cause: "OpenSSH's ssh isn't installed", next: "Install OpenSSH's client, then try again." })],
  [/Connection refused/, () => ({ cause: "nothing answered on the host's SSH port", next: "Check that the host is up, then try again." })],
  [/Could not resolve hostname|Name or service not known|No such host is known/, () => ({ cause: "the host's name wasn't found", next: "Check the host's address in the list." })],
  [/Connection timed out|No route to host|Network is unreachable|Operation timed out/, () => ({ cause: "the host didn't answer", next: "Check that the host is up and reachable, then try again." })],
  [/[Ss]ubsystem request failed|subsystem.*sftp/, () => ({ cause: "the host's SSH server doesn't offer SFTP" })],
  [/TargetNotConnected|SessionManagerPlugin is not found|Unable to locate credentials|The config profile .* could not be found/, (h) => ({ cause: "AWS's session to the host didn't start", next: `Open a terminal on ${h} to see what aws says.` })],
];

function quote(line: string): string {
  const plain = line.replace(/^ssh:\s*/, "").replace(/[.\s]+$/, "");
  return plain.length > 80 ? `${plain.slice(0, 77)}...` : plain;
}

export function causeOf(e: unknown, stderr: string, hostName: string): Cause {
  if (e instanceof HostGone) {
    return { cause: `${e.hostName} isn't in the list now`, next: 'Add it back with "Hosts: edit the list", or remove its folder from the workspace.' };
  }
  const text = `${stderr}\n${e instanceof SftpError ? (e.detail ?? "") : ""}`;
  if (!(e instanceof SftpError) || e.kind === "connection-lost") {
    for (const [re, make] of KNOWN) if (re.test(text)) return make(hostName);
    const line = lastLine(stderr) ?? (e instanceof SftpError ? e.detail : undefined);
    if (line !== undefined && !/closed|Broken pipe|ended/i.test(line)) return { cause: `ssh said "${quote(line)}"` };
    return { cause: "the connection to the host was lost" };
  }
  switch (e.kind) {
    case "timeout":
      return { cause: "the host didn't answer in time", next: "Try again; if it goes on, open a terminal on the host." };
    case "no-such-file":
      return { cause: `${e.path ?? "the file"} isn't there` };
    case "permission-denied":
      return { cause: "the host refused it: no permission" };
    case "exists":
      return { cause: `${e.path ?? "the file"} is there already` };
    case "unsupported":
      return { cause: "the host's SFTP server can't do that" };
    case "cancelled":
      return { cause: "it was cancelled" };
    default:
      return { cause: `the host said "${quote(e.message.slice(e.message.lastIndexOf(": ") + 2))}"` };
  }
}

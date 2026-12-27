import type { ProxyEnd } from "../../../core/src/index.ts";
import { causeOf } from "../files/causes.ts";

// Why a desktop didn't open or ended, in plain words for a person (no vscode import). Two sources: the proxy's
// end (its stage and cause, and ssh's or aws's stderr for the way in) says more than the page's text, so the
// owner gives it when the proxy failed; else the page's `detail` (the component's error text, whole). `kind`
// tells the tab what to offer: another password, the new certificate, the native client.

export interface DesktopCause {
  cause: string;
  next?: string;
  kind?: "password" | "certificate" | "kerberos" | "account" | "way-in" | "ended" | "disconnected";
}

// NTSTATUS names in the server's CredSSP answer (MS-ERREF), and the component's own words.
const SIGN_IN: [RegExp, DesktopCause][] = [
  [/STATUS_ACCOUNT_LOCKED_OUT/, { cause: "the account is locked", next: "Wait for it to unlock, or ask whoever runs the host, then try again.", kind: "account" }],
  [/STATUS_ACCOUNT_DISABLED/, { cause: "the account is disabled", next: "Ask whoever runs the host to enable it.", kind: "account" }],
  [/STATUS_ACCOUNT_RESTRICTION|STATUS_INVALID_LOGON_HOURS|STATUS_INVALID_WORKSTATION|STATUS_ACCOUNT_EXPIRED/, { cause: "the account may not sign in here or now", next: "Ask whoever runs the host.", kind: "account" }],
  [/STATUS_LOGON_TYPE_NOT_GRANTED|ERRINFO_SERVER_INSUFFICIENT_PRIVILEGES/, { cause: "the account may not use the remote desktop", next: "Ask whoever runs the host to add it to Remote Desktop Users.", kind: "account" }],
  [/STATUS_LOGON_FAILURE|STATUS_WRONG_PASSWORD|STATUS_PASSWORD_EXPIRED|STATUS_PASSWORD_MUST_CHANGE|^WrongPassword/, { cause: "the password is wrong or has run out", kind: "password" }],
  [/[Kk]erberos|\bKDC\b/, { cause: "this host wants Kerberos", next: "Open it in the native client.", kind: "kerberos" }],
  [/RDCleanPath \[error 16384/, { cause: "the host's certificate isn't the one kept for it", kind: "certificate" }],
  [/RDCleanPath \[error 103/, { cause: "the host couldn't be reached", next: "Check that it is up, then try again.", kind: "way-in" }],
  [/RDCleanPath \[error 105/, { cause: "the desktop's secure connection didn't start", next: "Try again; if it goes on, open it in the native client.", kind: "way-in" }],
  [/RDCleanPath \[error 2[\],]/, { cause: "the host didn't answer as a remote desktop", next: "Check that Remote Desktop is on there.", kind: "way-in" }],
];

const PORT_ERRORS: [RegExp, DesktopCause][] = [
  [/ECONNREFUSED/, { cause: "nothing answered on the host's desktop port", next: "Check that Remote Desktop is on there, then try again.", kind: "way-in" }],
  [/ENOTFOUND|EAI_AGAIN/, { cause: "the host's name wasn't found", next: "Check the host's address in the list.", kind: "way-in" }],
  [/ETIMEDOUT|EHOSTUNREACH|ENETUNREACH/, { cause: "the host didn't answer", next: "Check that the host is up and reachable, then try again.", kind: "way-in" }],
];

function short(text: string): string {
  const plain = (text.split("\n")[0] ?? "").replace(/^[A-Za-z]+(?: \[[^\]]*\])?: /, "").replace(/[.\s]+$/, "").trim();
  return plain.length > 90 ? `${plain.slice(0, 87)}...` : plain;
}

export function desktopCause(end: ProxyEnd | { detail: string }, host: string, stderr = ""): DesktopCause {
  if ("detail" in end) {
    const d = end.detail;
    for (const [re, c] of SIGN_IN) if (re.test(d)) return { ...c };
    if (/user initiated disconnect/i.test(d)) return { cause: "you disconnected", kind: "disconnected" };
    if (/Another user connected/i.test(d)) {
      return { cause: "another connection took the desktop over", next: "Connect again from the tab to take it back.", kind: "ended" };
    }
    if (/disconnect|logoff|logged off|ended by the server/i.test(d)) {
      return { cause: `${host} ended the desktop`, next: "Connect again from the tab.", kind: "ended" };
    }
    const s = short(d);
    return { cause: s === "" ? "the desktop stopped" : `the desktop said "${s}"` };
  }
  if (end.kind === "closed") {
    return end.by === "server"
      ? { cause: `${host} ended the desktop`, next: "Connect again from the tab.", kind: "ended" }
      : { cause: "you disconnected", kind: "disconnected" };
  }
  switch (end.stage) {
    case "fingerprint":
      return { cause: "the host's certificate isn't the one kept for it", kind: "certificate" };
    case "way-in": {
      if (stderr.trim() === "") for (const [re, c] of PORT_ERRORS) if (re.test(end.cause)) return { ...c };
      const c = causeOf(new Error(end.cause), stderr, host);
      return { ...c, kind: "way-in" };
    }
    case "x224":
      return { cause: "the host didn't answer as a remote desktop", next: "Check that Remote Desktop is on there.", kind: "way-in" };
    case "tls":
      return { cause: "the desktop's secure connection didn't start", next: "Try again; if it goes on, open it in the native client.", kind: "way-in" };
    case "token":
    case "request":
      return { cause: "the tab's connection to its proxy was refused", next: "Connect again from the tab." };
  }
}

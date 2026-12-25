import { realExec, type Exec } from "./exec.ts";
import { CODE, entryName, storeFailure, type SecretStore } from "./store.ts";

// Windows' Credential Manager (a generic credential, target `hostx:<name>`, the user's own vault), reached through
// Windows PowerShell 5.1, which every Windows has: the script calls advapi32's CredReadW, CredWriteW and
// CredDeleteW by Add-Type, so Node needs no compiled module. The script is the -EncodedCommand; the request (the
// operation, the name and, for `set`, the secret) goes on stdin as base64 of UTF-8 JSON, and a secret comes back as
// base64 on stdout: ASCII both ways, whatever the console's code page.
//
// The vault needs a logon with credentials: the desktop session (VS Code, its terminal) has one; a key-based SSH
// logon has none, and every call there is ERROR_NO_SUCH_LOGON_SESSION (1312), so `available()` is false there.

const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class HostxCred {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct CREDENTIAL {
    public int Flags; public int Type; public string TargetName; public string Comment;
    public long LastWritten; public int CredentialBlobSize; public IntPtr CredentialBlob;
    public int Persist; public int AttributeCount; public IntPtr Attributes;
    public string TargetAlias; public string UserName;
  }
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredWriteW(ref CREDENTIAL c, int flags);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredReadW(string target, int type, int flags, out IntPtr c);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredDeleteW(string target, int type, int flags);
  [DllImport("advapi32.dll")] static extern void CredFree(IntPtr p);
  public static int Write(string target, byte[] secret) {
    var c = new CREDENTIAL { Type = 1, TargetName = target, UserName = "hostx", Persist = 2,
      CredentialBlobSize = secret.Length, CredentialBlob = Marshal.AllocHGlobal(Math.Max(secret.Length, 1)) };
    try { Marshal.Copy(secret, 0, c.CredentialBlob, secret.Length); return CredWriteW(ref c, 0) ? 0 : Marshal.GetLastWin32Error(); }
    finally { Marshal.FreeHGlobal(c.CredentialBlob); }
  }
  public static int Read(string target, out byte[] secret) {
    IntPtr p; secret = null;
    if (!CredReadW(target, 1, 0, out p)) return Marshal.GetLastWin32Error();
    try { var c = (CREDENTIAL)Marshal.PtrToStructure(p, typeof(CREDENTIAL));
      secret = new byte[c.CredentialBlobSize]; Marshal.Copy(c.CredentialBlob, secret, 0, c.CredentialBlobSize); return 0; }
    finally { CredFree(p); }
  }
  public static int Delete(string target) { return CredDeleteW(target, 1, 0) ? 0 : Marshal.GetLastWin32Error(); }
}
'@
$req = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadLine())) | ConvertFrom-Json
$e = 0
switch ($req.op) {
  'get' { $b = $null; $e = [HostxCred]::Read($req.target, [ref]$b); if ($e -eq 0) { [Console]::Out.Write([Convert]::ToBase64String($b)) } }
  'probe' { $b = $null; $e = [HostxCred]::Read($req.target, [ref]$b); if ($e -eq 1168) { $e = 0 } }
  'set' { $e = [HostxCred]::Write($req.target, [Text.Encoding]::UTF8.GetBytes($req.secret)) }
  'remove' { $e = [HostxCred]::Delete($req.target) }
}
if ($e -eq 0) { exit 0 }
if ($e -eq 1168) { exit 3 }
if ($e -eq 1312) { exit 4 }
[Console]::Error.Write("Windows error $e")
exit 5
`;

// Windows PowerShell reads -EncodedCommand as base64 of UTF-16LE.
export const ENCODED = Buffer.from(SCRIPT, "utf16le").toString("base64");

export function windowsStore(exec: Exec = realExec): SecretStore {
  async function call(op: string, name: string, secret?: string): Promise<{ code: number; stdout: string; stderr: string }> {
    const request = Buffer.from(JSON.stringify({ op, target: entryName(name), secret }), "utf8").toString("base64");
    return exec(["powershell.exe", "-NoProfile", "-NonInteractive", "-EncodedCommand", ENCODED], { input: `${request}\n` });
  }
  function failure(operation: "read" | "store" | "remove", name: string, r: { code: number; stderr: string }): Error {
    if (r.code === 4) return storeFailure(operation, name, "this logon has no credentials (an SSH logon); use the desktop session");
    return storeFailure(operation, name, `Credential Manager: ${r.stderr.trim() || `exit ${r.code}`}`);
  }
  return {
    kind: "Credential Manager",
    async available() {
      try {
        return (await call("probe", "-probe")).code === 0;
      } catch {
        return false;
      }
    },
    async get(name) {
      const r = await call("get", name);
      if (r.code === CODE.notFound) return undefined;
      if (r.code !== 0) throw failure("read", name, r);
      return Buffer.from(r.stdout.trim(), "base64").toString("utf8");
    },
    async set(name, secret) {
      const r = await call("set", name, secret);
      if (r.code !== 0) throw failure("store", name, r);
    },
    async remove(name) {
      const r = await call("remove", name);
      if (r.code === CODE.notFound) return false;
      if (r.code !== 0) throw failure("remove", name, r);
      return true;
    },
  };
}

// The environment every child of hostx gets: the parent's, without ELECTRON_RUN_AS_NODE. VS Code runs hostx with
// that variable set (its own program as Node); a child that kept it, an Electron program such as a password
// manager, would start as Node instead of itself.
export function childEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const copy = { ...env };
  delete copy.ELECTRON_RUN_AS_NODE;
  return copy;
}

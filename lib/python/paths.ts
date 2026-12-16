// Shared by the app and the root helper. Must stay free of Next/Prisma/env imports and use relative imports only.
import path from "node:path"

/** Shared Python layout under the MidHub root: environment, pip cache/HOME, and per-run files (log + requirements). */
export function pythonPaths(root: string) {
  const venv = path.join(root, "python")
  const runs = path.join(root, "pyjobs")
  return {
    venv,
    cache: path.join(root, "python-cache"),
    runs,
    pip: path.join(venv, "bin", "pip"),
    log: (runId: string) => path.join(runs, `${runId}.log`),
    req: (runId: string) => path.join(runs, `${runId}.req`),
  }
}

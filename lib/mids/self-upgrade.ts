import { lstat, readdir } from "node:fs/promises"
import path from "node:path"
import { UPGRADE_MARKER_DIRS } from "./layout"
import { resolveMidPath } from "./paths"

/** A marker entry older than this is a leftover of an earlier upgrade; a whole upgrade took about 2 minutes. */
export const SELF_UPGRADE_STALE_MS = 60 * 60_000
/** A marker dir normally holds one or two entries; this bounds the work on an odd one. */
const MAX_ENTRIES = 20

async function recentEntry(name: string, rel: string, now: number): Promise<boolean> {
  let dir: string
  let entries: string[]
  try {
    dir = await resolveMidPath(name, rel)
    entries = await readdir(dir)
  } catch {
    return false // no such dir (or no MID): no upgrade going on
  }
  for (const e of entries.slice(0, MAX_ENTRIES)) {
    try {
      if (now - (await lstat(path.join(dir, e))).mtimeMs < SELF_UPGRADE_STALE_MS) return true
    } catch {
      // removed while we looked: the upgrade is cleaning up
    }
  }
  return false
}

/**
 * True while ServiceNow is upgrading the MID by itself (download, then unpack and restart). systemd cannot tell:
 * the unit stays active the whole time, so MidHub reads the upgrade's working folders instead.
 */
export async function readSelfUpgrade(name: string, now: number = Date.now()): Promise<boolean> {
  const found = await Promise.all(UPGRADE_MARKER_DIRS.map((rel) => recentEntry(name, rel, now)))
  return found.some(Boolean)
}

/** A MID's latest job with its place in the kind's stage list (the MID list draws "3/7" and a progress bar). */
export type JobStep = { step: number; steps: number }

/**
 * `{ step, steps }` (1-based) for a job at `stage` of a kind whose stages are `names`; null when the kind is not
 * registered or the stage is not one of its stages (an old job of a renamed stage), so the list shows no count.
 */
export function jobStep(stage: string, names: string[]): JobStep | null {
  const i = names.indexOf(stage)
  return i < 0 ? null : { step: i + 1, steps: names.length }
}

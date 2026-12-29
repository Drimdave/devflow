import type { executeScheduledRun } from "./scheduled-run";

type Outcome = Awaited<ReturnType<typeof executeScheduledRun>>;
type Claim = "claimed" | "stale" | "disabled";
export const MAX_PER_TICK = 10;
export const TIME_BUDGET_MS = 20_000;

// The database decides who owns a slot. Once claimed, finish that run even if
// the claim took us over budget. Abandoning it would silently lose the slot.
export async function processDue<T>(due: readonly T[], started: number, deps: {
    claim: (row: T, now: Date) => Promise<Claim>;
    execute: (row: T) => Promise<Outcome>;
    now?: () => number;
}) {
    const now = deps.now ?? Date.now;
    const historyUnconfirmed = { success: 0, recovered: 0, failed: 0, simulated: 0, partial: 0 };
    let ran = 0, skipped = 0, lost = 0;
    for (const row of due.slice(0, MAX_PER_TICK)) {
        const current = now();
        if (current - started >= TIME_BUDGET_MS) break;
        if (await deps.claim(row, new Date(current)) !== "claimed") {
            skipped++;
            continue;
        }
        const outcome = await deps.execute(row);
        if (outcome === "lost") lost++;
        else {
            ran++;
            if (typeof outcome === "object") historyUnconfirmed[outcome.historyUnconfirmed]++;
        }
    }
    return { ran, skipped, lost, historyUnconfirmed };
}

// Runs one due scheduled workflow and makes sure the outcome leaves a record, even when something outside the engine fails.
// Pure TypeScript with injected dependencies, so the failure paths are covered by the plain node test runner (no database).

import { recordHistory } from "./run-history";
import type { RunSummary, StepResult } from "./engine/types";

export interface ScheduledRunRecord {
    workflowId: string;
    userId: string;
    status: RunSummary["status"];
    mode: "schedule";
    startedAt: string;
    durationMs: number;
    error?: string | null;
    steps: StepResult[];
}

/**
 * Shown in run history when the scheduler itself failed (for example, while loading credentials).
 * Steps may already have run (a message may have been sent), so the wording must not claim that nothing happened.
 */
export const LOST_RUN_MESSAGE =
    "The scheduler hit an internal error while running or recording this run. Some steps may have run, but the result was not saved. This run will not be retried; the next scheduled time is unaffected.";

export function lostRunRecord(wf: { id: unknown; user_id: string }, startedAtMs: number, nowMs: number): ScheduledRunRecord {
    return {
        workflowId: String(wf.id),
        userId: wf.user_id,
        status: "failed",
        mode: "schedule",
        startedAt: new Date(startedAtMs).toISOString(),
        durationMs: Math.max(0, nowMs - startedAtMs),
        error: LOST_RUN_MESSAGE,
        steps: [],
    };
}

export interface ScheduledRunDeps {
    loadSecrets: (userId: string) => Promise<Record<string, string>>;
    run: (secrets: Record<string, string>) => Promise<RunSummary>;
    saveRun: (record: ScheduledRunRecord) => Promise<string | undefined>;
    log: (message: string) => void;
    now?: () => number;
}

/**
 * "ran": the engine finished (its own failures are results, not losses) and the result was saved.
 * "lost": no engine result was returned.
 * A known outcome with an unconfirmed write stays separate from both.
 */
export async function executeScheduledRun(wf: { id: unknown; user_id: string }, deps: ScheduledRunDeps): Promise<"ran" | "lost" | { historyUnconfirmed: RunSummary["status"] }> {
    const now = deps.now ?? Date.now;
    const started = now();
    let summary: RunSummary;
    try {
        const secrets = await deps.loadSecrets(wf.user_id);
        summary = await deps.run(secrets);
    } catch {
        deps.log("Scheduled run ended without a result");
        const receipt = await recordHistory(true, () => deps.saveRun(lostRunRecord(wf, started, now())));
        if (!receipt.historySaved) deps.log("Could not confirm the lost scheduled run was saved");
        return "lost";
    }
    const receipt = await recordHistory(summary.steps.length > 0 || summary.status === "failed",
        () => deps.saveRun({
            workflowId: String(wf.id), userId: wf.user_id, status: summary.status, mode: "schedule",
            startedAt: summary.startedAt, durationMs: summary.durationMs, error: summary.error, steps: summary.steps,
        }));
    if (receipt.historySaved === false) {
        deps.log(receipt.historyWarning);
        return { historyUnconfirmed: summary.status };
    }
    return "ran";
}

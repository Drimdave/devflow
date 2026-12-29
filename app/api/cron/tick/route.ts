import { processDue, MAX_PER_TICK } from "@/lib/scheduler-tick";
import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { sql } from "@/lib/db";
import { runWorkflow } from "@/lib/engine/run";
import { loadSecrets } from "@/lib/credentials";
import { emailGate } from "@/lib/email-quota";
import { nextScheduledRun } from "@/lib/schedule";
import { purgeExpiredRuns, saveRun } from "@/lib/run-store";
import { executeScheduledRun } from "@/lib/scheduled-run";

// The scheduler. Something outside the app must call this about once a minute (Vercel Cron, GitHub Actions, cron-job.org,
// a server's crontab...) with  Authorization: Bearer $CRON_SECRET. Each call runs every Live workflow whose schedule is due.
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

function authorised(req: Request): boolean {
    const secret = process.env.CRON_SECRET?.trim();
    if (!secret) return false;
    const given = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
    const a = Buffer.from(given);
    const b = Buffer.from(secret);
    return a.length === b.length && timingSafeEqual(a, b);
}

async function tick(req: Request) {
    if (!process.env.CRON_SECRET?.trim()) {
        return NextResponse.json({ error: "The scheduler isn't set up on this server (CRON_SECRET is missing)." }, { status: 503 });
    }
    if (!authorised(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const started = Date.now();
    const due = await sql`
        SELECT id, user_id, nodes_json, edges_json, version, next_run_at::text AS due_slot
        FROM workflows
        WHERE is_active AND next_run_at IS NOT NULL AND next_run_at <= now()
        ORDER BY next_run_at, id
        LIMIT ${MAX_PER_TICK}`;

    const { ran, skipped, lost, historyUnconfirmed } = await processDue(due, started, {
        async claim(wf, now) {
            const upcoming = nextScheduledRun(wf.nodes_json, true, now);
            // Match the exact selected slot and revision. Preserve Postgres timestamp
            // precision via text so a JS Date round trip cannot change the predicate.
            const claimed = await sql`
                UPDATE workflows SET last_run_at = now(), next_run_at = ${upcoming?.toISOString() ?? null}
                WHERE id = ${wf.id} AND user_id = ${wf.user_id} AND is_active
                  AND version = ${wf.version} AND next_run_at = ${wf.due_slot}::timestamptz
                  AND next_run_at <= now()
                RETURNING id`;
            if (!claimed.length) return "stale";
            if (!upcoming) {
                console.warn("Cleared an invalid workflow schedule.");
                return "disabled";
            }
            return "claimed";
        },
        execute: wf => executeScheduledRun({ id: wf.id, user_id: wf.user_id }, {
            loadSecrets,
            run: secrets => runWorkflow(wf.nodes_json, Array.isArray(wf.edges_json) ? wf.edges_json : [], {
                start: "schedule", secrets, emailGate: () => emailGate(wf.user_id),
            }),
            saveRun,
            log: message => console.error(message),
        }),
    });

    // About once an hour: delete runs past the retention age, and runs whose workflow no longer exists
    let purged: { expired: number; orphaned: number } | undefined;
    try {
        const claim = await sql`
            UPDATE scheduler_heartbeat SET last_purge_at = now()
            WHERE id = 1 AND (last_purge_at IS NULL OR last_purge_at < now() - interval '1 hour') RETURNING id`;
        if (claim.length) purged = await purgeExpiredRuns();
    } catch {
        console.error("Run purge failed.");
    }

    // A heartbeat lets the editor say whether a scheduler is really calling in
    await sql`
        INSERT INTO scheduler_heartbeat (id, last_tick_at, last_due, last_ran) VALUES (1, now(), ${due.length}, ${ran})
        ON CONFLICT (id) DO UPDATE SET last_tick_at = now(), last_due = ${due.length}, last_ran = ${ran}`;

    return NextResponse.json({ due: due.length, ran, skipped, lost, historyUnconfirmed, ...(purged ? { purged } : {}), durationMs: Date.now() - started });
}

export const GET = tick;
export const POST = tick;

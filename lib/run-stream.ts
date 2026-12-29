import type { RunStatus } from "./engine/types";
import type { NodeRunResult } from "./run-types";
import { HISTORY_WARNING } from "./run-history";

type Progress =
    | { type: "log"; level: "info" | "success" | "error" | "warning"; message: string; nodeId?: string }
    | { type: "start"; nodeId: string }
    | { type: "finish"; nodeId: string; status: NodeRunResult["status"]; result?: NodeRunResult };
type Outcome = { status: RunStatus | "uncertain"; warning?: string; rejected?: boolean };
const terminal = new Set(["success", "failed", "recovered", "partial", "simulated"]);

function parseFrame(frame: string, emit: (event: Progress) => void): Outcome | undefined {
    let type = "";
    const lines = [];
    for (const line of frame.split(/\r?\n/)) {
        if (line.startsWith("event:")) type = line.slice(6).trim();
        if (line.startsWith("data:")) lines.push(line.slice(5).trimStart());
    }
    if (!lines.length) return;
    let data;
    try { data = JSON.parse(lines.join("\n")); } catch { return; }
    if (!data || typeof data !== "object") return;
    if (type === "workflow-complete" && terminal.has(data.status)) {
        return { status: data.status, ...(data.historySaved === false ? { warning: HISTORY_WARNING } : {}) };
    }
    const nodeId = typeof data.nodeId === "string" ? data.nodeId : undefined;
    if (nodeId && type === "node-started") emit({ type: "start", nodeId });
    if (nodeId && type === "node-finished" && ["success","failed","simulated","skipped"].includes(data.status))
        emit({ type: "finish", nodeId, status: data.status, result: data.result });
    const level = type === "log" ? data.type : type;
    if (["info","success","error","warning"].includes(level) && typeof data.message === "string")
        emit({ type: "log", level, message: data.message, nodeId });
}

// A log entry (even "success") is not an authoritative terminal event.
export async function observeRun(
    start: () => Promise<Response>, stale: () => boolean, saved: boolean, emit: (event: Progress) => void,
): Promise<Outcome | undefined> {
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
        const response = await start();
        if (stale()) return;
        if ([400,401,413,429].includes(response.status))
            return { status: "failed", rejected: true, warning: "Run request rejected (HTTP " + response.status + ")." };
        if (response.ok && response.body) {
            reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = "";
            while (!stale()) {
                const { value, done } = await reader.read();
                if (stale()) return;
                if (done) break;
                buffer += decoder.decode(value, { stream: true });
                const frames = buffer.split(/\r?\n\r?\n/);
                buffer = frames.pop() ?? "";
                for (const frame of frames) {
                    if (stale()) return;
                    const outcome = parseFrame(frame, emit);
                    if (outcome) return outcome;
                }
            }
        }
    } catch {
        // A disconnect can follow a successful external action.
    } finally {
        if (reader) void reader.cancel().catch(() => {});
    }
    if (stale()) return;
    return { status: "uncertain", warning: "No final result received. Some actions may have completed. " +
        (saved ? "Check Runs and the destination before retrying." : "Check the destination before retrying this unsaved workflow.") };
}

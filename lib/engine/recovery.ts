import { retryLimit } from "./retry";
import type { FailureInfo } from "./errors";
import type { NodeExecKind } from "./executors";
import type { EngineEdge, EngineNode, RunStatus } from "./types";

// Only failures of an actual HTTP request may enter a handler. Configuration,
// security, budget and internal errors must stop the run.
export function routable(failure: FailureInfo): boolean {
    return failure.code.startsWith("HTTP_") || failure.code === "NETWORK_ERROR" || failure.code === "REQUEST_TIMEOUT";
}

export function webhookStatus(status: RunStatus): 200 | 422 {
    return status === "failed" ? 422 : 200;
}

// Work on the runner's normalized edges, never mutate the saved workflow.
// Unlabelled connections remain the success path on an opted-in request.
export function prepareRoutes(
    nodes: EngineNode[], edges: EngineEdge[], kinds: ReadonlyMap<string, NodeExecKind>,
): Set<string> | string {
    const routes = new Set<string>();
    for (const node of nodes) {
        const { config, id } = node;
        const kind = kinds.get(id);
        const policy = config.onFailure ?? config.parameters?.onFailure ?? "stop";
        const outgoing = edges.filter(e => e.source === id);
        const errors = outgoing.filter(e => e.handle?.toLowerCase() === "error");
        if (kind !== "http") {
            if (policy === "route") return "Only HTTP requests support error routing";
            continue; // Switch cases can legitimately be named error.
        }
        if (policy !== "stop" && policy !== "route") return "Invalid HTTP failure policy";
        try { retryLimit(config.maxRetries ?? config.parameters?.maxRetries); }
        catch { return "maxRetries must be a non-negative integer"; }
        if (policy === "stop") {
            if (errors.length) return "Enable HTTP error routing before connecting an error handler";
            continue;
        }
        if (errors.length !== 1) return "Connect exactly one HTTP error handler";
        for (const edge of outgoing) {
            const branch = edge.handle?.toLowerCase() ?? "success";
            if (branch !== "success" && branch !== "error") return "Unknown HTTP output branch";
            if (!kinds.has(edge.target) || kinds.get(edge.target) === "trigger") return "Invalid HTTP branch target";
            edge.branch = branch;
        }
        if (edges.some(e => e !== errors[0] && e.target === errors[0].target))
            return "The first error handler step must have its own input";
        routes.add(id);
    }
    return routes;
}

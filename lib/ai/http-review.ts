import { isDeepStrictEqual } from "node:util";
import { flattenConfig } from "../engine/switch";
import type { Graph } from "./graph";

// Never render a model-authored approval message or echo URL parameters and credentials.
function describe(g: Graph | undefined, id: string) {
    const node = g?.nodes.find(n => n.id === id);
    if (!node || !g) return;
    const config = flattenConfig(node.data);
    if (config.provider !== "http") return;
    const routed = config.onFailure === "route";
    const handlerId = routed ? g.edges.find(e => e.source === id && e.label === "error")?.target : undefined;
    const handler = g.nodes.find(n => n.id === handlerId);
    const retries = config.maxRetries ?? 0;
    const target = handler && { id: handler.id, label: handler.label, data: flattenConfig(handler.data) };
    return { node, config, handler: target, retries, routed, active: routed || retries > 0 };
}

export function httpReview(before: Graph | undefined, after: Graph) {
    const ids = new Set([...(before?.nodes ?? []), ...after.nodes].map(n => n.id));
    const changes: string[] = [];
    for (const id of ids) {
        const old = describe(before, id);
        const next = describe(after, id);
        if (!old?.active && !next?.active) continue;
        if (!next) {
            changes.push(old!.node.label + " · HTTP step removed or replaced");
            continue;
        }
        const outputs = (graph?: Graph) => graph?.edges.filter(e => e.source === id)
            .map(e => [e.target,e.label || "success"]);
        if (old && isDeepStrictEqual(old.config, next.config) && isDeepStrictEqual(old.handler, next.handler)
            && isDeepStrictEqual(outputs(before), outputs(after))) continue;
        let host = "dynamic host";
        try { host = new URL(next.config.url).host; } catch { /* placeholder URL */ }
        const count = next.retries;
        const fail = next.handler ? "Error → " + next.handler.label + " (" + next.handler.data.provider + ")" : "Stop on error";
        changes.push(next.node.label + " · " + next.config.method + " " + host + "\n" +
            (count ? count + (count === 1 ? " retry" : " retries") + " · " + (count + 1) + " attempts maximum" : "No retries") +
            "\n" + fail);
    }
    return changes;
}

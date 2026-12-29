// Browser-only graph helpers. Never import the server HTTP executor into the editor.
export type Config = Record<string, unknown>;
type Wire = { source: string; target: string; sourceHandle?: string | null; label?: unknown };
export type CanvasStep = { id: string; data: { type?: unknown; label?: unknown; config?: unknown } };
export const methods = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"];
export function isRequest(type: unknown, config: Config = {}) {
    return (
        type === "action" &&
        (String(config.provider).toLowerCase() === "http" ||
            ("url" in config &&
                !/^(slack|discord|teams|resend|email|postgres|neon|database)$/i.test(
                    String(config.provider),
                )))
    );
}
export const canRetry = (method: string) => method === "GET" || method === "HEAD";
export function methodOf(c: Config) {
    const operation = String(c.operation ?? "").toUpperCase();
    return String(c.method ?? (methods.includes(operation) ? operation : "GET")).toUpperCase();
}
export const isErrorWire = (e: Wire) => String(e.sourceHandle ?? e.label ?? "").toLowerCase() === "error";
export function routed(n: CanvasStep) {
    const c = n.data.config as Config | undefined;
    return isRequest(n.data.type, c) && c?.onFailure === "route";
}
export function handlerChoices(id: string, nodes: CanvasStep[], edges: Wire[]) {
    const occupied = new Set(edges.filter((e) => e.source !== id || !isErrorWire(e)).map((e) => e.target));
    const ancestors = new Set([id]);
    for (const target of ancestors) for (const e of edges) if (e.target === target) ancestors.add(e.source);
    return nodes.filter((n) => n.data.type !== "trigger" && !occupied.has(n.id) && !ancestors.has(n.id));
}
export function routeIssue(nodes: CanvasStep[], edges: Wire[]) {
    for (const n of nodes.filter(routed)) {
        const handlers = edges.filter((e) => e.source === n.id && isErrorWire(e));
        if (
            handlers.length !== 1 ||
            !handlerChoices(n.id, nodes, edges).some((v) => v.id === handlers[0].target)
        )
            return `Connect one dedicated error handler to ${n.data.label || n.id} or select Stop workflow.`;
    }
}
export function routeEdges<T extends Wire>(
    edges: T[],
    id: string,
    enabled: boolean,
    target: string,
    make: (target: string) => T,
): T[] {
    const kept = edges
        .filter((e) => e.source !== id || !isErrorWire(e))
        .map((e) =>
            e.source !== id ? e : { ...e, sourceHandle: enabled ? "success" : null, label: undefined },
        );
    if (enabled && target)
        kept.push(
            edges.find((e) => e.source === id && e.target === target && isErrorWire(e)) ?? make(target),
        );
    return kept;
}
export function urlIssue(raw: string) {
    const url = raw.trim();
    if (!/^https?:\/\//i.test(url)) return "Enter a full HTTP or HTTPS URL.";
    try {
        const parsed = new URL(url.replace(/\{\{[^{}]+\}\}/g, "example"));
        if (parsed.username || parsed.password) return "Use a saved credential in a header instead.";
    } catch {
        return "Check the URL and port.";
    }
}
export function headerIssue(rows: string[][]) {
    const seen = new Set<string>();
    for (const [key, value] of rows) {
        const name = key.trim().toLowerCase();
        if (!/^[a-z0-9!#$%&'*+.^_`|~-]+$/.test(name) || /[\r\n]/.test(value))
            return "Enter a valid header name and single-line value.";
        if (seen.has(name)) return "Header names must be unique.";
        seen.add(name);
    }
}

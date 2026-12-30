import { prepareRoutes } from "../engine/recovery";
import { outputIssue } from "../engine/outputs";
import { z } from "zod";
import { evaluateCondition } from "../engine/condition";
import { checkCron } from "../schedule";
import { flattenConfig, parseCases } from "../engine/switch";
import { authorityIsFixed, kindOf } from "../engine/executors";
import { LIMITS } from "../validate";

const id = z.string().trim().min(1).max(160);
const text = z.string().trim().min(1);
const record = z.record(z.string(), z.unknown());
const node = z.object({
    id, type: z.enum(["trigger", "logic", "action", "data"]), label: text,
    description: z.string().optional(), position: z.object({ x: z.number(), y: z.number() }).optional(),
    data: record,
}).strict();
const edge = z.object({ id, source: id, target: id, label: text.nullish() }).strict();
const meta = { message: z.string().optional(), name: z.string().optional() };
const graph = z.object({ nodes: z.array(node).min(1).max(LIMITS.nodes),
    edges: z.array(edge).max(LIMITS.edges), ...meta }).strict();
export type Graph = z.infer<typeof graph>;
type Step = Graph["nodes"][number];

export class InvalidGraph extends Error {}
function requireRule(ok: unknown, reason: string): asserts ok {
    if (!ok) throw new InvalidGraph(reason);
}
function decode<T>(schema: z.ZodType<T>, raw: unknown): T {
    const result = schema.safeParse(raw);
    if (!result.success) throw new InvalidGraph("Invalid shape at " + result.error.issues[0].path.join(".").slice(0, 80));
    return result.data;
}

// Convert React Flow's nested canvas representation without forwarding UI state.
export function fromCanvas(raw: unknown): Graph {
    const source = decode(z.object({ nodes: z.array(record).max(LIMITS.nodes), edges: z.array(record).max(LIMITS.edges) }), raw);
    return decode(graph, {
        nodes: source.nodes.map(n => {
            const d = decode(record, n.data ?? {});
            return { id: n.id, type: d.type ?? d.nodeType ?? n.type, label: d.label ?? n.label,
                position: n.position, description: d.description ?? n.description, data: d.config ?? n.config ?? d };
        }),
        edges: source.edges.map(e => ({ id: e.id, source: e.source, target: e.target, label: e.sourceHandle || e.label || null })),
    });
}

const secret = z.string().regex(/^\{\{\s*secrets\.[A-Za-z0-9_]+\s*\}\}$/);
const required = {
    manual: {}, webhook: {}, schedule: { cron: text },
    slack: { webhookUrl: secret, text }, discord: { webhookUrl: secret, text },
    resend: { apiKey: secret, to: z.string(), subject: text, text },
    http: { url: text, method: z.enum(["GET","HEAD","POST","PUT","PATCH","DELETE"]) },
    openai: { prompt: text }, json: { mapping: record },
    postgres: { connection: secret, query: text },
    if: { condition: text }, switch: { value: text, cases: text },
    delay: { duration_ms: z.number().int().nonnegative() },
};
const kinds = { manual:"trigger", webhook:"trigger", schedule:"trigger", slack:"chat", discord:"chat",
    resend:"email", http:"http", openai:"llm", json:"transform", postgres:"database",
    if:"condition", switch:"switch", delay:"delay" } as const;
const schemas = new Map(Object.entries(required).map(([key, shape]) => [key, z.object(shape)]));
const provider = z.enum(Object.keys(required) as (keyof typeof required)[]);
// Only credential fields may resolve saved values. Inspect actual strings before
// JSON serialization so whitespace inside a template cannot hide a reference.
function usesCredential(value: unknown): boolean {
    if (typeof value === "string") return /\{\{\s*\.*\s*secrets\s*(?:\.|\[|\}\})/.test(value);
    return !!value && typeof value === "object" && Object.values(value).some(usesCredential);
}

const credentialFields = new Map([
        ["slack","webhookUrl"], ["discord","webhookUrl"], ["resend","apiKey"],
        ["postgres","connection"], ["http","headers"],
]);
function validateCredentials(c: ReturnType<typeof flattenConfig>) {
    if (!usesCredential(c)) return;
    const field = credentialFields.get(c.provider);
    for (const [key,value] of Object.entries(c)) {
        requireRule(key === field || !usesCredential(value),
            "Keep saved credentials out of prompts and payloads. Use only the designated credential field or HTTP headers.");
    }
    if (c.provider === "http") {
        const authority = typeof c.url === "string" && /^https:\/\/([^/?#\\\s]+)(?:[/?#]|$)/i.exec(c.url)?.[1];
        requireRule(authority && !/[{}@]/.test(authority) && authorityIsFixed(c.url),
            "Credentialed HTTP requires a fixed HTTPS host. Never use a caller-supplied destination.");
    }
}

function validateStep(n: Step) {
    const c = flattenConfig(n.data);
    const p = decode(provider, c.provider);
    if (n.data.parameters !== undefined) {
        const parameters = decode(record, n.data.parameters);
        requireRule(!("provider" in parameters), "Nested provider");
    }
    if (p === "if") {
        try { evaluateCondition(c.condition, {}); }
        catch { throw new InvalidGraph("Invalid condition"); }
    }
    requireRule(n.data.provider === p, "Provider mismatch");
    const type = ["schedule","manual","webhook"].includes(p) ? "trigger" :
        ["if","switch","delay"].includes(p) ? "logic" : "action";
    requireRule(n.type === type && kindOf({ ...n, config: c }) === kinds[p], "Incompatible type or label for " + p);
    requireRule(schemas.get(p)?.safeParse(c).success, "Missing or invalid parameters for " + p);
    if (p === "schedule") requireRule(!checkCron(c.cron), "Invalid schedule");
    if (p === "switch") {
        const values = String(c.cases).split(/[,;\n]/);
        requireRule(parseCases(c.cases).length === values.length, "Invalid switch cases");
    }
}

function unique<T extends { id: string }>(items: T[]) {
    const map = new Map(items.map(item => [item.id, item]));
    requireRule(map.size === items.length, "Duplicate IDs");
    return map;
}

function validate(g: Graph, changed: Set<string>, priorGraph?: Graph, proposal = false) {
    const nodes = unique(g.nodes);
    const sources = new Map(g.nodes.map(n => [n.id, kindOf({ ...n, config: flattenConfig(n.data) })]));
    unique(g.edges);
    requireRule(JSON.stringify(g).length <= LIMITS.graphChars, "Graph too large");
    requireRule(g.nodes.some(n => n.type === "trigger"), "Missing trigger");
    const parents = new Map<string, string[]>();
    const labels = new Map<string, Set<string>>();
    const paths = new Set<string>();
    for (const e of g.edges) {
        requireRule(nodes.has(e.source) && nodes.has(e.target), "Missing endpoint");
        const key = JSON.stringify([e.source,e.target,e.label ?? null]);
        requireRule(!paths.has(key), "Duplicate connection");
        paths.add(key);
        parents.set(e.target, [...(parents.get(e.target) ?? []), e.source]);
        const out = labels.get(e.source) ?? new Set<string>();
        out.add(e.label ?? "");
        labels.set(e.source, out);
    }
    const routes = prepareRoutes(g.nodes.map(n => ({ ...n, config: flattenConfig(n.data) })),
        g.edges.map(e => ({ ...e, handle: e.label, branch: null })), sources);
    if (typeof routes === "string") throw new InvalidGraph(routes);
    const cache = new Map<string, Set<string>>();
    const visiting = new Set<string>();
    function ancestors(key: string): Set<string> {
        const known = cache.get(key);
        if (known) return known;
        requireRule(!visiting.has(key), "Cycle");
        visiting.add(key);
        const result = new Set<string>();
        for (const parent of parents.get(key) ?? []) {
            result.add(parent);
            for (const a of ancestors(parent)) result.add(a);
        }
        visiting.delete(key);
        cache.set(key, result);
        return result;
    }
    for (const n of g.nodes) {
        const prior = ancestors(n.id);
        requireRule(n.type === "trigger" ? !prior.size : prior.size, "Check trigger and disconnected steps");
        if (changed.has(n.id)) {
            requireRule(!["input", "secrets"].includes(n.id), "Reserved node ID");
            validateStep(n);
            // Only interactive chat may propose a new recovery policy for review.
            const before = priorGraph?.nodes.find(step => step.id === n.id);
            const oldConfig = flattenConfig(before?.data);
            const nextConfig = flattenConfig(n.data);
            if (nextConfig.maxRetries != null) {
                const count = nextConfig.maxRetries;
                requireRule(nextConfig.provider === "http" && [0,1,2].includes(count) &&
                    (!count || ["GET","HEAD"].includes(nextConfig.method)), "Use 0–2 retries on GET or HEAD only");
            }
            if (!proposal && nextConfig.provider === "http") {
                requireRule(nextConfig.onFailure !== "route" || oldConfig.onFailure === "route", "Error routing requires review");
                requireRule((nextConfig.maxRetries ?? 0) === (oldConfig.maxRetries ?? 0) &&
                    (!nextConfig.maxRetries || (oldConfig.provider === "http" && oldConfig.method === nextConfig.method &&
                        oldConfig.url === nextConfig.url)), "Do not enable retries or change a retry-enabled destination");
            }
        }
        const c = flattenConfig(n.data);
        validateCredentials(c);
        if (n.type !== "trigger") {
            const issue = outputIssue(c, sources, c.provider === "if" && typeof c.condition === "string" ? c.condition : undefined);
            if (issue) throw new InvalidGraph(issue);
        }
        const out = labels.get(n.id) ?? new Set<string>();
        const expected = c.provider === "if" ? ["true","false"] :
            c.provider === "switch" ? [...parseCases(c.cases),"default"] : null;
        if (expected) requireRule(expected.length === out.size && expected.every(k => out.has(k)), "Incomplete branch labels");
        else if (routes.has(n.id)) requireRule([...out].every(k => !k || k === "success" || k === "error"), "Unexpected HTTP branch");
        else if (changed.has(n.id) || n.type !== "logic") requireRule([...out].every(k => !k), "Unexpected branch");
        for (const match of JSON.stringify(c).matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)) {
            const key = match[1].split(/[.\[]/)[0];
            requireRule(key === "input" || key === "secrets" || prior.has(key), "Reference needs an upstream step");
        }
    }
    // A new or edited direct AI notification must deliver its output.
    // Do not alter unrelated existing chains or require a consumer for a terminal AI step.
    for (const edge of g.edges) {
        if (!changed.has(edge.source) && !changed.has(edge.target)) continue;
        if (nodes.get(edge.source)?.data.provider !== "openai") continue;
        const target = flattenConfig(nodes.get(edge.target)?.data);
        if (!["slack", "discord", "resend"].includes(target.provider)) continue;
        const body = [target.text, target.provider === "resend" ? target.subject : ""].join(" ");
        const bound = [...body.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)].some(m => m[1] === edge.source + ".text");
        requireRule(bound, "Use the upstream AI result {{<AI node ID>.text}} in the notification.");
    }
    return g;
}

const patch = z.object({
    message: meta.message,
    operations: z.array(z.discriminatedUnion("type", [
        z.object({ type: z.literal("add_node"), node }).strict(),
        z.object({ type: z.literal("remove_node"), nodeId: id }).strict(),
        z.object({ type: z.literal("replace_node"), nodeId: id, node }).strict(),
        z.object({ type: z.literal("update_node"), nodeId: id, changes: node.pick({ label:true, description:true, position:true, data:true }).partial().strict() }).strict(),
        z.object({ type: z.literal("connect"), edge }).strict(),
        z.object({ type: z.literal("disconnect"), edgeId: id }).strict(),
    ])).min(1).max(300),
}).strict();

export function applyResponse(raw: unknown, base?: Graph, prepareNew?: (g: Graph) => void, proposal = false): Graph {
    if (!base) {
        let g = decode(graph, raw);
        if (prepareNew) {
            prepareNew(g);
            g = decode(graph, g);
        }
        return validate(g, new Set(g.nodes.map(n => n.id)), undefined, proposal);
    }
    const edit = decode(patch, raw);
    const nodes = unique(base.nodes);
    const edges = unique(base.edges);
    const changed = new Set<string>();
    for (const op of edit.operations) {
        if (op.type === "connect") {
            requireRule(!edges.has(op.edge.id), "Edge already exists");
            edges.set(op.edge.id, op.edge);
        } else if (op.type === "disconnect") {
            requireRule(edges.delete(op.edgeId), "Unknown edge");
        } else if (op.type === "add_node") {
            requireRule(!nodes.has(op.node.id), "Node already exists");
            nodes.set(op.node.id, op.node);
            changed.add(op.node.id);
        } else {
            const current = nodes.get(op.nodeId);
            requireRule(current, "Unknown node");
            if (op.type === "remove_node") {
                nodes.delete(current.id);
                for (const [k,e] of edges) if (e.source === current.id || e.target === current.id) edges.delete(k);
            } else if (op.type === "replace_node") {
                requireRule(op.node.id === current.id, "Replacement must preserve ID");
                const position = op.node.position ?? current.position;
                nodes.set(current.id, position ? { ...op.node, position } : op.node);
            } else {
                requireRule(Object.keys(op.changes).length, "Empty update");
                if (op.changes.data) requireRule(op.changes.data.provider === current.data.provider, "Use replace_node when switching providers");
                nodes.set(current.id, { ...current, ...op.changes });
            }
            changed.add(current.id);
        }
    }
    return validate(decode(graph, { nodes: [...nodes.values()], edges: [...edges.values()], message: edit.message }), changed, base, proposal);
}

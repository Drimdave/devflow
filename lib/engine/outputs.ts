import { barePaths } from "./condition";
import type { NodeExecKind } from "./executors";

// Only the envelope is fixed. Inputs, transforms, response bodies and SQL rows
// belong to the workflow author. Include the simulated variants of each step.
const outputs: Partial<Record<NodeExecKind, readonly string[]>> = {
    http: ["error", "status", "ok", "body", "url", "truncated"],
    llm: ["text", "model"],
    database: ["rows", "rowCount", "truncated", "simulated"],
    delay: ["waitedMs"],
    condition: ["condition", "result"],
    switch: ["value", "matched"],
    chat: ["delivered", "status", "message", "wouldSend", "to"],
    email: ["sent", "id", "to", "subject", "wouldSend"],
};

export function outputIssue(config: unknown, sources: ReadonlyMap<string, NodeExecKind>, expression?: string): string | undefined {
    const pending = [config];
    if (expression) for (const path of barePaths(expression)) pending.push(`{{${path}}}`);
    while (pending.length) {
        const value = pending.pop();
        if (value && typeof value === "object") {
            for (const child of Object.values(value)) pending.push(child);
        }
        if (typeof value !== "string") continue;
        for (const token of value.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)) {
            const [id, field] = token[1].replace(/\[(\d+)\]/g, ".$1").split(".").map(s => s.trim()).filter(Boolean);
            if (!field || id === "input" || id === "secrets" || id === "payload") continue;
            const kind = sources.get(id);
            const allowed = kind && outputs[kind];
            if (!allowed || allowed.includes(field)) continue;
            const hint = kind === "http" && field === "statusCode"
                ? "Use status instead of statusCode."
                : `Available fields: ${allowed.join(", ")}.`;
            return `Unknown ${kind} output field on step ${id}. ${hint}`;
        }
    }
}

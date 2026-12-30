import { applyResponse, InvalidGraph, type Graph } from "./graph";
import { cleanAssistantMessage } from "../credential-hints";

// A clarification is not an invalid graph. It must neither retry nor install a new canvas.
export class Clarification extends Error {}
export class EmptyOutput extends InvalidGraph {}

// The SDK can report malformed JSON as HTTP 400 before returning any content.
function rejectedJson(error: unknown): boolean {
    const e = error as { status?: number; error?: { code?: string; error?: { code?: string } } };
    return e?.status === 400 && (e.error?.code ?? e.error?.error?.code) === "json_validate_failed";
}

export function clarifyTarget(request: string, base: Graph) {
    // Match the object of the edit, excluding the replacement and preservation instructions.
    const command = /\b(change|update|edit|replace|rename|delete|remove|move|modify|connect|swap)\b\s+([\s\S]+)/i.exec(request);
    if (!command) return;
    const target = command[2].split(/\s+(?:with|to|for|into|instead of|without|keep|preserve)\s+|[.;]\s+/i)[0];
    const aliases = {
        slack: "slack", discord: "discord", resend: "resend|email",
        http: "https?", openai: "openai|ai", postgres: "postgres(?:ql)?|database",
    };
    const words: string[] = target.toLowerCase().match(/[\w-]+/g) ?? [];
    for (const [provider, names] of Object.entries(aliases)) {
        const match = new RegExp("\\b(?:" + names + ")\\b", "i");
        if (!match.test(target)) continue;
        const options = base.nodes.filter(n => n.data.provider === provider);
        const plural = new RegExp("\\b(all|both|every)\\s+(?:(?:the|existing)\\s+)*(?:" + names + ")\\b", "i");
        if (options.length < 2 || plural.test(target)) continue;
        const explicit = options.filter(n => words.includes(n.id.toLowerCase()));
        if (explicit.length === 1) continue;
        const named = options.filter(n => n.label.toLowerCase() !== provider &&
            target.toLowerCase().includes(n.label.toLowerCase()));
        if (!explicit.length && named.length === 1) continue;
        const warning = /\b(loop|cycle|forever|back to the trigger)\b/i.test(request)
            ? "A loop back to a trigger is not allowed. " : "";
        const choices = options.slice(0, 6).map(n => n.label + " (" + n.id + ")").join(", ");
        throw new Clarification(warning + "Which " + provider + " step should change? " + choices + ". Repeat the change with the step ID.");
    }
}

export const editFormat = `
EDIT MODE. Return only JSON {"message":"short summary","operations":[...]}.
If the target is ambiguous or the requested change is impossible, return ONLY
{"type":"clarify","message":"Explain the constraint and ask a specific question."} without operations.
Propose the smallest necessary set of changes, never a full graph. Existing node data may be flattened.
Operations (use exactly these fields):
{"type":"add_node","node":<complete node>}
{"type":"remove_node","nodeId":"id"} also removes incident edges
{"type":"replace_node","nodeId":"id","node":<complete node with same id>}
{"type":"update_node","nodeId":"id","changes":<only changed label, description, position or complete data>}
{"type":"disconnect","edgeId":"id"}
{"type":"connect","edge":<complete edge>}
If several steps match, ask which one by label and ID. Explain any cycle separately.
To insert a step disconnect the old path first. Reconnect gaps after deletion. Preserve unrelated steps.
Do not change the provider via update_node. Use replace_node. Preserve branch labels.
All steps must be reachable from a trigger and no cycles are allowed.`;

export async function generateChecked(
    request: (feedback?: string) => Promise<string>,
    base?: Graph,
    demo = false,
    review?: (graph: Graph) => void,
    prepareNew?: (graph: Graph) => void,
    proposal = false,
): Promise<Graph> {
    let feedback: string | undefined;
    for (let attempt = 0; attempt < 2; attempt++) {
        let response: string;
        try {
            response = await request(feedback);
        } catch (error) {
            if (!rejectedJson(error)) throw error;
            feedback = "Invalid JSON. Return one JSON object with nested objects, never stringified nodes.";
            continue;
        }
        try {
            if (!response?.trim()) {
                feedback = "Empty response. Return a single complete JSON object.";
                continue;
            }
            const json = response.trim().replace(/^\x60{3}(?:json)?\s*([\s\S]*?)\s*\x60{3}$/i, "$1");
            const parsed = JSON.parse(json);
            if ((base || review) && parsed?.type === "clarify" && typeof parsed.message === "string" &&
                Object.keys(parsed).length === 2) {
                const question = cleanAssistantMessage(parsed.message);
                if (question) throw new Clarification(question);
            }
            const graph = applyResponse(parsed, base, prepareNew, proposal && !demo);
            if (demo && (graph.nodes.length < 3 || graph.nodes.length > 5 ||
                graph.nodes[0].type !== "trigger" || graph.nodes.filter(n => n.type === "trigger").length !== 1 ||
                graph.nodes.some(n => n.id.length > 40))) throw new InvalidGraph("Use 3-5 steps with one trigger first and short IDs");
            review?.(graph);
            graph.message = graph.message ? cleanAssistantMessage(graph.message) : undefined;
            return graph;
        } catch (err) {
            if (!(err instanceof InvalidGraph || err instanceof SyntaxError)) throw err;
            feedback = err instanceof InvalidGraph ? err.message : "Invalid JSON";
        }
    }
    if (feedback?.startsWith("Empty response")) throw new EmptyOutput("The assistant returned no content. Your canvas is unchanged. Try a shorter request.");
    throw new InvalidGraph("Could not validate the proposed workflow. Your canvas is unchanged.");
}

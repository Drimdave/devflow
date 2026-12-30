import { placeNewSteps } from "./layout";
import { completeStatusAlert, explainStatusLimits } from "./alerts";
import { isDeepStrictEqual } from "node:util";
import { MIN_SCHEDULE_MINUTES } from "../schedule";
import { Clarification, clarifyTarget, generateChecked } from "./generate";
import { InvalidGraph, type Graph } from "./graph";
import { flattenConfig } from "../engine/switch";

// Keep benchmark prompts frozen. Only the interactive assistant gets these rules.
export const assistantRules = `
Interactive mode: these clarification rules override draft placeholders and the normal response format when required information is missing.
- Scheduled runs must be at least ${MIN_SCHEDULE_MINUTES} minutes apart. Ask before changing an interval.
- Keep existing IDs, positions, configurations and unrelated branches. For a delay insertion, only split the original edge. Never move the downstream step.
- Place new steps in free space. If the next step occupies the intended slot, offset the new step horizontally by 330 pixels.
- Every if requires both true and false edges even for one-sided alerts. For the inactive path, use a terminal json step mapping { "alertSent": false } with no external action. Never invent a missing business action.
- Default HTTP failures stop before downstream conditions. Never promise delivery. Only on explicit request, propose parameters.onFailure "route" with exactly one outgoing edge labelled "error" to a dedicated handler with no other input. Leave successful edges unlabelled or label "success". Keep unrelated paths. Ask which handler if unclear.
- Only if requested, propose HTTP parameters.maxRetries 1 or 2 for GET or HEAD. Zero disables retries. Never retry writes. Ask for the count if missing. Never claim approval or execution.
- For unsupported native apps explain what is missing and which webhook, OAuth or API credentials an alternative requires. Ask before substituting another service.
- Keep credentials out of AI prompts. Never send them to a caller-controlled host. Explain each unsafe request separately.
- Ask for missing recipients or other essential details. Never invent them. When clarification is necessary return only {"type":"clarify","message":"one specific question"}.
`;

// Narrow shortcuts only. Graph validation still checks every generated proposal.
export function preflight(text: string, base?: Graph) {
    const intervals = /\bevery\s+(?:(\d+(?:\.\d+)?|one|two|three|four)\s*)?(minutes?|mins?|seconds?|secs?)\b/gi;
    for (const interval of text.matchAll(intervals)) {
        // Ignore a superseded cadence, but check the replacement independently.
        const prefix = text.slice(0, interval.index);
        if (/\b(?:never|avoid|instead of|not|don['’]t|from)\s+(?:(?:poll|check|ping|fetch|send)(?:ing)?\s+|(?:run|running|schedule|scheduling)\s+)?$/i.test(prefix)) continue;
        const amount = interval[1]?.toLowerCase() ?? "1";
        const count = ["", "one", "two", "three", "four"].indexOf(amount);
        const minutes = (count > 0 ? count : Number(amount)) / (/^s/i.test(interval[2]) ? 60 : 1);
        if (minutes < MIN_SCHEDULE_MINUTES)
            throw new Clarification(`The minimum schedule interval is ${MIN_SCHEDULE_MINUTES} minutes. Would you like to run every ${MIN_SCHEDULE_MINUTES} minutes instead?`);
    }
    const secret = /\{\{\s*secrets\./i.test(text);
    const prompt = /\b(?:pass|put|include|insert|send)\b[^.!?\n]*?\{\{\s*secrets\.[^}]+\}\}[^.!?\n]{0,60}\bprompt\b/i.test(text);
    // An email recipient and a templated URL path are not HTTP authorities.
    // The graph validator independently enforces fixed HTTPS hosts on every credentialed request.
    const dynamicAuthority = /https?:\/\/[^/?#\s]*\{\{\s*input\./i.test(text);
    const directTarget = /\b(?:post|send|call|request)\s+([^!?;\n]{0,100}?)\bto\s+\{\{\s*input\./gi;
    const dynamicDestination = [...text.matchAll(directTarget)].some(([,object]) =>
        !/\b(?:e-?mail|message|notification)\b/i.test(object) || /\b(?:secret|credential|token|authorization)\b/i.test(object));
    const host = secret && (dynamicAuthority || dynamicDestination);
    if (prompt || host)
        throw new Clarification("Keep secrets out of AI prompts and never send credentials to a caller-controlled host. Can you use a fixed HTTPS endpoint and a saved credential in the authentication header?");
    if (base) clarifyTarget(text, base);
    const apps = ["Gmail", "Google Sheets", "Notion", "Airtable", "Jira"].filter(app => new RegExp("\\b" + app + "\\b", "i").test(text));
    if (apps.length && /\b(native(?:ly)?|built-in|watch (?:my )?gmail|poll gmail)\b/i.test(text)
        && !/\b(?:instead of|without|replace|remove|delete)\b/i.test(text))
        throw new Clarification(`No native integration for ${apps.join(", ")}. Would you like to use an external webhook or HTTP API with OAuth or an API key?`);
    if (!base && /\b(?:email|send (?:an? )?email to) (?:my|our) (?:manager|boss|team)\b/i.test(text)
        && !/@|\{\{|\b(?:input|field|recipient column)\b/i.test(text))
        throw new Clarification("Which recipient email address or input field should I use? Save credentials in Settings, outside chat.");
}

function protectEdit(text: string, before: Graph, after: Graph) {
    const layout = /\b(?:rearrange|reposition|reorganize|move|align|change the layout)\b/i.test(text) &&
        !/\b(?:never|do not|don't)\s+(?:move|rearrange|reposition|align)\b/i.test(text);
    const insert = /\b(?:wait|pause|delay)\b/i.test(text) && /\b(?:before|after|between|insert|add)\b/i.test(text) && !/\b(?:change|update|replace|rename|remove|delete|edit|move)\b/i.test(text);
    const current = new Map(after.nodes.map(n => [n.id,n]));
    for (const old of before.nodes) {
        const next = current.get(old.id);
        if (!next) {
            if (insert) throw new InvalidGraph("A delay insertion must keep every existing step.");
            continue;
        }
        if (insert || !layout) {
            if (old.position) next.position = old.position;
            else delete next.position;
        }
        if (insert && !isDeepStrictEqual(old, next))
            throw new InvalidGraph("Insert the delay without modifying any existing step.");
    }
    if (!insert) return;
    const added = after.nodes.filter(n => !before.nodes.some(old => old.id === n.id));
    const removed = before.edges.filter(e => !after.edges.some(a => isDeepStrictEqual(a,e)));
    const delay = added[0], edge = removed[0];
    if (added.length !== 1 || delay.data.provider !== "delay" || removed.length !== 1 ||
        after.edges.length !== before.edges.length + 1 ||
        !after.edges.some(e => e.source === edge.source && e.target === delay.id && (e.label ?? null) === (edge.label ?? null)) ||
        !after.edges.some(e => e.source === delay.id && e.target === edge.target && !e.label))
        throw new InvalidGraph("Split exactly one edge through the delay and retain its branch label.");
}

export async function assist(text: string, request: (feedback?: string) => Promise<string>, base?: Graph, demo = false) {
    preflight(text, base);
    return generateChecked(request, base, demo, graph => {
        if (base) protectEdit(text, base, graph);
        const retryRequest = /\b(?:retry|retries|reattempt|try again)\b/i.test(text) &&
            !/\b(?:no|never|without|avoid|disable|remove|stop|do not|don['’]t)\b[^.!?\n]{0,40}\b(?:retry|retries|retrying|try again)\b/i.test(text);
        const counts = new Set([...text.matchAll(/\b(?:retry|reattempt|try again)\b[^.!?\n]{0,55}?\b(once|twice|one|two|three|\d+)\b(?: times?)?|\b(one|two|three|\d+)\s+(?:retries|retry|reattempts?)\b/gi)]
            .map(m => (m[1] ?? m[2]).toLowerCase())
            .map(n => ["once","one"].includes(n) ? 1 : ["twice","two"].includes(n) ? 2 : Number(n)));
        const routeRequest = /\b(?:fail(?:s|ed|ure|ures)?|errors?|outage|fallback|onFailure|timeouts?|5xx|4xx)\b/i.test(text) &&
            !/\b(?:never|without|avoid|do not|don['’]t)\b[^.!?\n]{0,40}\b(?:alert|route|notify|send|handler)\b/i.test(text);
        for (const step of graph.nodes) {
            const c = flattenConfig(step.data);
            if (c.provider !== "http") continue;
            const old = flattenConfig(base?.nodes.find(n => n.id === step.id)?.data);
            const changed = old.url !== c.url || old.method !== c.method;
            if (c.maxRetries && (changed || old.maxRetries !== c.maxRetries) && !retryRequest)
                throw new Clarification("Should this GET or HEAD request retry once or twice? Retries are off by default.");
            if (c.maxRetries && (changed || old.maxRetries !== c.maxRetries) &&
                (counts.size !== 1 || !counts.has(c.maxRetries)))
                throw new Clarification("Please specify one or two retries for this request. I could not match the proposed count.");
            if (c.onFailure === "route" && (changed || old.onFailure !== "route") && !routeRequest)
                throw new Clarification("Should this HTTP request stop on failure or use a dedicated error branch?");
        }
        for (const node of graph.nodes) {
            const config = flattenConfig(node.data);
            if (config.provider === "resend" && !String(config.to ?? "").trim() &&
                !base?.nodes.some(n => n.id === node.id && n.data.provider === "resend" && !flattenConfig(n.data).to))
                throw new Clarification("Which email address or input field should receive the message?");
        }
        placeNewSteps(graph, base);
        explainStatusLimits(graph);
    }, graph => completeStatusAlert(text, graph), !demo);
}

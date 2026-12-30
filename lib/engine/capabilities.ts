// Shared by the browser and runtime. Keep this module free of server dependencies.
import { isSwitchNode } from "./switch";
import { triggerKindOf } from "./triggers";
import type { EngineNode } from "./types";

export type NodeExecKind = "trigger" | "delay" | "condition" | "http" | "llm" | "chat" | "email" | "switch" | "database" | "transform" | "simulated";

/** Read a setting from the node's config, or from config.parameters (the shape the AI generates). */
export function setting(node: EngineNode, key: string): any {
    const c = node.config ?? {};
    return c[key] ?? (c.parameters && typeof c.parameters === "object" ? c.parameters[key] : undefined);
}

const text = (v: unknown) => (typeof v === "string" ? v : v === undefined || v === null ? "" : JSON.stringify(v));

/** Decide which real behaviour (if any) a node has, from its type, provider, label and settings. */
export function kindOf(node: EngineNode): NodeExecKind {
    const provider = text(node.config?.provider ?? node.config?.platform).toLowerCase();
    const label = node.label.toLowerCase();
    const both = `${provider} ${label}`;

    if (node.type === "trigger") return "trigger";
    if (node.config?.previewOnly === true) return "simulated";
    if (/\b(delay|wait|sleep)\b/.test(both) && (node.type === "logic" || setting(node, "duration_ms") !== undefined || setting(node, "duration") !== undefined)) return "delay";
    if (node.type === "logic") return isSwitchNode(node.label, node.config) ? "switch" : "condition";
    if (provider === "http") return "http";
    if (/^(sheets|github|gmail|notion|stripe|mongo|mongodb|mysql|rss|wordpress|supabase|sendgrid|mailgun|ses|postmark|smtp|typeform)$/.test(provider)) return "simulated";
    if (provider === "json") return "transform";
    if (/^(openai|ai|llm|anthropic|groq)$/.test(provider)) return "llm";
    if (/^(slack|discord|teams)$/.test(provider)) return "chat";
    if (/^(resend|email)$/.test(provider)) return "email";
    if (/^(postgres|postgresql|pg|neon|database|sql)$/.test(provider)) return "database";
    if (setting(node, "url") !== undefined) return "http";
    if (/^(send )?e-?mails?\b/.test(label)) return "email";
    if (/\b(database|sql)\b/.test(label)) return "database";
    if (/\b(ai prompt|summari[sz]e|classif|generate|draft)\b|with ai\b/.test(label)) return "llm";
    if (/\b(json|transform|set|map|reshape)\b/.test(both)) return "transform";
    return "simulated";
}

export function sampleTrigger(node: EngineNode) {
    if (node.type !== "trigger") return false;
    if (node.config?.previewOnly === true) return true;
    return triggerKindOf(node) === "other" &&
        !!(setting(node, "provider") || setting(node, "source") || setting(node, "formId") !== undefined);
}

export function capability(node: EngineNode) {
    const kind = kindOf(node);
    const field = (...keys: string[]) => keys.some(k => text(setting(node, k)).trim());
    if (kind === "simulated" || sampleTrigger(node)) return "simulated";
    if ((kind === "http" && !field("url")) ||
        (kind === "chat" && !field("webhookUrl","webhook_url","webhook","url")) ||
        (kind === "email" && (!field("apiKey","api_key") || !field("to"))) ||
        (kind === "database" && (!field("connection","connectionString") || !field("query","sql"))))
        return "setup";
    // References still require runtime validation against the current user's vault.
    return "supported";
}

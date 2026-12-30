import type { Graph } from "./graph";
import { flattenConfig } from "../engine/switch";

// Only complete a new, single-action status alert. Never infer a missing
// business action, modify an existing workflow, or guess at a switch case.
export function completeStatusAlert(text: string, g: Graph) {
    const alert = /\b(?:alert|notify|message)\s+(?:on\s+|via\s+)?(slack|discord)\s+if\s+(?:the\s+)?(?:http\s+)?status(?:\s+code)?\s*(?:!=|is not)\s*200[.!?]?\s*$/i.exec(text);
    if (!alert || g.nodes.length !== 4 || g.edges.length !== 3 ||
        /\b(?:else|otherwise|success|also|false branch)\b/i.test(text)) return;
    const find = (provider: string) => g.nodes.find(n => n.data.provider === provider);
    const start = find("schedule"), http = find("http"), check = find("if");
    const notify = find(alert[1].toLowerCase());
    if (!start || !http || !check || !notify || flattenConfig(http.data).method !== "GET") return;
    const condition = flattenConfig(check.data).condition;
    if (typeof condition !== "string" || condition.replace(/\s/g, "") !== "{{" + http.id + ".status}}!=200") return;
    const linked = (source: string, target: string, label: string | null = null) =>
        g.edges.some(e => e.source === source && e.target === target && (e.label ?? null) === label);
    if (!linked(start.id,http.id) || !linked(http.id,check.id) || !linked(check.id,notify.id,"true")) return;

    const ids = new Set([...g.nodes,...g.edges].map(item => item.id));
    let id = "no_alert";
    while (ids.has(id) || ids.has(id + "_edge")) id += "_";
    g.nodes.push({ id, type: "action", label: "No alert", data: {
        provider: "json", parameters: { mapping: { status: "{{" + http.id + ".status}}" } }
    }, position: { x: (notify.position?.x ?? 250) + 330, y: notify.position?.y ?? 650 } });
    g.edges.push({ id: id + "_edge", source: check.id, target: id, label: "false" });
}

export function explainStatusLimits(g: Graph) {
    const statusCheck = g.nodes.some(n => {
        if (n.data.provider !== "if") return false;
        const condition = String(flattenConfig(n.data).condition);
        return g.nodes.some(h => h.data.provider === "http" && flattenConfig(h.data).onFailure !== "route" &&
            condition.replace(/\s/g, "").includes("{{" + h.id + ".status}}"));
    });
    if (statusCheck) {
        const notice = "HTTP 4xx, 5xx and network errors stop the run before the status check. Downstream alerts cannot report those failures.";
        if (g.message?.startsWith(notice)) return;
        g.message = notice + (g.message ? " " + g.message : "");
    }
}

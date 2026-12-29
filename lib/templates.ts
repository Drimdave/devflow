import { editorPositions, type DemoGraph, type DemoKind } from "./demo-graph";

// ONE list of templates, used everywhere: the landing page demo and use-case cards, the
// dashboard, and the editor's template panel. Each template carries its real graph, so a
// preview is exactly what you get, and "Use template" can load it instantly with no AI call.

export type TemplateCategory = "Sales" | "Engineering" | "Support" | "Finance" | "Marketing" | "Data" | "Productivity";

export interface Template {
    id: string;
    name: string;
    category: TemplateCategory;
    description: string;
    /** One plain-English sentence: shown in the demo prompt box and as the "describe it" example. */
    prompt: string;
    graph: DemoGraph;
    /** Show on the dashboard. */
    featured?: boolean;
    previewOnly?: boolean;
    setup?: string;
    settings?: Record<string, Record<string, unknown>>;
    /** Show on the landing page as "<role> can <title>". */
    landing?: { role: string; title: string };
}

type N = [id: string, type: DemoKind, label: string, description: string, provider?: string];
type E = [source: string, target: string, label?: string];

function graph(title: string, nodes: N[], edges: E[]): DemoGraph {
    return {
        title,
        nodes: nodes.map(([id, type, label, description, provider]) => ({ id, type, label, description, provider })),
        edges: edges.map(([source, target, label]) => ({ source, target, label })),
    };
}

export const TEMPLATES: Template[] = [
    {
        id: "lead-intake-summary", name: "AI lead qualification", category: "Sales", featured: true,
        description: "Summarise a lead with Groq and notify sales for companies with 500 or more employees.",
        prompt: "Summarise incoming leads and send enterprise briefs to Slack",
        landing: { role: "Sales", title: "Qualify new leads" },
        setup: "Groq required. Enterprise leads also need SLACK_WEBHOOK.",
        graph: graph("AI lead qualification", [
            ["n1","trigger","New lead","Webhook with company and employee count","webhook"],
            ["n2","action","Normalise lead","Keep only company and headcount","json"],
            ["n3","action","Write brief","Groq · summarise the company","openai"],
            ["n4","logic","Enterprise?","{{n2.employees}} >= 500","if"],
            ["n5","action","Notify sales","Send the brief to Slack","slack"],
            ["n6","action","Self-service brief","Return the summary","json"],
        ], [["n1","n2"],["n2","n3"],["n3","n4"],["n4","n5","true"],["n4","n6","false"]]),
        settings: {
            n2: { mapping: { company: "{{input.company}}", employees: "{{input.employees}}" } },
            n3: { prompt: "Write a one-sentence sales brief using only these facts. Company: {{n2.company}}. Headcount: {{n2.employees}}." },
            n5: { webhookUrl: "{{secrets.SLACK_WEBHOOK}}", text: "{{n3.text}}" },
            n6: { mapping: { segment: "self-service", brief: "{{n3.text}}" } },
        },
    },
    {
        id: "ticket-router", name: "Support ticket router", category: "Support", featured: true,
        description: "Route tickets by priority. Try a normal ticket locally without credentials.",
        prompt: "Route urgent tickets to Discord and sort other tickets into queues",
        landing: { role: "Support", title: "Route incoming tickets" },
        setup: "Local sample ready. Urgent tickets need DISCORD_WEBHOOK.",
        graph: graph("Support ticket router", [
            ["n1","trigger","New ticket","Webhook with subject and priority","webhook"],
            ["n2","logic","Switch priority","Urgent, normal or other","switch"],
            ["n3","action","Page support","Notify Discord","discord"],
            ["n4","action","Standard queue","Normal priority","json"],
            ["n5","action","Review queue","Unknown priority","json"],
        ], [["n1","n2"],["n2","n3","urgent"],["n2","n4","normal"],["n2","n5","default"]]),
        settings: {
            n2: { cases: "urgent, normal", value: "{{input.priority}}" },
            n3: { webhookUrl: "{{secrets.DISCORD_WEBHOOK}}", text: "Urgent: {{input.subject}}" },
            n4: { mapping: { queue: "standard", subject: "{{input.subject}}" } },
            n5: { mapping: { queue: "review", subject: "{{input.subject}}" } },
        },
    },
    {
        id: "endpoint-health-check", name: "Endpoint health monitor", category: "Engineering", featured: true,
        description: "Check an endpoint every five minutes, retry once on transient failures and report the outcome.",
        prompt: "Check an API every five minutes and route failures to an outage report",
        landing: { role: "Engineering", title: "Monitor an endpoint" },
        setup: "Enter your own endpoint URL before running. No default network destination.",
        graph: graph("Endpoint health monitor", [
            ["n1","trigger","Every five minutes","Schedule · */5 * * * *","schedule"],
            ["n2","action","Check endpoint","HTTP GET · one retry","http"],
            ["n3","action","Health report","Return the HTTP status","json"],
            ["n4","action","Outage report","Return the failure code","json"],
        ], [["n1","n2"],["n2","n3","success"],["n2","n4","error"]]),
        settings: {
            n2: { method: "GET", url: "", maxRetries: 1, onFailure: "route" },
            n3: { mapping: { healthy: true, status: "{{n2.status}}" } },
            n4: { mapping: { healthy: false, reason: "{{n2.error.code}}" } },
        },
    },
    {
        id: "refund-triage", name: "Refund triage", category: "Finance", featured: true,
        description: "Send requests of $100 or more to finance. Acknowledge smaller requests by email.",
        prompt: "Route refunds of at least $100 to Slack and email a receipt for smaller amounts",
        landing: { role: "Finance", title: "Triage refund requests" },
        setup: "SLACK_WEBHOOK for $100 or more. RESEND_API_KEY and a recipient below $100.",
        graph: graph("Refund triage", [
            ["n1","trigger","Refund requested","Webhook with amount and email","webhook"],
            ["n2","logic","Needs review?","{{input.amount}} >= 100","if"],
            ["n3","action","Request review","Notify finance on Slack","slack"],
            ["n4","action","Acknowledge request","Send a receipt with Resend","resend"],
        ], [["n1","n2"],["n2","n3","true"],["n2","n4","false"]]),
        settings: {
            n3: { webhookUrl: "{{secrets.SLACK_WEBHOOK}}", text: "Review refund of USD {{input.amount}}" },
            n4: { subject: "Refund request received", text: "We received your request for USD {{input.amount}}." },
        },
    },
    {
        id: "issue-alerts",
        name: "Issue alerts",
        category: "Engineering",
        previewOnly: true,
        description: "Preview only. Post new GitHub issues to Slack, and log the non-bugs to a backlog sheet.",
        prompt: "Post new GitHub issues to Slack",
        graph: graph("Issue alerts", [
            ["n1", "trigger", "New issue", "GitHub · issues.opened", "github"],
            ["n2", "logic", "Labeled bug?", "labels contains bug"],
            ["n3", "action", "Alert #bugs", "Slack · @oncall", "slack"],
            ["n4", "data", "Log to backlog", "Google Sheets", "sheets"],
        ], [["n1", "n2"], ["n2", "n3", "true"], ["n2", "n4", "false"]]),
    },
    {
        id: "morning-digest",
        name: "Morning digest",
        category: "Productivity",
        previewOnly: true,
        description: "Preview only. Every morning, summarize your unread email with AI and DM yourself the highlights.",
        prompt: "Summarize my emails with AI every morning",
        graph: graph("Morning digest", [
            ["n1", "trigger", "Every day, 8am", "Schedule · 0 8 * * *", "schedule"],
            ["n2", "action", "Fetch unread mail", "Gmail · inbox", "gmail"],
            ["n3", "action", "Summarize with AI", "Top 5 action items", "openai"],
            ["n4", "action", "Send digest", "Slack · DM to me", "slack"],
        ], [["n1", "n2"], ["n2", "n3"], ["n3", "n4"]]),
    },
    {
        id: "sheet-sync",
        name: "Postgres to Sheets",
        category: "Data",
        previewOnly: true,
        description: "Preview only. Hourly, copy new database rows into a Google Sheet and post the count to Slack.",
        prompt: "Every hour, copy new Postgres rows into a Google Sheet and post a count to Slack",
        graph: graph("Postgres to Sheets", [
            ["n1", "trigger", "Every hour", "Schedule · 0 * * * *", "schedule"],
            ["n2", "data", "Query new rows", "Postgres · since last run", "postgres"],
            ["n3", "data", "Append to sheet", "Google Sheets", "sheets"],
            ["n4", "action", "Post the count", "Slack · #data", "slack"],
        ], [["n1", "n2"], ["n2", "n3"], ["n3", "n4"]]),
    },
    {
        id: "database-sync",
        name: "Database sync",
        category: "Data",
        previewOnly: true,
        description: "Preview only. Keep a destination database in step with a source on a schedule.",
        prompt: "Every hour, sync updated records from PostgreSQL into MongoDB",
        graph: graph("Database sync", [
            ["n1", "trigger", "Every hour", "Schedule · 0 * * * *", "schedule"],
            ["n2", "data", "Query source", "PostgreSQL · updated_at", "postgres"],
            ["n3", "action", "Transform", "Map to new schema", "json"],
            ["n4", "data", "Upsert records", "MongoDB · destination", "mongo"],
        ], [["n1", "n2"], ["n2", "n3"], ["n3", "n4"]]),
    },
    {
        id: "content-pipeline",
        name: "Content pipeline",
        category: "Marketing",
        previewOnly: true,
        description: "Preview only. Pull trending topics, draft a post with AI, review it, then publish.",
        prompt: "Fetch trending topics from an RSS feed, draft a blog post with AI, review it, and publish to WordPress",
        graph: graph("Content pipeline", [
            ["n1", "trigger", "Run manually", "Manual trigger", "manual"],
            ["n2", "action", "Fetch topics", "RSS feed", "rss"],
            ["n3", "action", "Draft post", "AI · blog draft", "openai"],
            ["n4", "logic", "Passes review?", "quality > 7"],
            ["n5", "action", "Publish", "WordPress", "wordpress"],
        ], [["n1", "n2"], ["n2", "n3"], ["n3", "n4"], ["n4", "n5", "true"]]),
    },
];

export function getTemplate(id: string): Template | undefined {
    return TEMPLATES.find((t) => t.id === id);
}

/** Match typed text to a template by its prompt, ignoring case and spacing. */
export function findTemplateByPrompt(text: string): Template | undefined {
    const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
    return TEMPLATES.find((t) => norm(t.prompt) === norm(text));
}

/** Test payloads so a template runs meaningfully the moment it's opened (the trigger's "sample"). */
const SAMPLES: Record<string, Record<string, unknown>> = {
    "lead-intake-summary": { company: "Example Company", employees: 42 },
    "ticket-router": { subject: "Update my invoice", priority: "normal" },
    "refund-triage": { amount: 100, email: "customer@example.org" },
    "issue-alerts": { title: "Login button misaligned", labels: "bug,ui", url: "https://github.com/acme/app/issues/42" },
    "content-pipeline": { topic: "AI workflow automation", quality: 8 },
};

/** The flat node/edge shape the editor canvas loads, with proper positions. */
export function toEditorWorkflow(template: Template) {
    const pos = editorPositions(template.graph);
    return {
        nodes: template.graph.nodes.map((n) => ({
            id: n.id,
            type: n.type,
            label: n.label,
            description: n.description,
            position: pos.get(n.id) ?? { x: 350, y: 0 },
            config: {
                ...(n.provider ? { provider: n.provider } : {}),
                ...(n.type === "logic" && n.provider !== "switch" && n.description ? { condition: n.description } : {}),
                ...(n.type === "trigger" && SAMPLES[template.id] ? { sample: JSON.stringify(SAMPLES[template.id]) } : {}),
                ...(n.provider === "schedule" ? { cron: n.description.match(/·\s*([\d*\/,\- ]+)$/)?.[1]?.trim() ?? "0 * * * *" } : {}),
                ...(n.provider === "openai" && n.description ? { prompt: n.description } : {}),
                ...(template.previewOnly ? { previewOnly: true } : {}),
                ...(n.provider === "resend"
                    ? { provider: "resend", apiKey: "{{secrets.RESEND_API_KEY}}", to: "{{input.email}}", subject: n.label, text: n.description || n.label }
                    : {}),
                ...template.settings?.[n.id],
            },
        })),
        edges: template.graph.edges.map((e, i) => ({
            id: `e${i + 1}`,
            source: e.source,
            target: e.target,
            label: e.label ?? null,
        })),
    };
}

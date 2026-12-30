import { Clarification, EmptyOutput } from "@/lib/ai/generate";
import { fromCanvas, InvalidGraph } from "@/lib/ai/graph";
import { NextRequest, NextResponse } from "next/server";
import { workspaceSession } from "@/lib/workspace-session";
import { headers } from "next/headers";
import { httpReview } from "@/lib/ai/http-review";
import { generateWorkflowJSON } from "@/lib/workflow-ai";
import { rateLimit } from "@/lib/limits";
import { readJson } from "@/lib/validate";
import { sql } from "@/lib/db";
import { missingCredentials, credentialHint } from "@/lib/credential-hints";

const MAX_MESSAGE_CHARS = 2000;
const MAX_CONTEXT_CHARS = 300_000; // the current workflow sent along for edits
const MAX_CONTEXT_NODES = 200;

export async function POST(request: NextRequest) {
    try {
        const reqHeaders = await headers();
        const session = await workspaceSession(reqHeaders);
        if (!session) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }

        // Each call spends model credits, so cap how fast one account can go
        const perMinute = await rateLimit(`chat:min:${session.user.id}`, 12, 60_000);
        const perHour = await rateLimit(`chat:hour:${session.user.id}`, 120, 60 * 60_000);
        if (!perMinute.ok || !perHour.ok) {
            const wait = Math.max(perMinute.retryAfterSec, perHour.retryAfterSec);
            return NextResponse.json({ error: `You're going a bit fast. Try again in ${wait}s.` }, { status: 429, headers: { "Retry-After": String(wait) } });
        }

        const body = await readJson(request, MAX_CONTEXT_CHARS + MAX_MESSAGE_CHARS + 1000);
        if (!body.ok) return NextResponse.json({ error: body.error }, { status: body.status });
        const { message, currentWorkflow } = body.value as { message?: unknown; currentWorkflow?: { nodes?: unknown; edges?: unknown } };

        if (!message || typeof message !== "string" || !message.trim()) {
            return NextResponse.json(
                { error: "Message is required" },
                { status: 400 }
            );
        }
        if (message.length > MAX_MESSAGE_CHARS) {
            return NextResponse.json({ error: `Keep your message under ${MAX_MESSAGE_CHARS} characters.` }, { status: 400 });
        }
        if (currentWorkflow !== undefined && currentWorkflow !== null) {
            if (!Array.isArray(currentWorkflow.nodes) || !Array.isArray(currentWorkflow.edges)) {
                return NextResponse.json({ error: "The workflow sent with this message isn't valid." }, { status: 400 });
            }
            if (currentWorkflow.nodes.length > MAX_CONTEXT_NODES || JSON.stringify(currentWorkflow).length > MAX_CONTEXT_CHARS) {
                return NextResponse.json({ error: "This workflow is too large to edit with chat." }, { status: 413 });
            }
        }

        const base = Array.isArray(currentWorkflow?.nodes) && currentWorkflow.nodes.length ? fromCanvas(currentWorkflow) : undefined;
        const userPrompt = base
            ? JSON.stringify({ currentWorkflow: base, request: message })
            : message;
        const workflow = await generateWorkflowJSON(userPrompt, { base, request: message });

        // Tell the user what the workflow still needs: credentials it references that this account hasn't saved
        const saved = await sql`SELECT name FROM credentials WHERE user_id = ${session.user.id}`;
        const needs = missingCredentials(workflow, saved.map(r => String(r.name))).map((name) => ({ name, hint: credentialHint(name) }));
        const { message: note, ...graph } = workflow;

        const changes = httpReview(base, graph);
        // Older clients must never treat a pending proposal as an approved workflow.
        return NextResponse.json({
            ...(changes.length ? { proposal: graph } : { workflow: graph }),
            httpReview: changes,
            note: note ?? null,
            needsCredentials: needs,
        });
    } catch (error) {
        if (error instanceof Clarification) {
            return NextResponse.json({ clarification: error.message + " Please repeat your request with that detail." });
        }
        if (error instanceof InvalidGraph) {
            return NextResponse.json({ error: error instanceof EmptyOutput ? error.message : "Could not validate the workflow. Your canvas is unchanged. Try a smaller edit." }, { status: 422 });
        }

        // Never pass upstream error text to the browser: it can name the provider, the model and our limits
        const status = error && typeof error === "object" && "status" in error && typeof error.status === "number"
            ? error.status : 0;
        console.error("Workflow generation failed", status);
        if (status === 429 || status >= 500) return NextResponse.json({ error: "The AI is busy right now. Please try again in a moment." }, { status: 503 });
        if (status === 413 || status === 400) return NextResponse.json({ error: "That request was too large or couldn't be understood. Try a shorter description." }, { status: 400 });
        return NextResponse.json({ error: "Couldn't generate that workflow. Please try again." }, { status: 500 });
    }
}

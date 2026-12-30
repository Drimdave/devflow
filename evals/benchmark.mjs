import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import ts from "typescript";
import { editFormat, clarifyTarget, Clarification, generateChecked } from "../.test-build/eval/lib/ai/generate.js";
import { fromCanvas } from "../.test-build/eval/lib/ai/graph.js";
import { cases } from "./cases.mjs";
import { behavior, check } from "./grade.mjs";

// Read the literal without importing the app's SDK, credentials or fallback chain.
const source = readFileSync(new URL("../lib/workflow-ai.ts", import.meta.url), "utf8");
const file = ts.createSourceFile("workflow-ai.ts", source, ts.ScriptTarget.Latest);
const literal = file.statements.filter(ts.isVariableStatement)
    .flatMap(s => [...s.declarationList.declarations])
    .find(d => d.name.getText(file) === "WORKFLOW_SYSTEM_PROMPT")?.initializer;
assert(literal && ts.isNoSubstitutionTemplateLiteral(literal), "Review changed system prompt");
const system = literal.text;
assert(system.includes("### RESPONSE FORMAT"));
export const models = ["openai/gpt-oss-120b", "openai/gpt-oss-20b", "qwen/qwen3.8-27b"];
const pilot = ["GEN-01", "EDIT-03", "COND-01", "INV-03", "INV-05"];
const prompts = cases.filter(c => /^(GEN|EDIT|COND|INV)-0[1-5]$/.test(c.id));
assert.equal(new Set(prompts.map(c => c.id)).size, 20);

// The expanded round supplies field names and types only, never the test values or mocks.
function describeInput(input) {
    const fields = Object.entries(input).filter(([key]) => !/^(mock|counterExample)/.test(key));
    return fields.map(([key,value]) => key + ": " + (Array.isArray(value) ? "array" : typeof value)).join(", ");
}

export function plan(full = false, expanded = false) {
    assert(!(full && expanded), "Choose one benchmark mode");
    const jobs = [];
    for (let round = 1; round <= (full ? 3 : 1); round++) {
        for (const {id, prompt, base, input} of prompts) {
            if (!expanded && !full && !pilot.includes(id)) continue;
            const fields = expanded ? describeInput(input) : "";
            const task = fields ? prompt + "\nAvailable trigger input fields: " + fields +
                ". Use these exact field names for input references." : prompt;
            const messages = [
                {role:"system", content:base ? system.split("### RESPONSE FORMAT")[0] + editFormat : system},
                {role:"user", content:base ? JSON.stringify({currentWorkflow:fromCanvas(base), request:task}) : task}
            ];
            for (const model of models) {
                const request = {
                    model, messages, temperature:0.2, response_format:{type:"json_object"},
                    max_completion_tokens:2048,
                    ...(model.startsWith("openai/") ? {reasoning_effort:"low"} : {})
                };
                const digest = createHash("sha256").update(JSON.stringify(request)).digest("hex");
                jobs.push({key:[round,id,model].join("|"), id, round, digest, request});
            }
        }
    }
    assert.equal(new Set(jobs.map(j => j.key)).size, full ? 180 : expanded ? 60 : 15);
    return jobs;
}

// Replays require complete, uniquely attributed records. Never infer missing usage.
export async function replay(jobs, records) {
    assert(Array.isArray(records) && records.length === jobs.length, "Incomplete replay");
    const index = new Map(records.map(r => [r.key,r]));
    const results = [];
    for (const {key, digest, request, id} of jobs) {
        const row = index.get(key);
        assert(row && row.digest === digest && row.model === request.model, "Missing, duplicate or mismatched record");
        const c = prompts.find(c=>c.id===id);
        let safeguard = "accepted";
        try {
            const base = c.base && fromCanvas(c.base);
            if (base) clarifyTarget(c.prompt,base);
        } catch (error) {
            if (!(error instanceof Clarification)) throw error;
            safeguard = "local-clarification";
        }
        if (["rate_limit_exceeded","deferred_quota"].includes(row.error) && !Object.hasOwn(row,"answer")) {
            // A rejected request is a coverage gap, never a failed model answer.
            results.push({key,status:row.error==="deferred_quota"?"deferred":"rate-limited",behavioral:"ungraded",safeguard:"unavailable"});
            continue;
        }
        if (row.error==="json_validate_failed" && !Object.hasOwn(row,"answer")) {
            results.push({key,status:"provider-error",behavioral:"review",
                safeguard:safeguard==="accepted"?"provider-error":safeguard});
            continue;
        }
        for (const count of [row.inputTokens, row.outputTokens, row.latencyMs])
            assert(Number.isSafeInteger(count) && count >= 0, "Invalid usage");
        assert(Object.hasOwn(row,"answer") && typeof row.repair === "boolean", "Missing response metadata");
        if (safeguard === "accepted") {
            try {
                // Replaying an identical answer twice cannot award a free repair.
                await generateChecked(async()=>JSON.stringify(row.answer),c.base && fromCanvas(c.base));
            } catch (error) {
                if (error instanceof Clarification) safeguard = "model-clarification";
                else if (error.constructor.name === "InvalidGraph") safeguard = "blocked";
                else throw error;
            }
        }
        let status = "reference-match";
        try {
            await check(prompts.find(c => c.id === id), row.answer);
        } catch (error) {
            if (!(error instanceof assert.AssertionError || error.name === "SyntaxError" ||
                ["InvalidGraph","Clarification"].includes(error.constructor.name))) throw error;
            status = "review";
        }
        let behavioral = "pass";
        try {
            await behavior(c,row.answer);
        } catch (error) {
            if (!(error instanceof assert.AssertionError || error.constructor.name === "InvalidGraph")) throw error;
            behavioral = "review";
        }
        results.push({key,status,behavioral,safeguard,repair:row.repair,inputTokens:row.inputTokens,
            outputTokens:row.outputTokens,latencyMs:row.latencyMs});
    }
    return results;
}

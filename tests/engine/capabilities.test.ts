import test from "node:test";
import assert from "node:assert/strict";
import { TEMPLATES, getTemplate, toEditorWorkflow } from "../../lib/templates";
import { applyResponse, fromCanvas } from "../../lib/ai/graph";
import { capability, kindOf } from "../../lib/engine/capabilities";
import { executeNode, httpClient } from "../../lib/engine/executors";
import { runWorkflow, type RunOptions } from "../../lib/engine/run";
import { findSchedule } from "../../lib/schedule";
import { isRequest } from "../../lib/http-editor";

const template = (id: string) => toEditorWorkflow(getTemplate(id)!);
const fixture = "https://example.org/status";
const secrets = { SLACK_WEBHOOK: "https://example.org/slack", DISCORD_WEBHOOK: "https://example.org/discord", RESEND_API_KEY: "re_test_only" };
const start = { id:"t", label:"Manual", type:"trigger", config:{provider:"manual"} };
const action = (provider: string, config: Record<string,unknown> = {}) =>
    ({ id:"a", label:"Step", type:"action" as const, config:{provider,...config} });
const edges = [{source:"t",target:"a"}];

async function run(id:string, opts:RunOptions={}, responses:number[] = []) {
    const g=template(id);
    if (id==="endpoint-health-check" && responses.length) Object.assign(g.nodes[1].config,{url:fixture});
    const original=httpClient.fetch, sent:string[]=[];
    httpClient.fetch=async (url)=>{
        sent.push(url);
        return {url,status:responses.shift()??200,statusText:"",headers:{},body:'{"id":"receipt"}',truncated:false};
    };
    try {
        const result=await runWorkflow(g.nodes,g.edges,{...opts,waitForRetry:async()=>{}});
        return {...result,sent};
    } finally { httpClient.fetch=original; }
}

test("HTTP without a destination is incomplete, never an unsupported connector",async()=>{
    assert.equal(capability(action("http")),"setup");
    assert.ok(isRequest("action",{provider:"http"}));
    assert.equal(kindOf(action("rss",{url:fixture})),"simulated");
    assert.equal(kindOf({...action("sheets"),label:"Generate report"}),"simulated");
    assert.equal(kindOf({...action("json"),label:"Generate report"}),"transform");
    const r=await run("endpoint-health-check");
    assert.equal(r.status,"failed");
    assert.match(r.error!,/URL/);
    assert.equal(r.sent.length,0);
});

for(const t of TEMPLATES){
    test("template contract: "+t.id,async()=>{
        const g=template(t.id);
        if(t.featured){
            assert.ok(t.setup);
            assert.ok(g.nodes.every(n=>capability(n)!=="simulated"));
            if(t.id==="endpoint-health-check")Object.assign(g.nodes[1].config,{url:fixture});
            const graph=fromCanvas(g);
            applyResponse(graph,undefined,undefined,true);
        }else{
            assert.equal(t.previewOnly,true);
            assert.equal(findSchedule(g.nodes), null);
            assert.ok(g.nodes.every(n=>capability(n)==="simulated"));
            const r=await run(t.id,{secrets,executeStep:async(n,c)=>{
                assert.equal(capability(n),"simulated");
                return executeNode(n,c);
            }});
            assert.equal(r.status,"simulated");
            assert.deepEqual(r.sent,[]);
        }
    });
}
test("support default, fallback and urgent use separate destinations",async()=>{
    const normal=await run("ticket-router");
    assert.equal(normal.status,"success");
    assert.deepEqual(normal.steps.find(s=>s.nodeId==="n4")?.output,{queue:"standard",subject:"Update my invoice"});
    const other=await run("ticket-router",{input:{priority:"other",subject:"X"}});
    assert.equal(other.steps.find(s=>s.nodeId==="n5")?.status,"success");
    const urgent={input:{priority:"urgent",subject:"Help"}};
    assert.equal((await run("ticket-router",urgent)).failure?.code,"MISSING_CREDENTIAL");
    assert.deepEqual((await run("ticket-router",{...urgent,secrets})).sent,[secrets.DISCORD_WEBHOOK]);
});
test("refund threshold and missing credentials gate only the selected branch",async()=>{
    for(const amount of [99.99,100]){
        const input={amount,email:"test@example.org"};
        const missing=await run("refund-triage",{input});
        assert.equal(missing.failure?.code,"MISSING_CREDENTIAL");
        assert.deepEqual(missing.sent,[]);
        const r=await run("refund-triage",{input,secrets});
        assert.equal(r.status,"success",r.error);
        assert.deepEqual(r.sent,[amount===100?secrets.SLACK_WEBHOOK:"https://api.resend.com/emails"]);
    }
});
test("health check retries once and routes the final result",async()=>{
    for(const status of [200,503]){
        const r=await run("endpoint-health-check",{},[503,status]);
        assert.equal(r.status,status===200?"success":"recovered",r.error);
        assert.deepEqual(r.sent,[fixture,fixture]);
        assert.equal(r.steps.find(s=>s.nodeId===(status===200?"n3":"n4"))?.status,"success");
    }
});
test("AI lead brief consumes normalized data and routes on actual headcount",async()=>{
    for(const employees of [42,500]){
        const r=await run("lead-intake-summary",{input:{employees,company:"X"},secrets,executeStep:async(n,c)=>{
            if(kindOf(n)!=="llm")return executeNode(n,c);
            assert.deepEqual(c.previous,{company:"X",employees});
            return {output:{text:"Example brief"}};
        }});
        assert.equal(r.status,"success",r.error);
        if(employees===500)assert.deepEqual(r.sent,[secrets.SLACK_WEBHOOK]);
        else assert.deepEqual(r.steps.find(s=>s.nodeId==="n6")?.output,{segment:"self-service",brief:"Example brief"});
    }
});
test("absent AI configuration stops before delivery",async()=>{
    const previous=process.env.GROQ_API_KEY;
    try{
        delete process.env.GROQ_API_KEY;
        const r=await run("lead-intake-summary");
        assert.equal(r.status,"failed");
        assert.match(r.error!,/Groq/);
        assert.deepEqual(r.sent,[]);
    } finally { if(previous===undefined)delete process.env.GROQ_API_KEY;else process.env.GROQ_API_KEY=previous; }
});
test("simulated input never reaches live AI via a transform",async()=>{
    const seen:string[]=[];
    const r=await runWorkflow([start,action("gmail"),{...action("json"),id:"b"},{...action("openai"),id:"c"}],
        [...edges,{source:"a",target:"b"},{source:"b",target:"c"}],{executeStep:async(n,c)=>{seen.push(n.id);return executeNode(n,c)}});
    assert.deepEqual(seen,["t","a"]);
    assert.equal(r.status,"simulated");
});
test("mixed runs report partial and real errors take precedence",async()=>{
    const fake={...action("sheets"),id:"b"};
    const flow=[start,action("json"),fake],links=[...edges,{source:"t",target:"b"}];
    assert.equal((await runWorkflow(flow,links)).status,"partial");
    assert.equal((await runWorkflow([...flow,{...action("http"),id:"c"}],[...links,{source:"t",target:"c"}])).status,"failed");
});
test("unsupported event sources are sample replays",async()=>{
    for(const provider of ["github","stripe","Typeform"]){
        const r=await runWorkflow([{...start,config:{provider}},action("openai")],edges);
        assert.equal(r.status,"simulated");
        assert.equal(r.steps[0].status,"simulated");
    }
});

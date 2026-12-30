import test from "node:test";
import assert from "node:assert/strict";
import { runWorkflow, type RunOptions } from "../../lib/engine/run";
import { executeNode, httpClient } from "../../lib/engine/executors";
import { BlockedRequestError } from "../../lib/engine/safe-fetch";
import { webhookStatus } from "../../lib/engine/recovery";
import { executeScheduledRun, type ScheduledRunRecord } from "../../lib/scheduled-run";

const request = "https://status.example.org/check";
const secret = "https://example.org/private-test-webhook";
const start = { id:"t", type:"trigger", label:"Start", config:{provider:"manual"} };
const http = { id:"h", type:"action", label:"Check", config:{url:request, method:"GET", provider:"http", onFailure:"route"} };
const ok = {id:"ok", type:"data", label:"Map", config:{provider:"json", mapping:{code:"{{h.status}}"}}};
const alert = {id:"err", type:"action", label:"Report", config:{provider:"slack", webhookUrl:"{{secrets.CHAT}}",
    text:"{{h.error.code}} / {{h.error.message}} / {{h.error.attempt}}"}};
const nodes = [start,http,ok,alert];
const first = {source:"t",target:"h"};
const normal = {source:"h",target:"ok"};
const recovery = {source:"h",target:"err",sourceHandle:"error"};
const edges = [first,normal,recovery];

async function run(response: number | Error, options: RunOptions = {}, graph: unknown[] = nodes, links: unknown[] = edges, handler = 200) {
    const calls:string[] = [], events:unknown[] = [];
    const previous = httpClient.fetch;
    let sent = "";
    httpClient.fetch = async (url, opts) => {
        assert.ok(url===request || url===secret);
        calls.push(url===request?"request":"alert");
        if (url===request && response instanceof Error) throw response;
        if (url===secret) sent = String(opts?.body);
        return {url,status:url===secret?handler:Number(response),headers:{},statusText:"private diagnostic",truncated:false,
            body: typeof response==="number" && response<400 ? "{}" : "private diagnostic "+secret};
    };
    try {
        const result=await runWorkflow(graph,links,{secrets:{CHAT:secret},onEvent:e=>events.push(e),...options});
        assert.ok(!JSON.stringify({result,events,sent}).includes(secret));
        assert.ok(!JSON.stringify({result,events,sent}).includes("private diagnostic"));
        return {result,calls,sent,events};
    } finally {httpClient.fetch=previous}
}

for(const status of [200,201]){
    test("success path only for "+status,async()=>{
        const {result,calls}=await run(status);
        assert.deepEqual(calls,["request"]);
        assert.equal(result.status,"success");
        assert.deepEqual(result.steps.find(s=>s.nodeId==="ok")?.output,{code:status});
        assert.equal(result.steps.find(s=>s.nodeId==="err")?.status,"skipped");
        assert.equal(result.handledErrors,undefined);
    });
}
for(const status of [400,401,403,404,429,500,503]){
    test("one recovery, no retry, HTTP "+status,async()=>{
        const {result,calls,sent}=await run(status);
        assert.deepEqual(calls,["request","alert"]);
        assert.equal(result.status,"recovered");
        assert.equal(result.handledErrors?.[0].status,status);
        assert.equal(result.steps[1].status,"failed");
        assert.equal(result.steps[1].failure?.status,status);
        assert.equal(result.steps.find(s=>s.nodeId==="ok")?.status,"skipped");
        assert.equal(result.steps.find(s=>s.nodeId==="err")?.status,"success");
        assert.equal(JSON.parse(sent).text,`${result.steps[1].failure?.code} / HTTP ${status} / 1`);
    });
}
for (const [reason,code] of [["Timed out","REQUEST_TIMEOUT"],["Connection lost","NETWORK_ERROR"]]){
    test("transport failure "+code,async()=>{
        const {result,calls,sent}=await run(Error(reason));
        assert.deepEqual(calls,["request","alert"]);
        assert.equal(result.status,"recovered");
        assert.equal(result.handledErrors?.[0].code,code);
        assert.equal((result.steps[1].output as {status:unknown}).status,null);
        assert.ok(sent.includes(code));
    });
}
test("legacy failure stops before any downstream step",async()=>{
    const {result,calls}=await run(503,{},[start,{...http,config:{url:request}},alert],[first,{source:"h",target:"err"}]);
    assert.deepEqual(calls,["request"]);
    assert.equal(result.status,"failed");
    assert.equal(result.steps[2].status,"skipped");
    assert.deepEqual(result.steps[1].output,{status:503});
});
test("a failed handler preserves both diagnoses",async()=>{
    const {result,calls}=await run(503,{},nodes,edges,403);
    assert.deepEqual(calls,["request","alert"]);
    assert.equal(result.status,"failed");
    assert.equal(result.failure?.status,403);
    assert.equal(result.steps[1].failure?.status,503);
});
test("a simulated notification cannot claim recovery",async()=>{
    const {result,calls}=await run(503,{},[start,http,ok,{...alert,config:{...alert.config,webhookUrl:""}}]);
    assert.deepEqual(calls,["request"]);
    assert.equal(result.status,"failed");
    assert.equal(result.failure?.nodeId,"err");
});
test("blocked destination stops without alert",async()=>{
    const {result,calls}=await run(new BlockedRequestError("blocked"));
    assert.deepEqual(calls,["request"]);
    assert.equal(result.failure?.code,"REQUEST_BLOCKED");
});
test("HTTP budget exhaustion never activates recovery",async()=>{
    const {result,calls}=await run(503,{limits:{maxHttpCalls:0}});
    assert.deepEqual(calls,[]);
    assert.equal(result.failure?.code,"EXECUTION_LIMIT");
});
test("expired deadline prevents handler execution",async()=>{
    const {result,calls}=await run(503,{executeStep:(node,ctx)=>{
        if(node.id==="h")ctx.deadline=0;
        return executeNode(node,ctx);
    }});
    assert.deepEqual(calls,[]);
    assert.equal(result.status,"failed");
});
test("isolated step runs never follow an error branch",async()=>{
    const {result,calls}=await run(503,{onlyNodeId:"h"});
    assert.deepEqual(calls,["request"]);
    assert.equal(result.status,"failed");
});
for(const [name,links] of [
    ["missing handler",[first,normal]],["duplicate handler",[...edges,recovery]],
    ["ambiguous inputs",[...edges,{source:"t",target:"err"}]],
    ["missing target",[first,{...recovery,target:"unknown"}]],
    ["unknown path",[...edges,{...normal,sourceHandle:"other"}]],
    ["cycle",[...edges,{source:"err",target:"h"}]]
] as const){
    test("reject before execution: "+name,async()=>{
        const {result,calls}=await run(200,{},nodes,[...links]);
        assert.equal(result.status,"failed");
        assert.deepEqual(calls,[]);
    });
}
test("saved canvas configuration and labelled edges survive normalization",async()=>{
    const graph=nodes.map(({id,...data})=>({id,type:"pro",data}));
    const {result,calls}=await run(503,{},graph,[first,{...normal,label:"success"},{source:"h",target:"err",label:"error"}]);
    assert.equal(result.status,"recovered");
    assert.deepEqual(calls,["request","alert"]);
});
test("scheduled history retains the failed step and recovered run",async()=>{
    const {result}=await run(503);
    const records: ScheduledRunRecord[]=[];
    await executeScheduledRun({id:"workflow",user_id:"owner"},{loadSecrets:async()=>({}),run:async()=>result,
        saveRun:async r=>{ records.push(r); return 'run-id'; },log:()=>assert.fail()});
    assert.equal(records.length,1);
    assert.equal(records[0].status,"recovered");
    assert.equal(records[0].steps[1].failure?.status,503);
});
test("webhook acknowledgement distinguishes handled from unhandled failures",()=>{
    assert.equal(webhookStatus("success"),200);
    assert.equal(webhookStatus("recovered"),200);
    assert.equal(webhookStatus("failed"),422);
});

test("missing credentials stop the handler and retain the request error",async()=>{
    const {result,calls}=await run(503,{secrets:{}});
    assert.deepEqual(calls,["request"]);
    assert.equal(result.status,"failed");
    assert.equal(result.failure?.code,"MISSING_CREDENTIAL");
    assert.equal(result.steps[1].failure?.status,503);
});
test("an error edge alone cannot enable handler execution",async()=>{
    const {result,calls}=await run(200,{},[start,{...http,config:{url:request}},ok,alert]);
    assert.deepEqual(calls,[]);
    assert.equal(result.failure?.code,"INVALID_CONFIGURATION");
});
test("inactive branch cannot supply the previous value at a merge",async()=>{
    const merge={id:"merge",type:"data",label:"Map",config:{provider:"json"}};
    const {result,calls}=await run(503,{},[...nodes,merge],[...edges,{source:"err",target:"merge"},{source:"ok",target:"merge"}]);
    assert.equal(result.status,"recovered");
    assert.deepEqual(calls,["request","alert"]);
    assert.deepEqual(result.steps.at(-1)?.output,result.steps.find(s=>s.nodeId==="err")?.output);
});
test("reject invalid retry settings before any external action",async()=>{
    const {result,calls}=await run(503,{},[start,{...http,config:{...http.config,maxRetries:-1}},ok,alert]);
    assert.deepEqual(calls,[]);
    assert.equal(result.failure?.code,"INVALID_CONFIGURATION");
});
test("a handler failure cannot start another error handler",async()=>{
    const next={...http,id:"err"};
    const last={...alert,id:"last"};
    const {result,calls}=await run(503,{},[start,http,ok,next,last],[...edges,{source:"err",target:"last",label:"error"}]);
    assert.deepEqual(calls,["request","request"]);
    assert.equal(result.status,"failed");
    assert.equal(result.failure?.nodeId,"err");
    assert.equal(result.steps.at(-1)?.status,"skipped");
});

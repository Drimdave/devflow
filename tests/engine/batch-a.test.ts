import test from "node:test";
import assert from "node:assert/strict";
import { applyResponse, InvalidGraph } from "../../lib/ai/graph";
import { executeNode, httpClient } from "../../lib/engine/executors";
import { runWorkflow } from "../../lib/engine/run";
import { outputIssue } from "../../lib/engine/outputs";
import { BlockedRequestError } from "../../lib/engine/safe-fetch";

const url = "https://api.example.org/status";
const trigger = {id:"t", type:"trigger", label:"Start", config:{provider:"manual"}};
const http = {id:"h", type:"action", label:"Request", config:{provider:"http", method:"GET", url}};
const slack = {id:"s", type:"action", label:"Notify", config:{provider:"slack", webhookUrl:"{{secrets.CHAT}}", text:"Status {{h.status}}"}};
const check = {id:"c", type:"logic", label:"Check", config:{provider:"if", condition:"{{h.status}} != 200"}};
const quiet = {id:"q", type:"action", label:"Map", config:{provider:"json", mapping:{result:"{{h.body.items[0].value}}"}}};
const edges = [["t","h"],["h","c"],["c","s","true"],["c","q","false"]].map(([source,target,label])=>({id:source+target,source,target,label}));
function flow(condition=check.config.condition, text=slack.config.text) {
    return [trigger,http,{...check,config:{...check.config,condition}},{...slack,config:{...slack.config,text}},quiet];
}
function proposal(nodes: ReturnType<typeof flow>) {
    return {nodes:nodes.map(({config,...n})=>({...n,data:config})),edges};
}

const invalid = "{{h.statusCode}}";
for (const [target, nodes] of [
    ["condition",flow(invalid+" != 200")],
    ["notification",flow(undefined,"Status "+invalid)]
] as const) {
    test("AI catches invalid HTTP output in "+target, ()=>{
        assert.throws(()=>applyResponse(proposal(nodes)),(e: unknown)=>e instanceof InvalidGraph && /Use status instead of statusCode/.test(e.message));
    });
    test("legacy "+target+" fails before any notification",async()=>{
        const calls:string[]=[];
        const r=await runWorkflow(nodes,edges,{executeStep:async(n,ctx)=>{
            calls.push(n.id);
            if(n.id==="h")return {output:{status:target==="condition"?200:201}};
            if(n.id==="s")throw Error("Unexpected notification");
            return executeNode(n,ctx);
        }});
        assert.deepEqual(calls,target==="condition"?["t","h"]:["t","h","c"]);
        assert.equal(r.failure?.code,"INVALID_OUTPUT_REFERENCE");
        assert.equal(r.failure.nodeId,target==="condition"?"c":"s");
        assert.equal(r.failure.retryable,false);
        assert.equal(r.status,"failed");
    });
}
test("AI allows nested HTTP payloads and valid status paths",()=>assert.doesNotThrow(()=>applyResponse(proposal(flow()))));
test("changing producer type invalidates stale fields on an unchanged consumer",()=>{
    const g=applyResponse(proposal(flow()));
    assert.throws(()=>applyResponse({operations:[{type:"replace_node",nodeId:"h",node:{...g.nodes[1],data:{provider:"openai",prompt:"summarise"}}}]},g),/Unknown llm output/);
});
const sources = new Map([["h","http"],["ai","llm"],["pg","database"],["j","transform"],["d","delay"]] as const);
for(const token of ["h.body.list[0].id","pg.rows[1].amount","j.any.key","input.missing","ai.text","h","d.waitedMs"]){
    test("open or declared field "+token,()=>assert.equal(outputIssue({parameters:[{value:"{{"+token+"}}"}]},sources),undefined));
}
for(const token of ["ai.content","pg.records","h.unknown","d.seconds","h . statusCode"]){
    test("reject nested invalid field "+token,()=>assert.ok(outputIssue({parameters:{mapping:{value:["{{"+token+"}}"]}}},sources)));
}
const token = "sensitive/credential+12345";
async function request(response: number | Error, method="GET") {
    const events:unknown[]=[];
    let count=0;
    const original=httpClient.fetch;
    httpClient.fetch=async()=>{
        count++;
        if(response instanceof Error)throw response;
        return {url,status:response,statusText:"private diagnostic",headers:{},body:"private diagnostic "+encodeURIComponent(token),truncated:false};
    };
    try {
        const r=await runWorkflow([trigger,{...http,config:{...http.config,method,headers:{Authorization:"{{secrets.KEY}}"}}}],edges.slice(0,1),
            {secrets:{KEY:token},onEvent:e=>events.push(e)});
        assert.equal(count,1);
        assert.equal(r.status,"failed");
        assert.deepEqual(r.failure,r.steps[1].failure);
        assert.equal(r.failure?.attempt,1);
        assert.equal(r.failure?.nodeId,"h");
        assert.doesNotMatch(JSON.stringify({events,r}),/private diagnostic|sensitive|credential/);
        assert.ok(events.some(e=>JSON.stringify(e).includes(r.failure!.code)));
        return r;
    } finally {httpClient.fetch=original}
}
for(const [status,code,category,retryable] of [
    [400,"HTTP_CLIENT_ERROR","http",false],[401,"HTTP_UNAUTHORIZED","authentication",false],
    [403,"HTTP_FORBIDDEN","permission",false],[408,"REQUEST_TIMEOUT","timeout",true],
    [429,"HTTP_RATE_LIMITED","rate_limit",true],[500,"HTTP_SERVER_ERROR","service",true],
    [503,"HTTP_SERVICE_UNAVAILABLE","service",true],[501,"HTTP_SERVER_ERROR","service",false]
] as const){
    test("HTTP "+status+" safe public failure",async()=>{
        const r=await request(status);
        assert.deepEqual(r.steps[1].output,{status});
        assert.deepEqual(r.failure,{status,code,category,retryable,message:"HTTP "+status,nodeId:"h",attempt:1});
    });
}
for (const method of ["POST","PATCH","PUT","DELETE","HEAD"]){
    test(method+" eligibility never triggers a retry",async()=>assert.equal((await request(503,method)).failure?.retryable,method==="HEAD"));
}
test("blocked destinations cannot retry",async()=>assert.equal((await request(new BlockedRequestError("private diagnostic"))).failure?.retryable,false));
test("network failures omit transport details",async()=>assert.equal((await request(new Error("private diagnostic"))).failure?.code,"NETWORK_ERROR"));
test("POST timeout is ambiguous and never retryable",async()=>{
    const r=await request(new Error("Timed out after 10s"),"POST");
    assert.equal(r.failure?.category,"timeout");
    assert.equal(r.failure?.retryable,false);
});
test("limits are distinct from invalid workflow configuration",async()=>{
    assert.equal((await runWorkflow([],[])).failure?.category,"validation");
    assert.equal((await runWorkflow([trigger],[],{limits:{maxNodes:0}})).failure?.code,"EXECUTION_LIMIT");
    assert.equal((await runWorkflow([trigger],[],{limits:{totalTimeoutMs:0}})).failure?.code,"EXECUTION_LIMIT");
});
test("unexpected exceptions never expose the underlying message",async()=>{
    const r=await runWorkflow([trigger],[],{executeStep:async()=>{throw Error(token)}});
    assert.equal(r.failure?.code,"INTERNAL_ERROR");
    assert.ok(!JSON.stringify(r).includes(token));
});

test("AI rejects a bare HTTP output operand inside a compound condition",()=>{
    assert.throws(()=>applyResponse(proposal(flow("true || ($h.statusCode != 200)"))),/Use status instead/);
});
test("quoted strings in conditions remain literals",()=>{
    assert.doesNotThrow(()=>applyResponse(proposal(flow('input.name == "h.statusCode"'))));
});
test("legacy bare references cannot cause false alerts on HTTP 200",async()=>{
    const r=await runWorkflow(flow("h.statusCode != 200"),edges,{
        executeStep:async(n,ctx)=>n.id==="h"?{output:{status:200}}:executeNode(n,ctx)
    });
    assert.equal(r.failure?.code,"INVALID_OUTPUT_REFERENCE");
    assert.equal(r.failure.nodeId,"c");
});
test("unreached consumers do not fail a legacy run",async()=>{
    const r=await runWorkflow(flow(undefined,invalid),edges,{
        executeStep:async(n,ctx)=>n.id==="h"?{output:{status:200,body:{items:[{value:42}]}}}:executeNode(n,ctx)
    });
    assert.equal(r.status,"success");
    assert.deepEqual(r.steps.find(s=>s.nodeId==="q")?.output,{result:42});
});

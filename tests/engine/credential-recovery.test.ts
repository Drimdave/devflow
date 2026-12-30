import test from "node:test";
import assert from "node:assert/strict";
import { executeNode, httpClient } from "../../lib/engine/executors";
import { ExecError } from "../../lib/engine/errors";
import { makeRedactor } from "../../lib/engine/redact";
import { runWorkflow } from "../../lib/engine/run";
import { shrinkSteps } from "../../lib/run-retention";

const token = "sk_live_synthetic_99887766";
const complex = 'test +"quoted"/&!~ word';
const hook = "https://example.org/synthetic-hook";
const endpoint = "https://api.example.com/check";
const secrets = { TEST_API_SECRET:token, EXTRA:complex, CHAT:hook };
const mask = "••••••";
const forms = [token,complex].flatMap(s=>[s,encodeURIComponent(s),encodeURI(s),
    new URLSearchParams({s}).toString().slice(2),Buffer.from(s).toString("base64"),
    Buffer.from(s).toString("base64url"),JSON.stringify(s).slice(1,-1)]);
const echo = forms.join(" | ");
function clean(value: unknown) {
    const raw = JSON.stringify(value);
    for(const secret of [...forms,hook]) {
        assert.ok(!raw.includes(secret) && !raw.includes(JSON.stringify(secret).slice(1,-1)),
            "synthetic credential was forwarded");
    }
}
const start = {id:"t",type:"trigger",label:"Start",config:{provider:"manual"}};
const request = {id:"h",type:"action",label:"HTTP", config:{
    provider:"http",url:endpoint,method:"GET",onFailure:"route",
    headers:{ Authorization:"Bearer {{secrets.TEST_API_SECRET}}" }
}};
const link = {source:"t",target:"h"};
const notify = (id:string, text:string)=>({id,type:"action",label:"Notify",
    config:{provider:"slack",webhookUrl:"{{secrets.CHAT}}",text}});
const edges = [link,{source:"h",target:"ok"},{source:"h",target:"err",sourceHandle:"error"}];

for (const [retries,last] of [[0,503],[1,503],[2,503],[2,200],[0,200]]) {
    test("credential echo, "+ retries +" retries then "+last+" reaches one scrubbed notification",async t=>{
        const events:unknown[]=[];
        const messages:string[]=[];
        const destinations:string[]=[];
        const headers:string[]=[];
        const waits:number[]=[];
        t.mock.method(httpClient,"fetch",async (url:string, opts:{method:string;body:string;headers:Record<string,string>})=>{
            destinations.push(url);
            if(opts.method==="POST") messages.push(JSON.parse(opts.body).text);
            else headers.push(opts.headers.Authorization);
            return {url,status:url===hook?200:headers.length<=retries?503:last,statusText:echo,
                body:url===hook?"ok":echo,headers:{},truncated:false};
        });
        const summary=await runWorkflow([start,{...request,config:{...request.config,maxRetries:retries}},
            notify("ok","success {{h.body}}"),notify("err","failure {{h.body}} {{h.error}}")],edges,
            {secrets,onEvent:e=>events.push(e),waitForRetry:async ms=>{waits.push(ms);}});
        assert.equal(summary.status,last===200?"success":"recovered");
        assert.deepEqual(destinations,[...Array(retries+1).fill(endpoint),hook]);
        assert.equal(headers.length,retries+1);
        assert.ok(headers.every(v=>v==="Bearer "+token));
        assert.equal(waits.length,retries);
        assert.equal(messages.length,1);
        assert.ok(messages[0].startsWith(last===200?"success":"failure"));
        if (last===200) assert.ok(messages[0].includes(mask));
        else assert.ok(!messages[0].includes(" | "), "error path must omit the response body");
        const step=summary.steps.find(s=>s.nodeId==="h");
        assert.equal(step?.attemptHistory?.length,retries+1);
        clean({events,summary,messages,steps_json:JSON.stringify(shrinkSteps(summary.steps).steps)});
    });
}

for (const route of [false,true]) test("synthetic exception diagnostics scrubbed before "+(route?"handler":"failure history"), async t=>{
    const messages:string[]=[];
    const events:unknown[]=[];
    t.mock.method(httpClient,"fetch",async(url:string,opts:{body:string})=>{
        messages.push(JSON.parse(opts.body).text);
        return {url,status:200,statusText:"",headers:{},body:"ok",truncated:false};
    });
    const handler=notify("err","{{h.error.message}}");
    const nodes=route?[start,request,handler]:[start,{...request,config:{...request.config,onFailure:"stop"}}];
    const summary=await runWorkflow(nodes,route?[link,edges[2]]:[link],{
        secrets,onEvent:e=>events.push(e),executeStep:async(node,ctx)=>{
            if(node.id==="h")throw new ExecError(echo,{nested:[echo]},"HTTP_SERVICE_UNAVAILABLE",503);
            return executeNode(node,ctx);
        },
    });
    assert.equal(summary.status,route?"recovered":"failed");
    assert.equal(messages.length,route?1:0);
    assert.ok(JSON.stringify(route?messages:summary.steps[1].output).includes(mask));
    clean({events,summary,messages,steps_json:JSON.stringify(shrinkSteps(summary.steps).steps)});
});

test("mask nested escaped JSON strings, object keys and URL form punctuation",()=>{
    const redactor=makeRedactor(secrets);
    for(const value of forms) assert.equal(redactor.str(value),mask);
    assert.deepEqual(redactor.any({[complex]:[JSON.stringify(complex)]}),{[mask]:['"'+mask+'"']});
});
test("non-serializable data cannot fall back to the original output",()=>{
    const cyclic:Record<string,unknown>={token};
    cyclic.self=cyclic;
    for(const value of [cyclic,{token,n:BigInt(1)}])assert.equal(makeRedactor(secrets).any(value),mask);
});
test("preserve ordinary sibling fields and overlapping credential prefixes",()=>{
    const scrub=makeRedactor({a:token,b:token+"-suffix"});
    assert.deepEqual(scrub.any({name:"Inventory",data:[token+"-suffix",token]}),{name:"Inventory",data:[mask,mask]});
});

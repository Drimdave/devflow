import https from "node:https";
import { EventEmitter } from "node:events";
import { safeFetch } from "../../lib/engine/safe-fetch";
import test from "node:test";
import assert from "node:assert/strict";
import { dbClient, httpClient } from "../../lib/engine/executors";
import { runWorkflow } from "../../lib/engine/run";
import { BlockedRequestError } from "../../lib/engine/safe-fetch";
import { applyResponse } from "../../lib/ai/graph";
import { retryDelay } from "../../lib/engine/retry";

const url = "https://example.org/check";
const start = { id:"t", type:"trigger", label:"Start", config:{provider:"manual"} };
const link = {source:"t",target:"h"};
const now = Date.UTC(2026, 0, 1);
interface Settings {
    method?:string; retries?:unknown; timeout?:number; budget?:number; retryAfter?:string;
    elapsed?:number; oversleep?:number; redirect?:boolean; config?:Record<string,unknown>;
}
async function simulate(replies:(number|Error)[], settings:Settings={}) {
    const { method="GET", retries=2, timeout=30000, budget=10, retryAfter, elapsed=0, oversleep=0 }=settings;
    const times:number[]=[], waits:number[]=[], logs:unknown[]=[];
    const original=httpClient.fetch, clock=Date.now;
    let time=now;
    Date.now=()=>time;
    httpClient.fetch=async (address,options)=>{
        times.push(options?.timeoutMs??0);
        if(settings.redirect)options?.onRedirect?.();
        time+=elapsed;
        const reply=replies[times.length-1];
        if(reply instanceof Error)throw reply;
        const headers:Record<string,string>={};
        if(retryAfter)headers["retry-after"]=retryAfter;
        return {status:reply,statusText:"",headers,url:address,body:reply===200?"ok":"private response",truncated:false};
    };
    try {
        const config=settings.config??{url,method,provider:"http",onFailure:"route",maxRetries:retries};
        const h={id:"h",type:"action",label:"Request",config};
        const ok={id:"ok",type:"data",label:"Map",config:{provider:"json",mapping:{value:"success"}}};
        const err={id:"err",type:"data",label:"Map",config:{provider:"json",mapping:{attempt:"{{h.error.attempt}}"}}};
        const route=config.onFailure==="route";
        const r=await runWorkflow(route?[start,h,ok,err]:[start,h],route?[link,{source:"h",target:"ok"},{source:"h",target:"err",label:"error"}]:[link],{
            limits:{totalTimeoutMs:timeout,maxHttpCalls:budget},
            secrets:{CHAT:"https://example.org/test",KEY:"re_test_123456789",DB:"postgresql://test:pass@db.example.neon.tech/test"},
            onEvent:e=>logs.push(e),waitForRetry:async ms=>{waits.push(ms);time+=ms+oversleep}
        });
        assert.doesNotMatch(JSON.stringify({r,logs}),/private response|private diagnostic|re_test_123456789/);
        return {r,step:r.steps[1],times,waits,logs};
    } finally {httpClient.fetch=original;Date.now=clock}
}
for (const status of [408,429,500,502,503,504]){
    test("GET transient "+status+" then success",async()=>{
        const {r,step,times,waits}=await simulate([status,200]);
        assert.equal(r.status,"success");
        assert.deepEqual(times,[10000,10000]);
        assert.deepEqual(waits,[1000]);
        assert.equal(step.attempts,2);
        assert.equal(step.attemptHistory?.[0].status,status);
        assert.equal(r.steps.find(s=>s.nodeId==="err")?.status,"skipped");
        assert.equal(r.steps.find(s=>s.nodeId==="ok")?.status,"success");
        assert.equal(r.steps[2].attemptHistory,undefined);
    });
}
for(const status of [400,401,403,404,501]){
    test("permanent "+status+" routes immediately",async()=>{
        const {r,times,waits}=await simulate([status]);
        assert.equal(r.status,"recovered");
        assert.equal(times.length,1);
        assert.deepEqual(waits,[]);
    });
}
for(const method of ["POST","PUT","PATCH","DELETE"]){
    test(method+" never repeats",async()=>{
        const {step,times}=await simulate([503,200],{method});
        assert.equal(times.length,1);
        assert.match(step.note??"",/Check before repeating/);
    });
}
test("HEAD recovers on third attempt",async()=>{
    const {r,waits,step}=await simulate([503,503,200],{method:"HEAD"});
    assert.deepEqual(waits,[1000,2000]);
    assert.equal(r.status,"success");
    assert.equal(step.attempts,3);
});
test("clamp to three attempts, then route exactly once",async()=>{
    const {r,step,times,waits,logs}=await simulate([503,503,503,200],{retries:5});
    assert.equal(times.length,3);
    assert.deepEqual(waits,[1000,2000]);
    assert.equal(r.status,"recovered");
    assert.equal(step.failure?.attempt,3);
    assert.deepEqual(r.steps.find(s=>s.nodeId==="err")?.output,{attempt:3});
    assert.equal(logs.filter(e=>JSON.stringify(e).includes('"node-started","nodeId":"err"')).length,1);
    assert.equal(r.steps.find(s=>s.nodeId==="ok")?.status,"skipped");
});
test("unconfigured and zero retry policies stay single-shot",async()=>{
    for(const config of [{url},{url,maxRetries:0}]){
        const {r,times}=await simulate([503,200],{config});
        assert.equal(r.status,"failed");
        assert.equal(times.length,1);
    }
});
test("one nested retry then stop",async()=>{
    const {r,times}=await simulate([503,503,200],{config:{provider:"http",parameters:{url,maxRetries:1}}});
    assert.equal(times.length,2);
    assert.equal(r.failure?.attempt,2);
});
test("delay seconds and shrinking deadline",async()=>{
    const {waits,times}=await simulate([429,200],{timeout:6000,retryAfter:"3",elapsed:250});
    assert.deepEqual(waits,[3000]);
    assert.deepEqual(times,[6000,2750]);
});
test("HTTP-date, past, malformed and zero values",()=>{
    assert.equal(retryDelay(1,new Date(now+5000).toUTCString(),now),5000);
    for(const value of ["-1","0","nonsense","0.5",new Date(now-5000).toUTCString()])assert.equal(retryDelay(2,value,now),2000);
});
test("never shorten long Retry-After",async()=>{
    const {r,times,waits}=await simulate([429],{retryAfter:"60"});
    assert.equal(times.length,1);
    assert.equal(waits.length,0);
    assert.equal(r.handledErrors?.[0].status,429);
});
test("oversleep never starts another attempt after deadline",async()=>{
    const {r,times}=await simulate([503],{oversleep:5000,timeout:3000});
    assert.equal(r.status,"failed");
    assert.equal(times.length,1);
});
test("no backoff without room for another request",async()=>{
    const {times,waits}=await simulate([503],{timeout:1499});
    assert.equal(times.length,1);
    assert.deepEqual(waits,[]);
});
test("shared HTTP cap stops retries before waiting",async()=>{
    const {times,waits}=await simulate([503],{budget:1});
    assert.equal(times.length,1);
    assert.deepEqual(waits,[]);
});
test("redirect consumes remaining HTTP allowance",async()=>{
    const {times,waits}=await simulate([503],{budget:2,redirect:true});
    assert.equal(times.length,1);
    assert.deepEqual(waits,[]);
});
test("redirect beyond budget cannot trigger handler",async()=>{
    const {r}=await simulate([503],{budget:1,redirect:true});
    assert.equal(r.failure?.code,"EXECUTION_LIMIT");
});
test("temporary network errors retry",async()=>{
    for(const e of [new Error("Timed out"),Object.assign(new Error("private diagnostic"),{code:"ECONNRESET"})]){
        const {r,times}=await simulate([e,200]);
        assert.equal(r.status,"success");
        assert.equal(times.length,2);
    }
});
test("blocked or unknown network faults never repeat",async()=>{
    for(const e of [new BlockedRequestError("private diagnostic"),new Error("private diagnostic")]){
        const {times}=await simulate([e,200]);
        assert.equal(times.length,1);
    }
});
for(const provider of ["slack","discord","resend"]){
    test(provider+" never repeats on timeout",async()=>{
        const {r,times}=await simulate([Error("timeout"),200],{config:{provider,maxRetries:2,webhookUrl:"{{secrets.CHAT}}",apiKey:"{{secrets.KEY}}",to:"user@example.org",subject:"Test",text:"test"}});
        assert.equal(r.status,"failed");
        assert.equal(times.length,1);
    });
}
test("Postgres write never repeats",async()=>{
    const orig=dbClient.query;
    let calls=0;
    dbClient.query=async()=>{calls++;throw Error("timeout")};
    try{
        const {r}=await simulate([],{config:{provider:"postgres",connection:"{{secrets.DB}}",query:"INSERT INTO jobs (id) VALUES (1)",allowWrites:"true",maxRetries:2}});
        assert.equal(calls,1);
        assert.equal(r.status,"failed");
    }finally{dbClient.query=orig}
});
test("a generated graph cannot silently opt in",()=>{
    assert.throws(()=>applyResponse({nodes:[{id:"t",type:"trigger",label:"Start",data:start.config},{id:"h",label:"Request",type:"action",data:{provider:"http",url,method:"GET",maxRetries:2}}],edges:[{id:"e",...link}]}),/enable retries/);
});

test("a redirect shares one absolute timeout with the first hop",async t=>{
    let time=now;
    const timeouts:number[]=[];
    t.mock.method(Date,"now",()=>time);
    t.mock.method(https,"request",(_url:URL,options:{timeout:number},receive:(res:EventEmitter)=>void)=>{
        timeouts.push(options.timeout);
        const req=Object.assign(new EventEmitter(),{end(){
            time+=750;
            const redirect=timeouts.length===1;
            const res=Object.assign(new EventEmitter(),{
                statusCode:redirect?302:200,headers:redirect?{location:"/result"}:{}
            });
            receive(res);
            res.emit("end");
            req.emit("close");
        }});
        return req;
    });
    const result=await safeFetch(url,{timeoutMs:2000});
    assert.equal(result.status,200);
    assert.deepEqual(timeouts,[2000,1250]);
});
test("a late response cannot advance the workflow",async()=>{
    const {r,times}=await simulate([200],{timeout:1000,elapsed:1001});
    assert.equal(r.failure?.code,"EXECUTION_LIMIT");
    assert.deepEqual(times,[1000]);
    assert.ok(r.steps.slice(2).every(s=>s.status==="skipped"));
});
for(const last of [200,503]){
    test("three GETs ending in "+last+" produce exactly one downstream delivery",async t=>{
        const methods:string[]=[];
        let delivered="";
        t.mock.method(httpClient,"fetch",async (address:string,opts:{method:string;body:string})=>{
            methods.push(opts.method);
            if(opts.method==="POST")delivered=JSON.parse(opts.body).text;
            const status=opts.method==="POST"?200:methods.length===3?last:503;
            return {url:address,status,statusText:"",body:"",headers:{},truncated:false};
        });
        const h={id:"h",label:"HTTP",type:"action",config:{url,onFailure:"route",maxRetries:2}};
        const notify=(id:string,text:string)=>({id,type:"action",label:"Notify",config:{provider:"slack",text,webhookUrl:"{{secrets.CHAT}}"}});
        const r=await runWorkflow([start,h,notify("ok","done"),notify("err","failed {{h.error.attempt}}")],
            [link,{source:"h",target:"ok"},{source:"h",target:"err",sourceHandle:"error"}],
            {waitForRetry:async()=>{},secrets:{CHAT:"https://example.org/test"}});
        assert.deepEqual(methods,["GET","GET","GET","POST"]);
        assert.equal(delivered,last===200?"done":"failed 3");
        assert.equal(r.status,last===200?"success":"recovered");
    });
}

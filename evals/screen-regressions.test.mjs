// Reproduce the two Qwen screening failures without invoking a model or service.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { assist } from "../.test-build/eval/lib/ai/assistant.js";
import { applyResponse, fromCanvas, InvalidGraph } from "../.test-build/eval/lib/ai/graph.js";
import { placeNewSteps } from "../.test-build/eval/lib/ai/layout.js";
import { runWorkflow } from "../.test-build/eval/lib/engine/run.js";
import { httpClient, executeNode } from "../.test-build/eval/lib/engine/executors.js";
import { flattenConfig } from "../.test-build/eval/lib/engine/switch.js";

const fixtures = JSON.parse(readFileSync(new URL("screen-regressions.json",import.meta.url)));
const edit = fixtures["EDIT-05"], alert = fixtures["B-INV-09"];
async function replay(c,base) {
    let calls=0;
    const g=await assist(c.request,async()=>{
        assert.equal(++calls,1);
        return JSON.stringify(c.answer);
    },base);
    assert.equal(calls,1);
    return g;
}
test("EDIT-05 restores original nodes and moves the new delay out of the HTTP cell", async()=>{
    const base=fromCanvas(edit.currentWorkflow);
    const before=structuredClone(base);
    const g=await replay(edit,base);
    assert.deepEqual(base,before);
    for(const n of before.nodes) assert.deepEqual(g.nodes.find(x=>x.id===n.id),n);
    const wait=g.nodes.find(n=>n.data.provider==="delay");
    assert.equal(flattenConfig(wait.data).duration_ms,3000);
    for(const n of before.nodes) assert(Math.abs(wait.position.x-n.position.x)>=330 || Math.abs(wait.position.y-n.position.y)>=170);
    assert.deepEqual(g.edges.map(e=>[e.source,e.target]),[["trigger_1",wait.id],[wait.id,"http_1"]]);
});
test("near overlaps, repeated inserts and implicit canvas positions use distinct slots",()=>{
    const nodes=[undefined,{x:251,y:50},{x:251,y:50},{x:1000,y:500}].map((position,i)=>({id:String(i),position}));
    const graph={nodes};
    placeNewSteps(graph,{nodes:nodes.slice(0,1)});
    assert.deepEqual(nodes.map(n=>n.position?.x),[undefined,581,911,1000]);
    const before=structuredClone(graph);
    placeNewSteps(graph);
    assert.deepEqual(graph,before);
});
test("raw graph remains invalid, interactive alert adds just a local status result",async()=>{
    assert.throws(()=>applyResponse(alert.answer),InvalidGraph);
    const g=await replay(alert);
    assert.equal(g.nodes.length,5);
    assert.equal(g.edges.length,4);
    assert.match(g.message,/4xx.*5xx.*network/);
    assert.equal(g.edges.find(e=>e.label==="false").target,"no_alert");
    assert.equal(g.nodes.at(-1).data.provider,"json");
    assert.deepEqual(applyResponse(g),g);
});
test("missing alternative action or wrong condition is never guessed",async()=>{
    for(const c of [{...alert,request:alert.request+" Otherwise email support."},structuredClone(alert)]){
        if(c.request===alert.request) c.answer.nodes[2].data.parameters.condition="{{http_1.status}} == 200";
        await assert.rejects(assist(c.request,async()=>JSON.stringify(c.answer)),InvalidGraph);
    }
});
test("an already complete status graph remains unchanged",async()=>{
    const complete=await replay(alert);
    const g=await replay({...alert,answer:complete});
    assert.equal(g.message,complete.message);
    assert.deepEqual(g.nodes,complete.nodes);
    assert.deepEqual(g.edges,complete.edges);
});
for(const status of [200,201,400,429,500,503,"timeout"]) test("simulated HTTP "+status,async()=>{
    const g=await replay(alert);
    const nodes=g.nodes.map(({id,type,label,data})=>({id,type,label,config:flattenConfig(data)}));
    const trace=[];
    const original=httpClient.fetch;
    httpClient.fetch=async url=>{
        if(status==="timeout") throw new Error("Simulated timeout");
        return {status,statusText:"",headers:{},url,body:"{}"};
    };
    try {
        const run=await runWorkflow(nodes,g.edges,{async executeStep(n,ctx){
            trace.push(n.config.provider);
            if(n.config.provider==="slack") return {output:{simulated:true}};
            assert(["schedule","http","if","json"].includes(n.config.provider));
            return executeNode(n,ctx);
        }});
        if(status===200 || status===201){
            assert.equal(run.status,"success",run.error);
            assert.deepEqual(trace,["schedule","http","if",status===200?"json":"slack"]);
        } else {
            assert.equal(run.status,"failed");
            assert.match(run.error,status==="timeout"?/Request timed out/:new RegExp("HTTP "+status));
            assert.equal(run.failure.category, status==="timeout" ? "timeout" : status===429 ? "rate_limit" : status===400 ? "http" : "service");
            assert.deepEqual(trace,["schedule","http"]);
        }
    } finally {httpClient.fetch=original;}
});

import test from "node:test";
import assert from "node:assert/strict";
import { assist } from "../../lib/ai/assistant";
import { Clarification } from "../../lib/ai/generate";
import { applyResponse, fromCanvas, InvalidGraph, type Graph } from "../../lib/ai/graph";
import { httpReview } from "../../lib/ai/http-review";

function fixture(method = "GET", maxRetries = 2): Graph {
    return { nodes: [
        { id:"t", type:"trigger", label:"Start", data:{provider:"manual"} },
        { id:"h", type:"action", label:"Inventory", data:{provider:"http",parameters:{
            method, maxRetries, url:"https://example.org/items?key=private", onFailure:"route" }} },
        { id:"n", type:"action", label:"Normal", data:{provider:"json",mapping:{ok:true}} },
        { id:"f", type:"action", label:"Alert", data:{provider:"slack",webhookUrl:"{{secrets.OPS}}",text:"{{h.error.message}}"} }
    ], edges: [
        {id:"a",source:"t",target:"h"}, {id:"b",source:"h",target:"n",label:"success"},
        {id:"c",source:"h",target:"f",label:"error"}
    ]};
}
const prompt = "Retry twice and alert Slack on failure";
const ask = (g: Graph, text = prompt) => assist(text, async()=>JSON.stringify(g));
for (const method of ["GET","HEAD"]) test(method+" recovery proposed with safe review summary",async()=>{
    const g = await ask(fixture(method));
    const review = httpReview(undefined,g);
    assert.equal(review.length,1);
    assert.match(review[0],/3 attempts maximum/);
    assert.match(review[0],/Alert \(slack\)/);
    assert.doesNotMatch(review[0],/private|OPS/);
});
for (const method of ["POST","DELETE","PATCH","PUT"])
    test(method+" cannot repeat",async()=>assert.rejects(ask(fixture(method)),InvalidGraph));
test("unrequested retries and negation do not authorize a proposal", async()=>{
    for (const q of ["Add an error alert","Do not retry, alert on error"])
        await assert.rejects(ask(fixture(),q),Clarification);
});
test("retry alone cannot add a failure branch",async()=>assert.rejects(ask(fixture(),"Retry twice"),Clarification));
test("reject duplicate, missing and shared handlers",async()=>{
    for (const mode of ["duplicate","missing","shared"]) {
        const g=fixture();
        if (mode==="missing") g.edges.pop();
        else g.edges.push({id:"d",source:mode==="shared"?"n":"h",target:"f",label:mode==="shared"?null:"error"});
        await assert.rejects(ask(g),InvalidGraph);
    }
});
test("invalid retry counts cannot reach approval",async()=>{
    for (const n of [-1,1.5,3]) await assert.rejects(ask(fixture("GET",n)),InvalidGraph);
});
test("manual canvas labels survive an unrelated edit without a new prompt",async()=>{
    const g=fixture();
    const base=fromCanvas({nodes:g.nodes,edges:g.edges.map(e=>({...e,sourceHandle:e.label,label:null}))});
    const edit={operations:[{type:"update_node",nodeId:"n",changes:{label:"Stock"}}]};
    const next=await assist("Rename Normal to Stock",async()=>JSON.stringify(edit),base);
    assert.deepEqual(httpReview(base,next),[]);
    assert.equal(next.edges[2].label,"error");
});
test("review handler edits and removal of recovery",()=>{
    const g=fixture(),changed=fixture();
    changed.nodes[3].data.text="new";
    assert.equal(httpReview(g,changed).length,1);
    assert.equal(httpReview(g,{nodes:[],edges:[]}).length,1);
});
test("unreviewed generation remains locked",()=>{
    assert.throws(()=>applyResponse(fixture()),InvalidGraph);
    assert.throws(()=>applyResponse(fixture("GET",0)),InvalidGraph);
});

test("never guess or silently increase a retry count",async()=>{
    for (const q of ["Retry once on failure", "Retry on failure", "Retry 3 times on failure"])
        await assert.rejects(ask(fixture(),q),Clarification);
    await ask(fixture("GET",1),"Add one retry and a failure alert");
});
test("an edit to enable retries is a proposal, leaving the original untouched",async()=>{
    const base=fixture("GET",0);
    const edit={operations:[{type:"update_node",nodeId:"h",changes:{data:fixture().nodes[1].data}}]};
    const next=await assist("Retry inventory twice",async()=>JSON.stringify(edit),base);
    assert.equal(httpReview(base,next).length,1);
    assert.deepEqual(base,fixture("GET",0));
});
test("demo cannot enable HTTP recovery",async()=>{
    await assert.rejects(assist(prompt,async()=>JSON.stringify(fixture()),undefined,true),InvalidGraph);
});

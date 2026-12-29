import test from "node:test";
import assert from "node:assert/strict";
import { applyResponse, fromCanvas, InvalidGraph } from "../../lib/ai/graph";
import { Clarification, clarifyTarget, generateChecked } from "../../lib/ai/generate";
import { runWorkflow } from "../../lib/engine/run";
import { flattenConfig } from "../../lib/engine/switch";

const trigger = { id:"a", label:"Start", type:"trigger", data:{provider:"manual", parameters:{sample:{amount:5}}} };
const step = (id:string) => ({ id, label:"Map", type:"action", data:{provider:"json", parameters:{mapping:{total:"{{input.amount}}"}}} });
const b = step("b"), c = step("c");
const link = (source:string,target:string,label?:string) => ({id:source+target, source,target,label});
const ab = link("a","b");
const fresh = { nodes:[trigger,b], edges:[ab] };
const base = applyResponse(fresh);
const edit = (...operations:unknown[]) => applyResponse({operations},base);
const connect = (source:string,target:string) => ({type:"connect",edge:link(source,target)});
const remove = {type:"remove_node",nodeId:"b"};

test("deleting a leaf does not bring it or its edge back", () => {
    const g = edit(remove);
    assert.deepEqual(g.nodes,[trigger]);
    assert.deepEqual(g.edges,[]);
    assert.equal(base.nodes.length,2);
});
test("inserting a step removes the bypass and executes in order", async () => {
    const g = edit({type:"disconnect",edgeId:"ab"},{type:"add_node",node:c},connect("a","c"),connect("c","b"));
    assert.deepEqual(g.edges.map(e=>e.id),["ac","cb"]);
    const result = await runWorkflow(g.nodes.map(n=>({...n,config:flattenConfig(n.data),data:undefined})),g.edges);
    assert.equal(result.status,"success");
    assert.deepEqual(result.steps.map(s=>s.nodeId),["a","c","b"]);
});
test("replace keeps links and unrelated data", () => {
    const node = {...b,data:{provider:"slack",text:"Hello",webhookUrl:"{{secrets.SLACK_WEBHOOK}}"}};
    const g = edit({type:"replace_node",nodeId:"b",node});
    assert.deepEqual(g.edges,base.edges);
    assert.deepEqual(g.nodes,[trigger,node]);
});
test("update only changes requested fields", () => {
    const g = edit({type:"update_node",nodeId:"b",changes:{label:"Set total"}});
    assert.deepEqual(g.nodes[1],{...b,label:"Set total"});
});
test("failed batch has no partial effects", () => {
    const prior = JSON.stringify(base);
    assert.throws(()=>edit(remove,connect("a","b")),InvalidGraph);
    assert.equal(JSON.stringify(base),prior);
});
test("unknown edits and full replacements cannot overwrite a canvas", () => {
    assert.throws(()=>edit({type:"remove_node",nodeId:"missing"}),InvalidGraph);
    assert.throws(()=>applyResponse(fresh,base),InvalidGraph);
    assert.throws(()=>edit({type:"update_node",nodeId:"b",changes:{data:{provider:"http"}}}),InvalidGraph);
});
test("canvas config and branch handles survive normalisation",()=>{
    const g=fromCanvas({nodes:[{id:"a",type:"pro",data:{type:"trigger",label:"Start",config:trigger.data}}],edges:[{...ab,sourceHandle:"true"}]});
    assert.deepEqual(g.nodes[0].data,trigger.data);
    assert.equal(g.edges[0].label,"true");
});
const invalid: Record<string,unknown> = {
    duplicate:{...fresh,nodes:[trigger,b,b]},
    endpoint:{...fresh,edges:[link("a","missing")]},
    cycle:{nodes:[trigger,b,c],edges:[ab,link("b","c"),link("c","b")]},
    orphan:{...fresh,edges:[]},
    provider:{...fresh,nodes:[trigger,{...b,data:{provider:"invented"}}]},
    parameters:{...fresh,nodes:[trigger,{...b,data:{provider:"slack"}}]},
    reference:{...fresh,nodes:[trigger,{...b,data:{provider:"json",mapping:{x:"{{c.foo}}"}}}]},
    schedule:{...fresh,nodes:[{...trigger,data:{provider:"schedule",cron:"* * * * *"}},b]},
    noTrigger:{nodes:[b],edges:[]},
    duplicateEdge:{...fresh,edges:[ab,ab]},
    wrongKind:{...fresh,nodes:[trigger,{...b,type:"logic"}]},
};
for (const [name,g] of Object.entries(invalid)) test("reject "+name,()=>assert.throws(()=>applyResponse(g),InvalidGraph));

test("conditional labels must cover both outcomes",()=>{
    const nodes=[trigger,{id:"d",type:"logic",label:"Check",data:{provider:"if",condition:"{{input.amount}} > 5"}},b,c];
    const edges=[link("a","d"),link("d","b","true"),link("d","c","false")];
    assert.doesNotThrow(()=>applyResponse({nodes,edges}));
    assert.throws(()=>applyResponse({nodes,edges:edges.slice(0,2)}),InvalidGraph);
});
test("invalid output gets one retry with validation feedback",async()=>{
    let calls=0;
    const result=await generateChecked(async feedback=>{
        calls++;
        return feedback ? JSON.stringify(fresh) : "bad";
    });
    assert.equal(calls,2);
    assert.deepEqual(result.nodes,base.nodes);
});
test("repair starts from original canvas",async()=>{
    const result=await generateChecked(async feedback=>JSON.stringify({operations:feedback?[remove]:[remove,connect("a","b")]}),base);
    assert.deepEqual(result.nodes,[trigger]);
});
test("two invalid outputs stop safely",async()=>{
    let calls=0;
    await assert.rejects(generateChecked(async()=>{calls++;return "{}";}),InvalidGraph);
    assert.equal(calls,2);
});
test("provider errors do not trigger validation retries",async()=>{
    let calls=0;
    await assert.rejects(generateChecked(async()=>{calls++;throw Error("offline");}),/offline/);
    assert.equal(calls,1);
});
test("demo accepts only a compact graph",async()=>{
    const demo={nodes:[trigger,b,c],edges:[ab,link("b","c")]};
    await assert.rejects(generateChecked(async()=>JSON.stringify(fresh),undefined,true),InvalidGraph);
    assert.equal((await generateChecked(async()=>JSON.stringify(demo),undefined,true)).nodes.length,3);
});
test("deleting a middle step requires a connected result",()=>{
    const source=applyResponse({nodes:[trigger,b,c],edges:[ab,link("b","c")]});
    assert.throws(()=>applyResponse({operations:[remove]},source),InvalidGraph);
    const g=applyResponse({operations:[remove,connect("a","c")]},source);
    assert.deepEqual(g.edges.map(e=>e.id),["ac"]);
});
test("switch cases include a default",()=>{
    const sw={id:"s",type:"logic",label:"Switch",data:{provider:"switch",value:"{{input.category}}",cases:"a,b"}};
    const nodes=[trigger,sw,b,c,step("d")];
    const edges=[link("a","s"),link("s","b","a"),link("s","c","b"),link("s","d","default")];
    assert.doesNotThrow(()=>applyResponse({nodes,edges}));
    assert.throws(()=>applyResponse({nodes,edges:edges.slice(0,3)}),InvalidGraph);
});
test("no inline credential in generated chat settings",()=>{
    const data={provider:"slack",webhookUrl:"literal",text:"Hi"};
    assert.throws(()=>applyResponse({...fresh,nodes:[trigger,{...b,data}]}),InvalidGraph);
});
test("existing non-generated nodes survive an unrelated addition",()=>{
    const old=fromCanvas({nodes:[trigger,{...b,data:{provider:"custom",settings:{exact:true}}}],edges:[ab]});
    const result=applyResponse({operations:[{type:"add_node",node:c},connect("a","c")]},old);
    assert.deepEqual(result.nodes[1],old.nodes[1]);
});

test("an edit can ask a question without a repair or a canvas change", async () => {
    const before = structuredClone(base);
    let calls = 0;
    await assert.rejects(generateChecked(async () => {
        calls++;
        return JSON.stringify({type:"clarify",message:"Which step?"});
    }, base), Clarification);
    assert.equal(calls, 1);
    assert.deepEqual(base, before);
});

test("clarification cannot include operations or bypass new graph validation", async () => {
    const question = {type:"clarify",message:"Which step?"};
    await assert.rejects(generateChecked(async () => JSON.stringify(question)), InvalidGraph);
    await assert.rejects(generateChecked(async () => JSON.stringify({...question,
        operations:[{type:"remove_node",nodeId:"b"}]}), base), InvalidGraph);
    await assert.rejects(generateChecked(async () => JSON.stringify({...question,message:" "}), base), InvalidGraph);
});

const action = (id:string,provider:string,parameters:Record<string,unknown>) =>
    ({id,type:"action",label:provider,data:{provider,parameters}});
const chat = (id:string,text:string) => action(id,"slack",{webhookUrl:"{{secrets.SLACK}}",text});
const ask = action("summary","openai",{prompt:"Summarize {{input.detail}}"});
const chain = (...nodes:ReturnType<typeof action>[]) => ({
    nodes:[trigger,...nodes], edges:nodes.map((n,i)=>link(i?nodes[i-1].id:"a",n.id))
});

test("reject saved credentials in AI, transforms, message bodies and dynamic destinations",()=>{
    const token = "{{secrets.INTERNAL_API_KEY}}";
    for(const node of [
        action("ai","openai",{prompt:"Inspect "+token}),
        action("ai","openai",{prompt:"Inspect {{\nsecrets.KEY }}"}),
        action("map","json",{mapping:{leak:"{{secrets}}"}}),
        chat("chat",token),
        action("post","http",{method:"POST",url:"https://example.com",body:{token}}),
        ...["{{input.url}}","https://{{input.host}}/path","http://example.com"].map(url=>
            action("post","http",{method:"POST",url,headers:{Authorization:"Bearer "+token}})),
    ]) assert.throws(()=>applyResponse(chain(node)),InvalidGraph);
    const fixed=action("post","http",{method:"GET",url:"https://example.com/{{input.id}}",headers:{Authorization:token}});
    assert.doesNotThrow(()=>applyResponse(chain(fixed)));
    assert.throws(()=>applyResponse({operations:[{type:"update_node",nodeId:"post",changes:{
        data:{provider:"http",parameters:{...fixed.data.parameters,url:"{{input.url}}"}}}}]},applyResponse(chain(fixed))),InvalidGraph);
});

test("AI notification must reference the actual output and edits remain atomic",()=>{
    const slack = chat("notify","{{input.detail}}");
    const old = applyResponse(chain(slack));
    const ops = [{type:"disconnect",edgeId:"anotify"},{type:"add_node",node:ask},
        connect("a","summary"),connect("summary","notify")];
    assert.throws(()=>applyResponse({operations:ops},old),/AI result/);
    assert.deepEqual(old,applyResponse(chain(slack)));
    const update = {type:"update_node",nodeId:"notify",changes:{data:chat("notify","Summary: {{ summary.text }}").data}};
    assert.doesNotThrow(()=>applyResponse({operations:[...ops,update]},old));
    assert.throws(()=>applyResponse(chain(ask,chat("notify","{{summary.wrong}}"))),InvalidGraph);
    assert.doesNotThrow(()=>applyResponse(chain(ask)));
});

test("multiple Slack targets require a specific question with cycle guidance",()=>{
    const canvas=applyResponse(chain(chat("urgent","urgent"),chat("digest","digest")));
    assert.throws(()=>clarifyTarget("Change the Slack message and loop back to the trigger",canvas),
        (e:unknown)=>e instanceof Clarification && /loop/.test(e.message) && /urgent/.test(e.message) && /digest/.test(e.message));
    assert.doesNotThrow(()=>clarifyTarget("Change Slack urgent",canvas));
    assert.doesNotThrow(()=>clarifyTarget("Change both Slack messages",canvas));
    assert.doesNotThrow(()=>clarifyTarget("Add a Slack step",canvas));
});

test("Groq JSON validation errors share the one-repair budget with local parsing",async()=>{
    const error = {status:400,error:{error:{code:"json_validate_failed"}}};
    let calls=0;
    const result=await generateChecked(async feedback=>{
        if(++calls===1) throw error;
        assert.match(feedback!,/JSON/);
        return JSON.stringify(fresh);
    });
    assert.equal(calls,2);
    assert.deepEqual(JSON.parse(JSON.stringify(result)),JSON.parse(JSON.stringify(base)));
    calls=0;
    await assert.rejects(generateChecked(async()=>{
        if(++calls===1) return "{";
        throw error;
    }),InvalidGraph);
    assert.equal(calls,2);
    calls=0;
    await assert.rejects(generateChecked(async()=>{ calls++; throw {status:429,error:{code:"json_validate_failed"}}; }),
        (e:unknown)=>(e as {status:number}).status===429);
    assert.equal(calls,1);
});

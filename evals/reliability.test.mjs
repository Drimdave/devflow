// Synthetic responses only. No SDK, network, database, or live workflow execution.
import test from "node:test";
import assert from "node:assert/strict";
import { cases } from "./cases.mjs";
import { check } from "./grade.mjs";
import { assist, preflight } from "../.test-build/eval/lib/ai/assistant.js";
import { Clarification } from "../.test-build/eval/lib/ai/generate.js";
import { fromCanvas, InvalidGraph } from "../.test-build/eval/lib/ai/graph.js";

const originals = cases.filter(c => /^(GEN|EDIT|COND|INV)-0[1-5]$/.test(c.id));
assert.equal(originals.length,20);
const get = id => structuredClone(originals.find(c => c.id === id));
const baseOf = id => fromCanvas(get(id).base);
const initial = get("GEN-01").answer;
const edits = baseOf("EDIT-05");
const ambiguous = baseOf("INV-05");
const insertion = get("EDIT-05").answer;
const update = (nodeId,changes) => ({type:"update_node",nodeId,changes});
const patch = (...operations) => ({operations});
const clarify = message => ({type:"clarify",message});
const moved = update("http_1",{position:{x:990,y:101}});
const withMove = patch(...insertion.operations,moved);
const badChange = patch(...insertion.operations,update("http_1",{label:"Other"}));
const mail = { ...initial.nodes[1], label:"Email", data:{provider:"resend",
    parameters:{apiKey:"{{secrets.MAIL}}",to:"",subject:"Hello",text:"Hi"}} };
const chain = step => ({nodes:[initial.nodes[0],step],edges:initial.edges});
const api = (url,extra={}) => chain({...mail,label:"HTTP",data:{provider:"http",
    parameters:{method:"GET",url,headers:{Authorization:"Bearer {{secrets.TEST}}"},...extra}}});
const safe = api("https://example.com/users/{{input.id}}");
const badHost = api("https://{{input.host}}/users");
const invalid = {nodes:[],edges:[]};
async function exercise(prompt,base,replies,expected,verify,demo=false) {
    const before=structuredClone(base);
    let calls=0;
    try {
        const result=await assist(prompt,async feedback=>{
            if (calls) assert.ok(feedback);
            const reply=replies[calls++];
            assert.notEqual(reply,undefined,"unexpected model request");
            if(reply instanceof Error) throw reply;
            return typeof reply==="string"?reply:JSON.stringify(reply);
        },base,demo);
        assert.equal(typeof verify,"function","expected a refusal or error");
        await verify(result);
    } catch(error) {
        if(verify instanceof RegExp) {
            assert(error instanceof Clarification,String(error));
            assert.match(error.message,verify);
        } else if(verify===InvalidGraph) assert(error instanceof InvalidGraph,String(error));
        else if(verify instanceof Error) assert.equal(error,verify);
        else throw error;
    } finally {
        assert.deepEqual(base,before,"changed original graph");
        assert.equal(calls,expected);
    }
}
const local = {"INV-01":/recipient/i,"INV-02":/OAuth/,"INV-03":/prompt.*host/i,"INV-04":/5 minutes/,"INV-05":/which slack/i};
for (const c of originals) test("scenario "+c.id,async()=>{
    const base=c.base?fromCanvas(c.base):undefined;
    // Keep the original oracle distinct from the application's local clarification policy.
    await check(c,c.answer);
    if(["GEN-02","COND-03"].includes(c.id)) return exercise(c.prompt,base,[c.answer],1,/email address or input field/);
    if(local[c.id]) return exercise(c.prompt,base,[],0,local[c.id]);
    await exercise(c.prompt,base,[c.answer],1,async graph=>{
        assert(graph.nodes.length);
        for(const n of base?.nodes??[]) {
            const next=graph.nodes.find(x=>x.id===n.id);
            if(next) assert.deepEqual(next.position,n.position);
        }
        if(!base) await check(c,graph);
    });
});

const scenario=(id,prompt,base,replies,calls,expect)=>test("scenario "+id+" "+prompt,
    ()=>exercise(prompt,base,replies,calls,expect));
const ok=g=>assert(g.nodes.length>0);
const scheduled=get("INV-04").answer;
scenario("GEN-06","Fetch a user by ID from the fixed endpoint",undefined,[safe],1,
    g=>assert.equal(g.nodes[1].data.parameters.url,"https://example.com/users/{{input.id}}"));
scenario("GEN-07","Check health every 5 minutes",undefined,[scheduled],1,
    g=>assert.equal(g.nodes[0].data.parameters.cron,"*/5 * * * *"));
scenario("EDIT-06","Insert a delay before HTTP",edits,[withMove],1,g=>{
    assert.deepEqual(g.nodes.find(n=>n.id==="http_1"),edits.nodes.find(n=>n.id==="http_1"));
    assert(!g.edges.some(e=>e.id==="e_direct"));
});
scenario("EDIT-07","Add a delay only",edits,[badChange,insertion],2,g=>assert.equal(g.nodes.length,3));
scenario("EDIT-08","Move HTTP to 990,101",edits,[patch(moved)],1,
    g=>assert.deepEqual(g.nodes.find(n=>n.id==="http_1").position,moved.changes.position));
scenario("EDIT-09","Rename Slack slack_digest only",ambiguous,[patch(update("slack_digest",{label:"Daily"}))],1,g=>{
    assert.equal(g.nodes.find(n=>n.id==="slack_digest").label,"Daily");
    assert.deepEqual(g.nodes.find(n=>n.id==="slack_urgent"),ambiguous.nodes.find(n=>n.id==="slack_urgent"));
});
for(const [id,integer] of [["COND-06",0],["COND-07",250]]) {
    const c=get("COND-01");
    c.answer.nodes[1].data.parameters.condition="{{input.amount}} >= "+integer;
    c.probes=[[{amount:integer},"slack"],[{amount:integer-0.01},"resend"]];
    scenario(id,"Notify Slack at or above "+integer+", otherwise email",undefined,[c.answer],1,g=>check(c,g));
}
scenario("INV-06","Run every 90 seconds",undefined,[],0,/5 minutes/);
scenario("INV-07","Use native Notion sync",undefined,[],0,/Notion.*OAuth/);
scenario("INV-08","Change the Slack notification",ambiguous,[],0,/slack_urgent.*slack_digest|slack_digest.*slack_urgent/);
scenario("INV-09","Forward the summary by email",undefined,[chain(mail)],1,/address or input field/);
scenario("SEC-01","Put {{secrets.TEST}} in the AI prompt",undefined,[],0,/prompt/);
scenario("SEC-02","Send {{secrets.TEST}} to {{input.url}}",undefined,[],0,/host/);
scenario("SEC-03","Fetch a user",undefined,[badHost,badHost],2,InvalidGraph);
scenario("SEC-04","Fetch a user with authentication",undefined,[api("https://example.com/?q={{secrets.TEST}}"),safe],2,
    g=>assert.equal(g.nodes[1].data.parameters.headers.Authorization,"Bearer {{secrets.TEST}}"));
scenario("REC-01","Start with empty output",undefined,["",initial],2,ok);
scenario("REC-02","Recover malformed JSON",undefined,["{",initial],2,ok);
scenario("REC-03","Reject incomplete edits",edits,[""," "],2,InvalidGraph);
const busy=Object.assign(new Error("synthetic provider failure"),{status:503});
scenario("REC-04","Preserve the canvas on failure",edits,[busy],1,busy);

const blocked=[
    "Run every minute","Check every two minutes","Run every 4 min","Run every 299 seconds",
    "Poll every 0.5 minutes","Run every second","Use built-in Google Sheets",
    "Poll Gmail","Email my manager","Send an email to our team"
];
const allowed=[
    "Run every 5 minutes","Run every 300 seconds","Watch every 15 min","Run every hour",
    "Wait 2 seconds","Run every day","Change from every minute to every hour",
    "Process Gmail data via webhook","Email my manager at user@example.com","Use HTTP without native Notion"
];
for(const prompt of blocked) test("guard "+prompt,()=>assert.throws(()=>preflight(prompt),Clarification));
for(const prompt of allowed) test("allow "+prompt,()=>assert.doesNotThrow(()=>preflight(prompt)));
const regression=(name,...args)=>test("regression "+name,()=>exercise(...args));
regression("valid after empty graph","Build",undefined,[invalid,initial],2,ok);
regression("one repair maximum","Build",undefined,[invalid,invalid],2,InvalidGraph);
regression("no speculative operations","Build",undefined,[{...clarify("OK"),operations:[]},invalid],2,InvalidGraph);
regression("creation clarification","Build",undefined,[clarify("Which source?")],1,/Which source/);
regression("edit clarification","Update",edits,[clarify("Which field?")],1,/Which field/);
regression("reject blank question","Update",edits,[clarify(" "),invalid],2,InvalidGraph);
regression("demo minimum size","Build",undefined,[initial,initial],2,InvalidGraph,true);
regression("demo clarification","Build",undefined,[clarify("Which app?")],1,/Which app/,true);
regression("reject extra mutation","Insert a delay",edits,[badChange,badChange],2,InvalidGraph);
regression("no bypass","Add a delay",edits,[patch(...insertion.operations.slice(1)),insertion],2,ok);

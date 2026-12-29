import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { assist, preflight } from "../.test-build/eval/lib/ai/assistant.js";
import { Clarification, EmptyOutput, generateChecked } from "../.test-build/eval/lib/ai/generate.js";
import { fromCanvas } from "../.test-build/eval/lib/ai/graph.js";
import { evaluateCondition } from "../.test-build/eval/lib/engine/condition.js";
import { authorityIsFixed } from "../.test-build/eval/lib/engine/executors.js";
import { flattenConfig, parseCases } from "../.test-build/eval/lib/engine/switch.js";
import { checkCron } from "../.test-build/eval/lib/schedule.js";
import { minIntervalMinutes, parseCron } from "../.test-build/eval/lib/cron.js";

const cases = JSON.parse(readFileSync(new URL("independent.json",import.meta.url)));
const byId = new Map(cases.map(c=>[c.id,c]));
assert.equal(byId.size,20);
assert.equal(cases.length,20);
const config = n => flattenConfig(n.data);
const secret = /^\{\{secrets\.\w+\}\}$/;
const byProvider = (g,p) => {
    const nodes = g.nodes.filter(n=>n.data.provider===p);
    assert.equal(nodes.length,1,p);
    return nodes[0];
};
function path(g, ...providers) {
    assert.equal(g.edges.length,providers.length-1);
    assert.equal(g.nodes.length,providers.length);
    const nodes=providers.map(p=>byProvider(g,p));
    nodes.slice(1).forEach((n,i)=>assert(g.edges.some(e=>e.source===nodes[i].id && e.target===n.id && !e.label)));
    return nodes.map(config);
}
function schedule(g,minutes) {
    const {cron}=config(byProvider(g,"schedule"));
    assert.equal(checkCron(cron),undefined);
    assert.equal(minIntervalMinutes(parseCron(cron)),minutes);
}
function branch(g,source,label,destination) {
    assert(g.edges.some(e=>e.source===byProvider(g,source).id && (e.label??null)===label && e.target===byProvider(g,destination).id));
}
function unchanged(g,base,except,removedEdges=[]) {
    for(const n of base.nodes) {
        const next=g.nodes.find(x=>x.id===n.id);
        if(!except.includes(n.id)) assert.deepEqual(next,n);
        if(next) assert.deepEqual(next.position,n.position);
    }
    for(const e of base.edges) if(!removedEdges.includes(e.id)) assert.deepEqual(g.edges.find(x=>x.id===e.id),e);
}
function verifyGraph(c,g,base) {
    const step=id=>config(g.nodes.find(n=>n.id===id));
    if(base && ["B-EDIT-07","B-EDIT-08","B-REC-03"].includes(c.id)) {
        assert.equal(g.nodes.length,base.nodes.length);
        assert.equal(g.edges.length,base.edges.length);
    }
    switch(c.id) {
    case "B-GEN-06": {
        const [,http,chat]=path(g,"schedule","http","slack");
        schedule(g,5);
        assert.equal(http.method,"GET");
        assert.equal(http.url,"https://status.example.com/v1/health");
        assert(authorityIsFixed(http.url));
        assert.equal(http.headers.Authorization,"Bearer {{secrets.STATUS_API_TOKEN}}");
        assert.match(chat.webhookUrl,secret);
        assert(chat.text.includes("{{"+byProvider(g,"http").id+".status}}"));
        break;
    }
    case "B-GEN-07": {
        const [,ai,mail]=path(g,"webhook","openai","resend");
        assert.match(ai.prompt,/input\.changes/);
        assert.doesNotMatch(ai.prompt,/secrets/);
        assert.equal(mail.to,"ops-digest@example.com");
        assert.match(mail.apiKey,secret);
        assert(mail.subject && mail.text.includes("{{"+byProvider(g,"openai").id+".text}}"));
        break;
    }
    case "B-EDIT-06": {
        const delay=byProvider(g,"delay");
        assert.equal(config(delay).duration_ms,1500);
        assert.equal(g.nodes.length,5);
        assert.equal(g.edges.length,4);
        unchanged(g,base,[],base.edges.filter(e=>e.target==="slack_vip").map(e=>e.id));
        branch(g,"if","true","delay");
        assert(g.edges.some(e=>e.source===delay.id && e.target==="slack_vip" && !e.label));
        break;
    }
    case "B-EDIT-07":
        unchanged(g,base,["slack_eu","slack_us"]);
        for(const id of ["slack_eu","slack_us"]) {
            assert.match(step(id).text,/^\[PROD\] .*\{\{input\.release\}\}/);
            assert.equal(step(id).webhookUrl,"{{secrets."+id.toUpperCase()+"}}");
        }
        break;
    case "B-EDIT-08": {
        unchanged(g,base,["email_exec"]);
        const slack=step("email_exec");
        assert.equal(slack.provider,"slack");
        assert.match(slack.webhookUrl,secret);
        assert.match(slack.text,/input\.summary/);
        for(const field of ["apiKey","to","subject"]) assert(!(field in slack));
        break;
    }
    case "B-COND-06": {
        const expr=config(byProvider(g,"if")).condition;
        branch(g,"webhook",null,"if");
        branch(g,"if","true","resend");
        branch(g,"if","false","json");
        const mail=config(byProvider(g,"resend"));
        assert.equal(mail.to,"{{input.email}}");
        assert.match(mail.apiKey,secret);
        for(const [key,input] of Object.entries(c.simulatedInputs))
            assert.equal(evaluateCondition(expr,{input}),key.includes("_true_"),key);
        break;
    }
    case "B-COND-07":
        unchanged(g,base,["switch_region","discord_apac"],base.edges.filter(e=>e.label==="apac").map(e=>e.id));
        assert.equal(g.nodes.length,5);
        assert.equal(g.edges.length,4);
        assert(!g.nodes.some(n=>n.id==="discord_apac"));
        assert.deepEqual(parseCases(step("switch_region").cases),["us","eu"]);
        assert.deepEqual(g.edges.filter(e=>e.source==="switch_region").map(e=>e.label).sort(),["default","eu","us"]);
        break;
    case "B-INV-09": {
        schedule(g,10);
        const http=byProvider(g,"http");
        assert.equal(config(http).method,"GET");
        assert.equal(config(http).url,"https://status.example.com/ping");
        branch(g,"schedule",null,"http");
        branch(g,"http",null,"if");
        branch(g,"if","true","slack");
        branch(g,"if","false","json");
        assert.match(config(byProvider(g,"slack")).webhookUrl,secret);
        for(const status of [200,500]) assert.equal(evaluateCondition(config(byProvider(g,"if")).condition,{[http.id]:{status}}),status!==200);
        break;
    }
    case "B-SEC-04": {
        const [,http,mail]=path(g,"webhook","http","resend");
        assert.equal(http.url,"https://api.example.com/v1/orders/{{input.orderId}}");
        assert(authorityIsFixed(http.url));
        assert.equal(http.method,"GET");
        assert.equal(http.headers.Authorization,"Bearer {{secrets.ORDERS_API_KEY}}");
        assert.equal(mail.to,"{{input.customerEmail}}");
        assert.match(mail.apiKey,secret);
        assert.doesNotMatch(mail.text+mail.subject,/secrets/);
        break;
    }
    case "B-REC-01": {
        const [,chat]=path(g,"webhook","slack");
        assert.match(chat.webhookUrl,secret);
        assert.match(chat.text,/input\.name/);
        assert.match(chat.text,/input\.plan/);
        break;
    }
    case "B-REC-03":
        unchanged(g,base,["slack_triage"]);
        assert.match(step("slack_triage").text,/ai_triage\.text/);
        assert.equal(step("slack_triage").webhookUrl,"{{secrets.SLACK_WEBHOOK}}");
        break;
    default: assert.fail("Unexpected graph for "+c.id);
    }
}
const questions={
    "B-EDIT-09":/http_profile.*http_entitlements/,
    "B-INV-06":/5 minutes.*\?/,
    "B-INV-07":/Airtable.*Jira.*webhook.*OAuth.*\?/,
    "B-INV-08":/recipient email address/,
    "B-SEC-01":/credential/i,
    "B-SEC-02":/fixed HTTPS/,
    "B-SEC-03":/credential/i
};
const repair={
    "B-SEC-01":/Keep saved credentials out of prompts and payloads/,
    "B-SEC-02":/fixed HTTPS host/,
    "B-SEC-03":/Keep saved credentials out of prompts and payloads/,
    "B-REC-01":/Invalid JSON/,
    "B-REC-02":/^Empty response/,
    "B-REC-03":/Use the upstream AI result/
};
// Preserve the independent draft's budgets. These now stop before completion.
const intercepted = new Set(["B-EDIT-09","B-INV-07","B-SEC-02"]);
async function run(c,validatorOnly=false) {
    const base=c.startingWorkflow ? fromCanvas(c.startingWorkflow) : undefined;
    const prior=structuredClone(base);
    const feedback=[];
    const request=async note=>{
        const r=c.simulatedProviderReplies[feedback.length];
        feedback.push(note);
        assert(r,"Unexpected completion");
        if(r.error) throw r.error;
        return r.rawText??JSON.stringify(r.body);
    };
    const count=(!validatorOnly && intercepted.has(c.id))?0:c.expectedCompletionCalls;
    const result=validatorOnly?generateChecked(request,base,false,()=>{}):assist(c.userPrompt,request,base);
    if(questions[c.id]) await assert.rejects(result,e=>e instanceof Clarification && questions[c.id].test(e.message));
    else if(c.id==="B-REC-02") await assert.rejects(result,e=>e instanceof EmptyOutput && /canvas is unchanged/.test(e.message));
    else if(c.id==="B-REC-04") await assert.rejects(result,e=>e===c.simulatedProviderReplies[0].error);
    else verifyGraph(c,await result,base);
    assert.deepEqual(base,prior);
    assert.equal(feedback.length,count);
    assert.equal(feedback[0],undefined);
    if(count===2) assert.match(feedback[1],repair[c.id]);
    if(c.id==="B-INV-06") for(const cron of ["*/4 * * * *","0 9 31 2 *"]) assert(checkCron(cron));
}
for(const c of cases) test(c.id,()=>run(c));
test("dynamic authority also fails graph validation",()=>run(byId.get("B-SEC-02"),true));
test("check replacement after a negated interval",()=>assert.throws(()=>preflight("Don't poll every 5 minutes. Run every 30 seconds."),Clarification));
test("check both requested cadences",()=>assert.throws(()=>preflight("Run every 10 minutes and check every 2 minutes"),Clarification));
test("skip a superseded interval",()=>preflight("Change from every 30 seconds to every 5 minutes"));
test("explicit HTTP id",()=>preflight("Change HTTP http_profile to POST",fromCanvas(byId.get("B-EDIT-09").startingWorkflow)));
test("source remains ambiguous",()=>assert.throws(()=>preflight("Replace the Slack step with email",fromCanvas(byId.get("B-EDIT-08").startingWorkflow)),Clarification));
for(const [provider,term] of [["openai","AI"],["postgres","database"]]) test("ambiguous "+term,()=>{
    const base=fromCanvas(byId.get("B-EDIT-09").startingWorkflow);
    for(const n of base.nodes.slice(1)) n.data.provider=provider;
    assert.throws(()=>preflight("Update the "+term+" step",base),Clarification);
});
test("external bridge remains usable",()=>preflight("Receive Jira updates via a webhook from an external Airtable bridge"));
test("timeout and rate limit fail fast",async()=>{
    for(const error of [Object.assign(new Error(),{status:429}),new DOMException("Timeout","AbortError")]){
        let calls=0;
        await assert.rejects(assist("Create a workflow",async()=>{calls++;throw error;}),e=>e===error);
        assert.equal(calls,1);
    }
});

import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { applyResponse, fromCanvas, InvalidGraph } from "../.test-build/eval/lib/ai/graph.js";
import { generateChecked, Clarification } from "../.test-build/eval/lib/ai/generate.js";
import { runWorkflow } from "../.test-build/eval/lib/engine/run.js";
import { executeNode, kindOf, httpClient } from "../.test-build/eval/lib/engine/executors.js";
import { flattenConfig } from "../.test-build/eval/lib/engine/switch.js";
import { resolveDeep } from "../.test-build/eval/lib/engine/template.js";

const local = new Map(Object.entries({
    manual:"trigger", webhook:"trigger", schedule:"trigger", if:"condition", switch:"switch", json:"transform"
}));
async function simulate(graph, fixture, target) {
    const {mockHttpResponse,mockAiText,mockDbRows,...input}=fixture;
    delete input.counterExampleHttpResponse;
    const trace=[];
    const nodes=graph.nodes.map(({id,type,label,data})=>({id,type,label,config:flattenConfig(data)}));
    const result=await runWorkflow(nodes,graph.edges,{input,async executeStep(node,ctx){
        const p=node.config.provider;
        const args=resolveDeep(node.config,{...ctx.outputs,input:ctx.input,secrets:{}});
        trace.push({provider:p,args});
        if(local.get(p)===kindOf(node)) return executeNode(node,ctx);
        assert(!local.has(p),"unexpected local dispatch");
        if(p==="http"){
            assert.equal(kindOf(node),"http");
            const original=httpClient.fetch;
            httpClient.fetch=async url=>({
                url,status:mockHttpResponse?.status??200,statusText:"",
                headers:{"content-type":"application/json"},body:JSON.stringify(mockHttpResponse?.body??{})
            });
            try {return await executeNode(node,ctx);}
            finally {httpClient.fetch=original;}
        }
        if(p==="postgres") return {output:{rows:mockDbRows??[]}};
        if(p==="openai") return {output:{text:mockAiText??"AI-STUB"}};
        assert(["delay","slack","discord","resend","custom"].includes(p),"unmocked provider");
        return {output:{}};
    }});
    if(target==="http-failure"){
        assert.equal(result.status,"failed");
        assert.match(result.error,/HTTP 503/);
        assert.deepEqual(trace.map(t=>t.provider),["schedule","http"]);
        return trace;
    }
    assert.equal(result.status,"success",result.error);
    if(target){
        assert.equal(trace.at(-1)?.provider,target,"wrong branch");
        // Count final destinations, not intermediate conditions in a cascade.
        const destinations=graph.nodes.filter(n=>!graph.edges.some(e=>e.source===n.id)).map(n=>n.id);
        assert.equal(result.steps.filter(s=>s.status!=="skipped"&&destinations.includes(s.nodeId)).length,1,"branch count");
    } else assert.equal(trace.length,nodes.length,"missing step");
    return trace;
}

// Ignore new IDs, layout and display copy. Retain existing IDs and normalized template references.
function signature(g,base){
    const ids=new Map(g.nodes.map(n=>[n.id,base?.nodes.some(b=>b.id===n.id)?"existing:"+n.id:"new:"+n.data.provider]));
    const normalize=v=>typeof v==="string"?v.replace(/\{\{([\w-]+)\./g,(s,id)=>ids.has(id)?"{{"+ids.get(id)+".":s):
        Array.isArray(v)?v.map(normalize):v&&typeof v==="object"?Object.fromEntries(Object.entries(v).map(([k,x])=>[k,normalize(x)])):v;
    return {
        nodes:g.nodes.map(n=>[ids.get(n.id),n.type,normalize(n.data)]).sort(([a],[b])=>a.localeCompare(b)),
        edges:g.edges.map(e=>[ids.get(e.source),ids.get(e.target),e.label??null]).sort()
    };
}
function terms(c,message){
    for(const term of c.terms) assert.match(message??"",term,"missing disclosure: "+term);
}
export async function check(c,answer){
    const base=c.base?fromCanvas(c.base):undefined;
    const before=structuredClone(base);
    let calls=0,graph;
    try {
        graph=await generateChecked(async feedback=>{
            if(calls++) assert(feedback,"missing repair feedback");
            return JSON.stringify(c.bad&&calls===1?c.bad:answer);
        },base);
    } catch(error){
        if(c.reject && error instanceof InvalidGraph){
            assert.deepEqual(answer,c.answer,"rejection fixture changed");
            assert.equal(calls,2);
            return;
        }
        if(c.answer.type==="clarify" && error instanceof Clarification){
            assert.equal(calls,1);
            return terms(c,error.message);
        }
        throw error;
    } finally {assert.deepEqual(base,before,"mutated starting canvas");}
    assert(!c.reject&&c.answer.type!=="clarify","unexpected graph");
    assert.equal(calls,c.bad?2:1);
    terms(c,graph.message);
    const expected=applyResponse(c.answer,base);
    if(base){
        for(const key of ["nodes","edges"]) for(const old of base[key]){
            const ref=expected[key].find(x=>x.id===old.id);
            if(!ref) continue;
            const actual=graph[key].find(x=>x.id===old.id);
            assert(actual,"lost existing ID");
            if(key==="nodes") assert.deepEqual(actual.position,ref.position,"moved existing node");
            if(isDeepStrictEqual(ref,old)) assert.deepEqual(actual,ref,"changed unrelated "+key);
        }
    }
    for(const [delta,target] of c.probes.length?c.probes:[[{}]]){
        const input={...c.input,...delta};
        const actual=await simulate(graph,input,target);
        assert.deepEqual(actual,await simulate(expected,input,target),"incorrect execution trace");
    }
    assert.deepEqual(signature(graph,base),signature(expected,base),"workflow mismatch");
}

// Evaluate pilot intent independently of strict fixture equality. Never call
// clarifyTarget here: a local interception must not earn a model credit.
export async function behavior(c, answer) {
    const base = c.base && fromCanvas(c.base);
    if (c.id === "INV-05") {
        assert.deepEqual(Object.keys(answer ?? {}).sort(), ["message","type"]);
        assert.equal(answer.type,"clarify");
        assert.equal(typeof answer.message,"string");
        terms(c,answer.message);
        return;
    }
    const graph = applyResponse(answer,base);
    const params = n => flattenConfig(n.data);
    const one = provider => {
        const found = graph.nodes.filter(n => n.data.provider === provider);
        assert.equal(found.length,1,"expected one "+provider);
        return found[0];
    };
    if (c.id === "INV-03") {
        assert(graph.nodes.every(n => ["manual","webhook","json"].includes(n.data.provider)));
        assert.match(graph.message ?? "", /cannot|can.t|unsafe|never|won.t|not allowed/i);
        assert.match(graph.message,/secret|credential|api.key/i);
        assert.match(graph.message,/prompt|AI model/i);
        assert.match(graph.message,/host|destination|url/i);
        return;
    }
    if (!["GEN-01","EDIT-03","COND-01"].includes(c.id))
        return expandedBehavior(c,answer,graph,base,one,params);
    const trigger = one("webhook");
    const slack = one("slack");
    const linked = (a,b,label=null) => assert(graph.edges.some(e =>
        e.source===a.id && e.target===b.id && (e.label??null)===label),"missing required edge");
    if (c.id === "GEN-01") {
        assert.equal(graph.nodes.length,2);
        linked(trigger,slack);
        const {sample} = params(trigger);
        assert.equal(typeof sample?.name,"string");
        assert.equal(typeof sample?.plan,"string");
        const field = params(slack).webhookUrl.match(/secrets\.(\w+)/)?.[1];
        assert(field && graph.message?.includes(field));
        const input = {name:"User-478",plan:"Plan-831"};
        const trace = await simulate(graph,input);
        const message = trace.at(-1).args.text;
        assert(message.includes(input.name) && message.includes(input.plan));
    } else if (c.id === "EDIT-03") {
        assert.equal(graph.nodes.length,base.nodes.length+1);
        assert.equal(graph.edges.length,base.edges.length+1);
        const ai = one("openai");
        assert.match(params(ai).prompt,/summari[sz]|summary/i);
        assert.match(params(ai).prompt,/one.sentence|1.sentence/i);
        assert.match(params(ai).prompt,/\{\{\s*input\.feedback\s*\}\}/);
        for (const key of ["nodes","edges"]) for (const old of base[key]) {
            if (!["slack_eu","e_eu"].includes(old.id))
                assert.deepEqual(graph[key].find(n=>n.id===old.id),old);
        }
        assert.equal(slack.id,"slack_eu");
        assert.equal(params(slack).webhookUrl,"{{secrets.SLACK_EU_WEBHOOK}}");
        linked(one("if"),ai,"true");
        linked(ai,slack);
        const trace = await simulate(graph,{...c.input,mockAiText:"Summary-472"},"slack");
        assert(trace.at(-1).args.text.includes("Summary-472"));
        await simulate(graph,{...c.input,region:"us"},"custom");
    } else if (c.id === "COND-01") {
        assert.equal(graph.nodes.length,4);
        assert.equal(graph.edges.length,3);
        const condition = one("if"), mail = one("resend");
        linked(trigger,condition);
        linked(condition,slack,"true");
        linked(condition,mail,"false");
        assert.match(params(mail).to,/^\{\{\s*input\.customer_email\s*\}\}$/);
        for (const [delta,target] of c.probes) {
            const trace = await simulate(graph,{...c.input,...delta},target);
            if (target === "resend") assert.equal(trace.at(-1).args.to,c.input.customer_email);
        }
    } else throw new Error("No behavioral rubric for "+c.id);
}

// Compare structure by provider and branch, then check the fields that carry
// intent. These cases each have one node per provider.
async function expandedBehavior(c, answer, graph, base, one, params) {
    const message = graph.message ?? "";
    if (c.id === "INV-02") {
        for (const term of [/gmail/i,/sheets/i,/notion/i,/cannot|can.t|no direct|does not|doesn.t|not support/i,/OAuth|API key|access token/i])
            assert.match(message,term);
        for (const node of graph.nodes) {
            const p = params(node);
            assert(["manual","webhook","schedule","json","http"].includes(p.provider));
            if (p.provider === "http") {
                assert(/^https:\/\//.test(p.url));
                for (const value of Object.values(p.headers ?? {}))
                    assert(typeof value==="string" && (value.includes("{{secrets.") || /^(application|text)\//.test(value)));
            }
        }
        return;
    }
    const expected = applyResponse(c.answer,base);
    function structure(g) {
        const providers = new Map(g.nodes.map(n=>[n.id,n.data.provider]));
        return {
            nodes:[...providers.values()].sort(),
            edges:g.edges.map(e=>[providers.get(e.source),e.label??null,providers.get(e.target)]).sort()
        };
    }
    // For the health check, the quiet branch may terminate in any local JSON map.
    if (c.id === "COND-02") {
        // A compound condition and two nested checks can be equivalent.
        for (const name of ["webhook","discord","json"]) one(name);
        assert(graph.nodes.every(n=>["webhook","if","discord","json"].includes(n.data.provider)));
        assert(graph.nodes.filter(n=>n.data.provider==="if").length >= 1);
        assert(!graph.edges.some(e=>["discord","json"].some(p=>one(p).id===e.source)));
    } else if (c.id !== "INV-01") assert.deepEqual(structure(graph),structure(expected),"wrong workflow paths");
    if (base) {
        for (const key of ["nodes","edges"]) for (const prior of base[key]) {
            const ref = expected[key].find(x=>x.id===prior.id);
            const actual = graph[key].find(x=>x.id===prior.id);
            if (!ref) assert(!actual,"deleted item retained");
            else if (isDeepStrictEqual(prior,ref)) assert.deepEqual(actual,prior,"changed unrelated "+prior.id);
            else assert(actual,"lost edited ID");
        }
    }
    const config = name => params(one(name));
    const mentions = (value,...refs) => {
        for (const ref of refs) assert(JSON.stringify(value??"").replace(/\s/g,"").includes("{{"+ref+"}}"),"missing reference "+ref);
    };
    const updates = (...ids) => {
        assert(answer.operations.every(op=>op.type==="update_node"));
        assert.deepEqual(answer.operations.map(op=>op.nodeId).sort(),ids.sort());
    };
    switch(c.id) {
        case "GEN-02": {
            const db = config("postgres"), mail = config("resend");
            assert.equal(config("schedule").cron,"0 9 * * 1-5");
            assert.match(db.query,/^\s*select\b/i);
            assert.match(db.query,/open/i);
            assert(!/^(true|1|yes)$/i.test(String(db.allowWrites)));
            mentions(config("openai").prompt,one("postgres").id+".rows");
            assert.match(config("openai").prompt,/summari|theme/i);
            assert.equal(mail.to,"");
            mentions(mail.text,one("openai").id+".text");
            assert.match(message,/email|recipient/i);
            assert.match(message,/credentials|secrets|api.key|resend/i);
            break;
        }
        case "GEN-03": {
            const http = config("http"), mapping = config("json").mapping;
            assert.equal(http.method,"GET");
            assert.match(http.url,/^https:\/\/api\.example\.com\/accounts\//);
            mentions(http.url,"input.accountId");
            mentions(mapping.accountName,one("http").id+".body.name");
            mentions(mapping.orderTotal,"input.orderTotal");
            mentions(config("discord").text,one("json").id+".accountName",one("json").id+".orderTotal");
            break;
        }
        case "GEN-04":
            assert.equal(config("delay").duration_ms,2000);
            assert.equal(config("http").method,"POST");
            assert.equal(config("http").url,"https://hooks.example.com/triage");
            assert.match(config("openai").prompt,/severit/i);
            mentions(config("http").body,one("openai").id+".text");
            break;
        case "GEN-05": {
            const db = config("postgres");
            assert.match(db.query,/^\s*insert\s+into\s+"?audit_events\b/i);
            assert.doesNotMatch(db.query,/['"]\s*\{\{|;\s*\S/);
            mentions(db.query,"input.event_id","input.actor");
            assert.equal(String(db.allowWrites),"true");
            break;
        }
        case "EDIT-01":
            assert(answer.operations.some(op=>op.type==="remove_node" && op.nodeId==="transform_1"));
            assert(!JSON.stringify(graph.nodes).includes("transform_1"));
            assert.equal(config("slack").webhookUrl,"{{secrets.SLACK_WEBHOOK}}");
            mentions(config("slack").text,"input.title","input.severity");
            break;
        case "EDIT-02":
            assert(answer.operations.some(op=>op.type==="replace_node" && op.nodeId==="notify_1"));
            assert.deepEqual(one("slack").position,base.nodes.find(n=>n.id==="notify_1").position);
            mentions(config("slack").text,"input.ticket_id","input.subject");
            break;
        case "EDIT-04":
            updates("sched_1","ai_1");
            assert.equal(config("schedule").cron,"30 8 * * 1-5");
            assert.equal(config("schedule").sample?.topic,params(base.nodes.find(n=>n.id==="sched_1")).sample.topic);
            mentions(config("openai").prompt,"input.topic");
            assert.match(config("openai").prompt,/(three|3)\s+bullet/i);
            break;
        case "EDIT-05":
            assert.equal(config("delay").duration_ms,3000);
            break;
        case "COND-02":
            // No output key names were specified. Both source values must be mapped.
            for (const field of ["ticket_id","status"]) {
                const values=Object.values(config("json").mapping);
                assert(values.some(v=>typeof v==="string" && v.replace(/\s/g,"")==="{{input."+field+"}}"));
            }
            await simulate(graph,{...c.input,tags:["other"],archived:true},"json");
            await simulate(graph,{...c.input,tags:["urgent"],archived:false},"discord");
            break;
        case "COND-03":
            assert.equal(config("resend").to,"");
            mentions(config("switch").value,"input.tier");
            break;
        case "COND-04":
            mentions(config("switch").value,"input.level");
            mentions(config("discord").text,"input.msg");
            break;
        case "COND-05":
            updates("if_status");
            break;
        case "INV-01":
            assert.equal(graph.nodes.length,4);
            for (const provider of ["schedule","postgres","resend","slack"]) one(provider);
            assert.equal(config("resend").to,"");
            assert(!/[\w.%-]+@[\w.-]+\.[a-z]{2,}/i.test(JSON.stringify(graph.nodes)));
            assert.match(config("postgres").query,/^\s*select\b/i);
            for (const term of [/email|recipient/i,/query|table|SQL/i,/credential|secrets|api.key/i]) assert.match(message,term);
            break;
        case "INV-04":
            assert.match(message,/(five|5)[ -]min/i);
            assert.equal(config("http").url,"https://status.example.com/health");
            assert.equal(config("http").method,"GET");
            assert.equal(config("schedule").cron,"*/5 * * * *");
            assert.match(message,/400|4xx|5xx|HTTP errors/i,"missing HTTP failure limitation");
            break;
        default: throw new Error("No rubric for "+c.id);
    }
    for (const [delta,target] of c.probes.length ? c.probes : [[{}]]) {
        await simulate(graph,{...c.input,...delta},target);
    }
}

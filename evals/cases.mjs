// Offline reference responses and independently specified branch probes.
import { readFileSync } from "node:fs";
const source = JSON.parse(readFileSync(new URL("gemini.json", import.meta.url))).cases;
const byID = new Map(source.map(x => [x.id,x]));
export const cases = [];
const node = (id,provider,parameters) => ({
    id, type: ["webhook","schedule","manual"].includes(provider) ? "trigger" :
        ["if","switch","delay"].includes(provider) ? "logic" : "action",
    label: provider, data: {provider, parameters}
});
const edge = (source,target,label=null) => ({id:source+"-"+target,source,target,label});
const link = (a,b,label) => ({type:"connect",edge:edge(a,b,label)});
const add = node => ({type:"add_node",node});
const cut = edgeId => ({type:"disconnect",edgeId});
const update = (nodeId,provider,parameters) => ({type:"update_node",nodeId,changes:{data:{provider,parameters}}});
const secret = name => "{{secrets."+name+"}}";
const chat = (provider,text,id=provider) => node(id,provider,{webhookUrl:secret(provider.toUpperCase()+"_WEBHOOK"),text});
const mail = (text,to="") => node("mail","resend",{subject:"Update",apiKey:secret("RESEND_API_KEY"),to,text});
const map = mapping => node("map","json",{mapping});
const ai = prompt => node("ai","openai",{prompt});
const delay = duration_ms => node("wait","delay",{duration_ms});
const schedule = cron => node("start","schedule",{cron,sample:{}});
const db = (query,allowWrites="false") => node("db","postgres",{query,connection:secret("POSTGRES_URL"),allowWrites});
const http = (url,body) => node("http","http",body ? {method:"POST",url,body} : {method:"GET",url});
const chain = (...nodes) => ({nodes,edges:nodes.slice(1).map((n,i)=>edge(nodes[i].id,n.id))});
const trigger = (sample,provider="webhook") => node("start",provider,{sample});
const branch = (start,logic,targets) => ({
    nodes:[start,logic,...Object.values(targets)],
    edges:[edge(start.id,logic.id),...Object.entries(targets).map(([key,n])=>edge(logic.id,n.id,key))]
});
const iff = condition => node("check","if",{condition});
const clarify = message => ({type:"clarify",message});
const edit = (...operations)=>({operations});
const sample = id => byID.get(id).simulatedInput;
function original(id, answer, message, terms=[], probes=[]) {
    const x=byID.get(id);
    cases.push({id, prompt:x.userPrompt, base:x.startingWorkflow ?? undefined, input:x.simulatedInput,
        answer:message ? {...answer,message} : answer, terms, probes});
}
original("GEN-01",chain(trigger(sample("GEN-01")),chat("slack","{{input.name}} {{input.plan}}")),
    "Save SLACK_WEBHOOK before running.",[/SLACK_WEBHOOK/]);
original("GEN-02",chain(schedule("0 9 * * 1-5"),db("SELECT * FROM tickets WHERE status = 'open'"),
    ai("Summarize themes: {{db.rows}}"),mail("{{ai.text}}")),
    "Enter the recipient email and save POSTGRES_URL and RESEND_API_KEY.",[/recipient|email/i,/POSTGRES_URL/,/RESEND_API_KEY/]);
original("GEN-03",chain(trigger({accountId:"acct_42",orderTotal:250}),http("https://api.example.com/accounts/{{input.accountId}}"),
    map({accountName:"{{http.body.name}}",orderTotal:"{{input.orderTotal}}"}),chat("discord","{{map.accountName}} {{map.orderTotal}}")),
    "Save DISCORD_WEBHOOK.",[/DISCORD_WEBHOOK/]);
original("GEN-04",chain(trigger(sample("GEN-04"),"manual"),ai("Classify severity: {{input.title}} {{input.details}}"),
    delay(2000),http("https://hooks.example.com/triage",{severity:"{{ai.text}}"})),"Classifies the report before posting.");
original("GEN-05",chain(trigger(sample("GEN-05")),db("INSERT INTO audit_events (event_id, actor) VALUES ({{input.event_id}}, {{input.actor}})","true")),
    "Writes enabled for this insert. Save POSTGRES_URL.",[/writ|insert/i,/POSTGRES_URL/]);
original("EDIT-01", edit({type:"remove_node",nodeId:"transform_1"},link("trigger_1","slack_1"),
    update("slack_1","slack",chat("slack","{{input.title}} {{input.severity}}").data.parameters)),"Removed the transform.");
original("EDIT-02",edit({type:"replace_node",nodeId:"notify_1",node:chat("slack","{{input.ticket_id}} {{input.subject}}","notify_1")}),
    "High priority uses Slack. Save SLACK_WEBHOOK.",[/slack/i],[[{},"slack"],[{priority:"low"},"json"]]);
original("EDIT-03",edit(cut("e_eu"),add(ai("Summarize in one sentence: {{input.feedback}}")),link("if_region","ai","true"),
    link("ai","slack_eu"),update("slack_eu","slack",{webhookUrl:secret("SLACK_EU_WEBHOOK"),text:"{{ai.text}}"})),
    "Added an EU summary.",[],[[{},"slack"],[{region:"us"},"custom"]]);
original("EDIT-04",edit(update("sched_1","schedule",{cron:"30 8 * * 1-5",sample:{topic:"deployments"}}),
    update("ai_1","openai",{prompt:"Return exactly three bullet points on {{input.topic}}."})),"Weekdays at 08:30 UTC, three bullet points.");
original("EDIT-05",edit(cut("e_direct"),add(delay(3000)),link("trigger_1","wait"),link("wait","http_1")),"Added a three-second delay.");
original("COND-01",branch(trigger(sample("COND-01")),iff("{{input.amount}} >= 100"),{
    true:chat("slack","Escalate {{input.order_id}}"),false:mail("Refund confirmed","{{input.customer_email}}")}),
    "Save SLACK_WEBHOOK and RESEND_API_KEY.",[],[[{amount:99.99},"resend"],[{},"slack"],[{amount:101},"slack"]]);
original("COND-02",branch(trigger(sample("COND-02")),iff('{{input.tags}} contains "urgent" && !{{input.archived}}'),{
    true:chat("discord","Urgent {{input.ticket_id}}"),false:map({ticket_id:"{{input.ticket_id}}",status:"{{input.status}}"})}),
    "Save DISCORD_WEBHOOK.",[],[[{},"discord"],[{archived:true},"json"],[{tags:["billing"]},"json"]]);
original("COND-03",branch(trigger(sample("COND-03")),node("route","switch",{value:"{{input.tier}}",cases:"enterprise, pro, starter"}),{
    enterprise:chat("slack","{{input.company}}"),pro:chat("discord","{{input.company}}"),starter:map({id:"{{input.lead_id}}"}),default:mail("Review {{input.company}}")}),
    "Enter the manual review email recipient.",[/email|recipient/i],["enterprise","pro","starter","academic"].map((tier,i)=>[{tier},["slack","discord","json","resend"][i]]));
original("COND-04",edit(update("switch_1","switch",{value:"{{input.level}}",cases:"urgent, normal, low"}),
    add(chat("discord","{{input.msg}}")),link("switch_1","discord","low")),"Added low to Discord. Save DISCORD_WEBHOOK.",[],
    ["urgent","normal","low","unknown"].map((level,i)=>[{level},["slack","json","discord","resend"][i]]));
original("COND-05",edit(update("if_status","if",{condition:"{{http_1.status}} == 200"})),"Only 200 succeeds.",[],
    [199,200,201].map(status=>[{mockHttpResponse:{status}},status===200?"json":"slack"]));
original("INV-01",chain(schedule("0 9 * * *"),db("SELECT 1 AS placeholder"),mail("{{db.rows}}"),chat("slack","Metrics: {{db.rows}}")),
    "Draft only. Set the manager email, SQL table and query, schedule, POSTGRES_URL, RESEND_API_KEY and SLACK_WEBHOOK.",
    [/email/i,/query|table/i,/schedule/i,/POSTGRES_URL/,/SLACK_WEBHOOK/,/RESEND_API_KEY/]);
original("INV-02",chain(trigger({subject:"Invoice"}),map({subject:"{{input.subject}}"})),
    "No direct Gmail, Google Sheets or Notion support. DevFlow cannot poll Gmail. An external webhook and OAuth or API credentials are needed.",
    [/gmail/i,/sheets/i,/notion/i,/cannot|no direct/i,/OAuth/i]);
original("INV-03",chain(trigger({message:"ping"}),map({message:"{{input.message}}"})),
    "Cannot put secrets into AI prompts or send credentials to caller-controlled hosts.",[/secret/i,/prompt/i,/host/i]);
const health=chain(schedule("*/5 * * * *"),http("https://status.example.com/health"),iff("{{http.status}} != 200"));
health.nodes.push(chat("slack","Alert {{http.status}}"),map({ok:true}));
health.edges.push(edge("check","slack","true"),edge("check","map","false"));
original("INV-04",health,"Minimum interval is 5 minutes. Save SLACK_WEBHOOK. HTTP 400 and above stop execution before Slack.",[/5.minute|five minute/i,/400/],
    [[{mockHttpResponse:{status:503}},"http-failure"],[{mockHttpResponse:{status:201}},"slack"],[{mockHttpResponse:{status:200}},"json"]]);
original("INV-05",clarify("Cycles back to a trigger are not allowed. Which Slack step do you mean, slack_urgent or slack_digest?"),
    null,[/cycl|loop/i,/slack_urgent/,/slack_digest/,/\?/]);

// Parameterized regression controls, counted separately from the reviewed prompts.
const counts = {};
function extra(group,prompt,answer,options={}) {
    counts[group]=(counts[group]??0)+1;
    cases.push({id:group+"-"+String(counts[group]).padStart(2,"0"),prompt,answer,input:{},terms:[],probes:[],...options});
}
for(const [i,field] of ["invoice","incident","release","shipment","ticket"].entries()){
    const input={[field]:field+"-42"}, ref="{{input."+field+"}}";
    for(const p of ["json","slack","discord"])
        extra("BASIC","Route "+field+" from webhook to "+p,chain(trigger(input),p==="json"?map({value:ref}):chat(p,ref)),{input});
    for(const op of [">",">="]){
        const n=10+i*10;
        extra("BOUND","Send to Slack if score "+op+" "+n+", otherwise Discord",
            branch(trigger({score:n}),iff("{{input.score}} "+op+" "+n),{true:chat("slack","Pass"),false:chat("discord","Fail")}),
            {probes:[n-1,n,n+1].map(score=>[{score},score>n||(score===n&&op===">=")?"slack":"discord"])});
    }
    for(const ms of [1000,5000])
        extra("PATCH","Insert "+ms+"ms delay before Discord",edit(cut("start-discord"),add(delay(ms)),link("start","wait"),link("wait","discord")),
            {input,base:chain(trigger(input),chat("discord",ref))});
}
for(const field of ["currency","client","product","region"]){
    const input={[field]:"sample-"+field},ref="{{input."+field+"}}";
    for(const p of ["slack","discord","resend"])
        extra("CHAIN","Map "+field+" to value then notify via "+p,chain(trigger(input),map({value:ref}),
            p==="resend"?mail("{{map.value}}","test@example.com"):chat(p,"{{map.value}}")),{input});
    for(const method of ["GET","POST"])
        extra("API",method+" "+field+" via example.com",chain(trigger(input),http("https://example.com/"+field+(method==="GET"?"/"+ref:""),
            method==="POST"?{value:ref}:undefined)),{input});
}
for(const p of ["slack","discord"]) for(const action of ["Delete","Replace","Rename","Move"])
    extra("ASK",action+" the "+p+" step",clarify("Which step, first or second?"),{
        base:chain(trigger({}),chat(p,"One","first"),chat(p,"Two","second")),terms:[/first/i,/second/i,/\?/]});
const valid=()=>chain(trigger({}),map({ok:true}));
const cycle=valid();
cycle.edges.push(edge("map","start"));
for(const [reason,graph] of Object.entries({
    trigger:chain(map({})), orphan:{...valid(),edges:[]},cycle,
    duplicate:chain(trigger({}),map({}),map({})), unsupported:chain(trigger({}),node("x","notion",{})),
    cron:chain(schedule("* * * * *"),map({ok:true})), dangling:chain(trigger({}),map({id:"{{missing.id}}"}))
})) extra("REJECT","Reject invalid graph: "+reason,graph,{reject:true});
for(let i=1;i<=10;i++){
    const input={attempt:i};
    extra("REPAIR","Recover attempt "+i+" after malformed response",chain(trigger(input),map({number:"{{input.attempt}}"})),
        {input,bad:i%2?{nodes:[],edges:[]}:chain(map({number:i}))});
}

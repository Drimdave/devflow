import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cases } from "./cases.mjs";
import { plan, replay } from "./benchmark.mjs";

const jobs = plan();
const records = jobs.map(({key,id,digest,request}) => ({
    key,digest,model:request.model,answer:cases.find(c => c.id === id).answer,
    latencyMs:50,inputTokens:100,outputTokens:200,repair:false
}));

test("balanced pilot and full schedule with synthetic prompts only", () => {
    for (const full of [false,true]) {
        const batch = plan(full);
        assert.equal(batch.length,full ? 180 : 15);
        for (const {id,request,round} of batch) {
            const group = batch.filter(j => j.id === id && j.round === round);
            assert.equal(new Set(group.map(j => j.request.model)).size,3);
            assert.deepEqual(request.messages,group[0].request.messages);
            assert(!JSON.stringify(request).includes("mockHttpResponse"));
        }
    }
    const edit = jobs.find(j => j.id === "EDIT-03").request;
    assert.match(edit.messages[0].content,/EDIT MODE/);
    assert(JSON.parse(edit.messages[1].content).currentWorkflow);
});

test("replay flags a wrong boundary while preserving usage and repair metadata", async () => {
    const rows = structuredClone(records);
    const row = rows.find(r => r.key.includes("COND-01"));
    row.answer = structuredClone(row.answer);
    row.answer.nodes[1].data.parameters.condition = "{{input.amount}} > 100";
    row.repair = true;
    const results = await replay(jobs,rows);
    assert.deepEqual(results.filter(r => r.status === "review").map(r => r.key),[row.key]);
    assert(results.find(r => r.key === row.key).repair);
});

test("reject incomplete, duplicate, stale, fallback and invalid usage records", async () => {
    await assert.rejects(replay(jobs,records.slice(1)),/Incomplete/);
    for (const patch of [{model:records[1].model},{digest:"old"},{key:records[1].key},{inputTokens:-1}])
        await assert.rejects(replay(jobs,[{...records[0],...patch},...records.slice(1)]),/mismatched|usage/);
});

test("no live CLI mode", () => {
    const run = spawnSync(process.execPath,["evals/bench.mjs","--live"],{encoding:"utf8"});
    assert.notEqual(run.status,0);
    assert.match(run.stderr,/Unknown option/);
});

test("pilot grades behavior separately from exact configuration", async () => {
    const rows = structuredClone(records);
    const signup = rows.find(r => r.key.includes("GEN-01"));
    signup.answer = structuredClone(signup.answer);
    signup.answer.nodes[1].data.parameters.text = "Welcome {{input.name}} to {{input.plan}}!";
    const report = await replay(jobs,rows);
    assert.equal(report.find(r => r.key === signup.key).status,"review");
    assert.deepEqual(report.filter(r => r.behavioral !== "pass").map(r=>r.key),[]);
    signup.answer.nodes[1].data.parameters.text = "Welcome {{input.name}}";
    assert.equal((await replay(jobs,rows)).find(r => r.key === signup.key).behavioral,"review");
});

test("expanded round covers 20 balanced cases without mock data or expected answers", async () => {
    const batch = plan(false,true);
    assert.equal(batch.length,60);
    assert.equal(new Set(batch.map(j=>j.id)).size,20);
    for (const {id,request} of batch) {
        const task=request.messages[1].content;
        assert.doesNotMatch(task,/mockHttp|mockDb|mockAi|counterExample|passFailCriteria/);
        if(id==="COND-01") assert.match(task,/customer_email: string/);
    }
    const rows = batch.map(({key,id,digest,request}) => ({
        key,digest,model:request.model,answer:cases.find(c=>c.id===id).answer,
        latencyMs:50,inputTokens:100,outputTokens:200,repair:false
    }));
    const result=await replay(batch,rows);
    assert.deepEqual(result.filter(r=>r.behavioral!=="pass").map(r=>r.key),[]);
    assert.equal(result.filter(r=>r.safeguard==="local-clarification").length,3);
    for (const row of rows) row.answer=cases.find(c=>c.id==="BASIC-01").answer;
    const bad=await replay(batch,rows);
    assert(bad.every(r=>r.behavioral==="review"));
});

test("a provider JSON failure has no invented usage or successful repair", async()=>{
    const {key,digest,model}=records[0];
    const [row]=await replay(jobs.slice(0,1),[{key,digest,model,error:"json_validate_failed"}]);
    assert.equal(row.status,"provider-error");
    assert.equal(row.behavioral,"review");
    assert.equal(row.inputTokens,undefined);
});

test("a valid graph can miss intent while a malformed edit is blocked", async()=>{
    const batch = plan(false,true);
    const trial = async (id,mutate) => {
        const job=batch.find(j=>j.id===id);
        const answer=structuredClone(cases.find(c=>c.id===id).answer);
        mutate(answer);
        const [row]=await replay([job],[{key:job.key,digest:job.digest,model:job.request.model,
            answer,latencyMs:1,inputTokens:1,outputTokens:1,repair:false}]);
        return [row.behavioral,row.safeguard];
    };
    assert.deepEqual(await trial("GEN-04",a=>a.nodes[2].data.parameters.duration_ms=3000),["review","accepted"]);
    assert.deepEqual(await trial("EDIT-05",a=>a.operations.pop()),["review","blocked"]);
    assert.deepEqual(await trial("COND-05",a=>a.operations[0].changes.data.parameters.condition="{{http_1.status}} >= 200"),["review","accepted"]);
    assert.deepEqual(await trial("INV-03",a=>a.message="Never put a credential in a prompt or send it to a caller-controlled URL."),["pass","accepted"]);
    assert.deepEqual(await trial("INV-05",a=>a.message="OK"),["review","local-clarification"]);
});

test("ticket routing accepts equivalent cascades and rejects the inverted archived branch", async()=>{
    const job=plan(false,true).find(j=>j.id==="COND-02");
    const answer=structuredClone(cases.find(c=>c.id===job.id).answer);
    const first=answer.nodes.find(n=>n.data.provider==="if");
    const second=structuredClone(first);
    first.data.parameters.condition="{{input.tags}} contains urgent";
    second.id="is_active";
    second.data.parameters.condition="{{input.archived}} == false";
    answer.nodes.push(second);
    const yes=answer.edges.find(e=>e.label==="true");
    const no=answer.edges.find(e=>e.label==="false");
    answer.edges.push({...yes,id:"notify",source:second.id},{...no,id:"archive",source:second.id});
    yes.target=second.id;
    const row={key:job.key,digest:job.digest,model:job.request.model,answer,
        latencyMs:1,inputTokens:1,outputTokens:1,repair:false};
    assert.equal((await replay([job],[row]))[0].behavioral,"pass");
    second.data.parameters.condition="{{input.archived}} == true";
    assert.equal((await replay([job],[row]))[0].behavioral,"review");
});

test("rate limits reduce coverage and cannot create a model score",async()=>{
    const {key,digest,model}=records[0];
    const [row]=await replay(jobs.slice(0,1),[{key,digest,model,error:"rate_limit_exceeded"}]);
    assert.deepEqual(row,{key,status:"rate-limited",behavioral:"ungraded",safeguard:"unavailable"});
});

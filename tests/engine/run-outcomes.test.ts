import test from "node:test";
import assert from "node:assert/strict";
import { observeRun } from "../../lib/run-stream";
import { HISTORY_WARNING, recordHistory } from "../../lib/run-history";
import { webhookStatus } from "../../lib/engine/recovery";

const frame = (event: string, data: unknown) => "event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n";
const done = (status: string) => frame("workflow-complete", { status });
const current = () => false;
const noop = () => {};
const read = (s: string, saved = true) => observeRun(async () => new Response(s), current, saved, noop);

for (const [name, text] of [
    ["empty stream", ""], ["truncated event", done("success").slice(0,-1)],
    ["unknown status", done("running")], ["invalid JSON", "event: workflow-complete\ndata: {\n\n"],
    ["success log alone", frame("success", { message: "Finished" })],
    ["node completed", frame("node-finished", { nodeId: "n", status: "success" })],
]) test(name + " leaves the run uncertain", async () => {
    const result = await read(text);
    assert.equal(result?.status, "uncertain");
    assert.match(result?.warning ?? "", /Check Runs/);
});

test("unsaved run never suggests a history entry exists", async () => {
    assert.doesNotMatch((await read("",false))?.warning ?? "", /Check Runs/);
});
test("network error after dispatch never auto-replays", async () => {
    let calls = 0;
    const result = await observeRun(async () => { calls++; throw Error("private"); }, current, true, noop);
    assert.equal(calls,1);
    assert.equal(result?.status,"uncertain");
    assert.doesNotMatch(JSON.stringify(result),/private/);
});
test("reader failure after start leaves the result unknown", async () => {
    let sent = false;
    const stream = new ReadableStream({ pull(c) {
        if (sent) return c.error(Error("broken"));
        c.enqueue(new TextEncoder().encode(frame("node-started",{nodeId:"n"})));
        sent = true;
    }});
    const events: unknown[] = [];
    const result = await observeRun(async()=>new Response(stream), current, true, e=>events.push(e));
    assert.equal(result?.status,"uncertain");
    assert.deepEqual(events,[{type:"start",nodeId:"n"}]);
});
test("a switch invalidates outstanding frames and disconnect warnings",async()=>{
    let stale = false;
    const result = await observeRun(async()=>new Response(frame("info",{message:"one"})+done("failed")),
        ()=>stale, true, ()=>{ stale=true; });
    assert.ok(stale);
    assert.equal(result,undefined);
});
test("late abort after workflow switch is ignored", async()=>{
    let stale=false;
    assert.equal(await observeRun(async()=>{stale=true; throw Error("aborted");},()=>stale,true,noop),undefined);
});
test("split unicode, CRLF, malformed progress and valid completion", async()=>{
    const bytes = new TextEncoder().encode(("data: {\n\n"+frame("info",{message:"✓"})+done("recovered")).replace(/\n/g,"\r\n"));
    const stream = new ReadableStream({ start(c) {
        for(const b of bytes) c.enqueue(Uint8Array.of(b));
        c.close();
    }});
    const messages: string[]=[];
    const result=await observeRun(async()=>new Response(stream),current,true,e=>{if(e.type==="log")messages.push(e.message);});
    assert.deepEqual(messages,["✓"]);
    assert.equal(result?.status,"recovered");
});
test("first valid terminal event wins even if a second arrives",async()=>{
    assert.equal((await read(done("success")+done("failed")))?.status,"success");
});
test("stop reading after completion without waiting for disconnect",async()=>{
    let cancelled=false;
    const stream = new ReadableStream({
        start(c){c.enqueue(new TextEncoder().encode(done("failed")));},
        cancel(){cancelled=true;}
    });
    assert.equal((await observeRun(async()=>new Response(stream),current,true,noop))?.status,"failed");
    assert.ok(cancelled);
});
test("known request rejection is different from unconfirmed gateway error",async()=>{
    for (const status of [400,401,413,429,502]) {
        const result=await observeRun(async()=>new Response(null,{status}),current,true,noop);
        assert.equal(result?.status,status===502?"uncertain":"failed");
    }
});
test("draft and empty webhook skip history without warnings",async()=>{
    assert.deepEqual(await recordHistory(false,async()=>assert.fail()),{historySaved:null});
});
test("record receipt contains returned id",async()=>{
    assert.deepEqual(await recordHistory(true,async()=>"abc",async()=>true),{historySaved:true,runId:"abc"});
});
test("missing id cannot claim the record exists",async()=>{
    assert.equal((await recordHistory(true,async()=>undefined)).historySaved,false);
});
for(const reason of ["denied","unavailable"]) test("ownership check "+reason+" never writes",async()=>{
    let writes=0;
    const result=await recordHistory(true,async()=>{writes++; return "x";},async()=>{
        if(reason==="denied")return false;
        throw Error("SQL details");
    });
    assert.equal(writes,0);
    assert.deepEqual(result,{historySaved:false,historyWarning:HISTORY_WARNING});
});
for(const status of ["success","recovered","failed"] as const) {
    test("history failure leaves "+status+" intact for browser and webhook",async()=>{
        let writes=0;
        const history=await recordHistory(true,async()=>{writes++;throw Error("private SQL error");});
        const payload={status,...history};
        assert.equal(writes,1);
        assert.equal(payload.historySaved,false);
        assert.ok(!("runId" in payload));
        assert.equal(webhookStatus(payload.status),status==="failed"?422:200);
        assert.doesNotMatch(JSON.stringify(payload),/private SQL/);
        assert.deepEqual(await read(frame("workflow-complete",payload)),{status,warning:HISTORY_WARNING});
    });
}
test("discard raw history diagnostics from incoming events",async()=>{
    const result=await read(frame("workflow-complete",{status:"success",historySaved:false,historyWarning:"raw SQL"}));
    assert.equal(result?.warning,HISTORY_WARNING);
});

for (const status of ["simulated", "partial"] as const) {
    test(`stream preserves ${status} as a distinct final outcome`, async () => {
        assert.equal((await read(done(status)))?.status, status);
    });
}

import test from "node:test";
import assert from "node:assert/strict";
import { processDue, TIME_BUDGET_MS, MAX_PER_TICK } from "../../lib/scheduler-tick";

const due = ["wf_1", "wf_2", "wf_3"];
const claimed = async () => "claimed" as const;
const ran = async () => "ran" as const;

test("two ticks see the same slot but only the winning claim can notify", async () => {
    const slots = new Set([due[0]]);
    let notifications = 0;
    const tick = () => processDue([due[0]], 0, {
        now: () => 0,
        claim: async id => {
            await Promise.resolve();
            return slots.delete(id) ? "claimed" : "stale";
        },
        execute: async () => { notifications++; return "ran"; },
    });
    const [a,b] = await Promise.all([tick(),tick()]);
    assert.equal(a.ran + b.ran, 1);
    assert.equal(a.skipped + b.skipped, 1);
    assert.equal(notifications, 1);
});

for (const elapsed of [TIME_BUDGET_MS, TIME_BUDGET_MS + 1000]) {
    test("leave outstanding rows untouched after " + elapsed + "ms", async () => {
        let time = 100;
        const remaining = new Set(due);
        const sent: string[] = [];
        const deps = {
            now: () => time,
            claim: async (id: string) => remaining.delete(id) ? "claimed" as const : "stale" as const,
            execute: async (id: string) => { sent.push(id); time += elapsed; return "ran" as const; },
        };
        const result = await processDue(due, time, deps);
        assert.equal(result.ran, 1);
        assert.equal(result.skipped, 0);
        assert.deepEqual(sent, ["wf_1"]);
        assert.deepEqual([...remaining], ["wf_2","wf_3"]);
        await processDue([...remaining], time, deps);
        assert.deepEqual(sent, ["wf_1","wf_2"]);
    });
}

test("initial query latency counts against the budget", async () => {
    const result = await processDue(due,0,{
        now: () => TIME_BUDGET_MS, claim: async () => assert.fail(), execute: async () => assert.fail(),
    });
    assert.equal(result.ran,0);
});
test("a slow successful claim completes once and blocks subsequent claims", async () => {
    let time = 19999;
    const result = await processDue(due,0,{
        now: () => time, claim: async (_,at) => {
            assert.equal(at.getTime(),19999);
            time += 100; return "claimed";
        }, execute: ran,
    });
    assert.equal(result.ran,1);
});
test("stale and disabled rows never enter the executor", async () => {
    const result = await processDue(due,0,{
        now: () => 0, claim: async id => id==="wf_1" ? "disabled" : "stale",
        execute: async () => assert.fail(),
    });
    assert.equal(result.skipped,3);
});
test("ten-row cap holds independently of query limit",async()=>{
    const result=await processDue(Array.from({length:15},(_,i)=>i),0,{now:()=>0,claim:claimed,execute:ran});
    assert.equal(result.ran,MAX_PER_TICK);
    assert.equal(result.ran,10);
});
test("lost and history-unconfirmed results preserve separate counts and never replay",async()=>{
    const attempts:string[]=[];
    const result=await processDue(due,0,{now:()=>0,claim:claimed,execute:async id=>{
        attempts.push(id);
        if(id==="wf_1")return "lost";
        if(id==="wf_2")return {historyUnconfirmed:"recovered"};
        return "ran";
    }});
    assert.deepEqual(attempts,due);
    assert.deepEqual(result,{ran:2,lost:1,skipped:0,historyUnconfirmed:{success:0,recovered:1,failed:0,simulated:0,partial:0}});
});
test("an unconfirmed claim never authorizes execution",async()=>{
    let calls=0;
    await assert.rejects(processDue(due,0,{now:()=>0,claim:async()=>{throw Error("claim unavailable");},
        execute:async()=>{calls++;return "ran";}}),/claim unavailable/);
    assert.equal(calls,0);
});

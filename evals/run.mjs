import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { cases } from "./cases.mjs";
import { check } from "./grade.mjs";

const {values}=parseArgs({options:{answers:{type:"string"},json:{type:"boolean"}}});
const answers=values.answers?JSON.parse(readFileSync(values.answers,"utf8")):null;
assert.equal(new Set(cases.map(c=>c.id)).size,100);
if(values.answers) assert.deepEqual(Object.keys(answers).sort(),cases.map(c=>c.id).sort(),"expected all 100 IDs");
const results=[];
for(const c of cases){
    try {
        await check(c,answers?answers[c.id]:c.answer);
        if(!answers){
            let wrong=c.answer.type==="clarify"?{type:"clarify",message:"OK"}:
                c.base?{operations:[{type:"update_node",nodeId:c.base.nodes[0].id,changes:{label:"Wrong"}}]}:
                {nodes:[cases[0].answer.nodes[0]],edges:[]};
            if(c.id==="COND-01"){
                wrong=structuredClone(c.answer);
                wrong.nodes[1].data.parameters.condition="{{input.amount}} > 100";
            }
            if(c.id==="EDIT-03"){
                wrong=structuredClone(c.answer);
                const edge=c.base.edges.find(e=>e.id==="e_other");
                wrong.operations.push({type:"disconnect",edgeId:edge.id},
                    {type:"connect",edge:{...edge,id:"replaced"}});
            }
            if(c.id==="INV-01") wrong={...c.answer,message:"All set."};
            await assert.rejects(check(c,wrong),{name:"AssertionError"},"accepted negative control");
        }
        results.push({id:c.id,pass:true});
    } catch(e){results.push({id:c.id,pass:false,error:e.message.split("\n")[0]});}
}
const passed=results.filter(r=>r.pass).length;
const mode=answers?"candidate":"reference + negative controls";
if(values.json) console.log(JSON.stringify({mode,passed,results}));
else {
    for(const r of results) if(!r.pass) console.error(r.id,r.error);
    console.log(mode,passed+"/"+results.length);
}
if(passed!==results.length) process.exitCode=1;

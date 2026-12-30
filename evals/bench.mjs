import { parseArgs } from "node:util";
import { readFileSync } from "node:fs";
import { plan, replay, models } from "./benchmark.mjs";

const {values} = parseArgs({options:{
    expanded:{type:"boolean"}, full:{type:"boolean"}, manifest:{type:"boolean"}, replay:{type:"string"}
}});
const jobs = plan(values.full,values.expanded);
const report = {mode:"offline",liveRequests:0,models,planned:jobs.length,
    cases:[...new Set(jobs.map(j => j.id))]};
if (values.manifest) report.jobs = jobs;
if (values.replay) report.results = await replay(jobs, JSON.parse(readFileSync(values.replay,"utf8")));
console.log(JSON.stringify(report,null,2));

import test from "node:test";
import assert from "node:assert/strict";
import { canRetry, handlerChoices, headerIssue, isRequest, methodOf, routeEdges, routeIssue, urlIssue } from "../../lib/http-editor";
const nodes = ["start","fetch","ok","alert","free"].map(id => ({id, data:{
    type:id==="start"?"trigger":"action", config:id==="fetch"?{provider:"http",onFailure:"route"}:{provider:"slack"}
}}));
const edges = [{source:"start",target:"fetch"},{source:"fetch",target:"ok"}];
const make = (target:string)=>({source:"fetch",target,sourceHandle:"error"});
const connected = routeEdges(edges,"fetch",true,"alert",make);
test("HTTP controls support legacy requests and leave Slack alone",()=>{
    assert.ok(isRequest("action",{url:"https://example.com"}));
    assert.ok(!isRequest("action",{provider:"slack",url:"https://example.org"}));
    assert.equal(methodOf({operation:"post"}),"POST");
    assert.equal(methodOf({method:"head",operation:"post"}),"HEAD");
});
test("only GET and HEAD can enable retries",()=>{
    assert.deepEqual(["GET","HEAD","POST","PATCH","DELETE","PUT"].filter(canRetry),["GET","HEAD"]);
});
test("reject duplicate and multiline headers",()=>{
    assert.ok(headerIssue([["Accept","a"],["accept","b"]]));
    assert.ok(headerIssue([["Accept","a\nb"]]));
    assert.equal(headerIssue([["Authorization","Bearer {{secrets.TOKEN}}"]]),undefined);
});
test("validate request URL without rejecting path variables",()=>{
    assert.ok(urlIssue("file:///example"));
    assert.ok(urlIssue("https://user@example.com"));
    assert.equal(urlIssue("https://example.com/{{input.id}}"),undefined);
});
test("handler cannot be trigger, ancestor, self or occupied",()=>{
    assert.deepEqual(handlerChoices("fetch",nodes,connected).map(n=>n.id),["alert","free"]);
    assert.deepEqual(handlerChoices("fetch",nodes,[...edges,{source:"free",target:"fetch"}]).map(n=>n.id),["alert"]);
});
test("incomplete, shared and duplicate routes block run",()=>{
    assert.ok(routeIssue(nodes,edges));
    assert.ok(routeIssue(nodes,[...connected,make("free")]));
    assert.ok(routeIssue(nodes,[...connected,{source:"free",target:"alert"}]));
    assert.equal(routeIssue(nodes,connected),undefined);
});
test("rewiring and disabling preserve the success path",()=>{
    const changed=routeEdges(connected,"fetch",true,"free",make);
    assert.equal(changed.length,3);
    assert.equal(changed[2].target,"free");
    assert.deepEqual(routeEdges(changed,"fetch",false,"",make).map(e=>e.target),["fetch","ok"]);
});

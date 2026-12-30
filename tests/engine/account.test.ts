import test from "node:test";
import assert from "node:assert/strict";
import { ACCOUNT_HEADER, matchesAccount, preferenceKey } from "../../lib/account";

for (const name of ["autosave", "recent-nodes", "nav-collapsed", "library-collapsed", "workflows-view"]) {
    test(`${name} cannot inherit device or other account preferences`, () => {
        const key = preferenceKey("A", name);
        assert.notEqual(key, preferenceKey("B", name));
        assert.notEqual(key, "devflow-" + name);
        assert.throws(() => preferenceKey("", name));
    });
}
test("session owner accepts a matching workspace", () => {
    assert.ok(matchesAccount(new Headers({ [ACCOUNT_HEADER]: "A" }), "A"));
});
test("session owner rejects stale and empty account hints", () => {
    for (const owner of ["A", ""]) {
        assert.equal(matchesAccount(new Headers({ [ACCOUNT_HEADER]: owner }), "B"), false);
    }
});
test("legacy requests without an account hint still rely on the authenticated session", () => {
    assert.ok(matchesAccount(new Headers(), "B"));
});

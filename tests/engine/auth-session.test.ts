import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { betterAuth } from "better-auth";
import { sessionPolicy } from "../../lib/auth-session";

test("a revoked session stops working on the next lookup, even in a second tab", async () => {
    // Better Auth uses its in-memory adapter when no database is supplied.
    const auth = betterAuth({
        baseURL: "https://devflow.example.org",
        secret: randomBytes(32).toString("hex"),
        emailAndPassword: { enabled: true },
        session: sessionPolicy,
    });
    const result = await auth.api.signUpEmail({
        body: { name: "Example", email: "sample@example.org", password: randomBytes(24).toString("hex") },
        returnHeaders: true,
    });
    const cookie = result.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
    const headers = new Headers({ cookie });
    assert.ok(await auth.api.getSession({ headers }));
    await auth.api.signOut({ headers });
    assert.equal(await auth.api.getSession({ headers }), null);
});

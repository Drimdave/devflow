// A stale tab can still hold a different account's draft after the session cookie changes.
// This header can only narrow access. Authentication and SQL ownership always use the session.
export const ACCOUNT_HEADER = "x-devflow-account";
export function matchesAccount(headers: Pick<Headers, "get">, userId: string) {
    const expected = headers.get(ACCOUNT_HEADER);
    return expected === null || expected === userId;
}

export function preferenceKey(userId: string, name: string) {
    if (!userId) throw new Error("Missing account");
    return `devflow:user:${encodeURIComponent(userId)}:${name}`;
}

export const SESSION_CHANGE = "devflow-session-change";
export function announceSessionChange() {
    // Notify other tabs without storing an identity, workflow or token.
    try { localStorage.setItem(SESSION_CHANGE, crypto.randomUUID()); } catch { /* storage unavailable */ }
    if (typeof BroadcastChannel !== "undefined") {
        try {
            const channel = new BroadcastChannel(SESSION_CHANGE);
            channel.postMessage("changed");
            channel.close();
        } catch { /* restricted browser */ }
    }
}

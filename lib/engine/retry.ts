import { ExecError, httpFailure } from "./errors";
import { BlockedRequestError, type safeFetch } from "./safe-fetch";
import type { HttpAttempt, RunContext } from "./types";

const MIN_REQUEST_MS = 500;
const TRANSIENT = new Set(["EAI_AGAIN", "ECONNRESET", "ECONNREFUSED", "EPIPE", "ENETUNREACH", "EHOSTUNREACH"]);

export function retryLimit(value: unknown): number {
    if (value == null) return 0;
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
        throw new ExecError("maxRetries must be a non-negative integer");
    return Math.min(value, 2);
}

export function transportFailure(e: unknown, method: string): ExecError {
    if (e instanceof ExecError) return e;
    if (e instanceof BlockedRequestError) return new ExecError("Request blocked by network policy", undefined, "REQUEST_BLOCKED");
    const code = e instanceof Error && "code" in e ? String(e.code) : "";
    const timeout = code === "ETIMEDOUT" || (e instanceof Error && (e.name === "TimeoutError" || /timed out|timeout/i.test(e.message)));
    const safe = method === "GET" || method === "HEAD";
    return new ExecError(timeout ? "Request timed out" : "Network request failed", undefined,
        timeout ? "REQUEST_TIMEOUT" : "NETWORK_ERROR", undefined, safe && (timeout || TRANSIENT.has(code)));
}

// Retry-After is a minimum wait. A valid delay beyond the run budget must
// never be shortened to force another request.
export function retryDelay(attempt: number, header: string | undefined, now: number): number {
    const floor = 1000 * 2 ** (attempt - 1);
    const value = header?.trim();
    if (!value) return floor;
    if (/^\d+$/.test(value)) return Math.max(floor, Number(value) * 1000);
    const date = Date.parse(value);
    return Number.isFinite(date) && /GMT$/i.test(value) ? Math.max(floor, date - now) : floor;
}

export function requestTimeout(ctx: RunContext): number {
    const remaining = ctx.deadline - Date.now();
    if (remaining < MIN_REQUEST_MS) throw new ExecError("The run ran out of time before this request", undefined, "EXECUTION_LIMIT");
    return Math.min(10_000, remaining);
}

export function chargeHttp(ctx: RunContext) {
    if (ctx.counters.http >= ctx.limits.maxHttpCalls)
        throw new ExecError(`A run can make at most ${ctx.limits.maxHttpCalls} HTTP requests`, undefined, "EXECUTION_LIMIT");
    ctx.counters.http++;
}

export async function requestWithRetries(ctx: RunContext, fetch: typeof safeFetch,
    request: { method: string; url: string; headers: Record<string, string>; body?: string }, configured: unknown) {
    const { method, url, headers, body } = request;
    const retries = method === "GET" || method === "HEAD" ? retryLimit(configured) : 0;
    const history: HttpAttempt[] = [];
    ctx.httpAttempts = history;
    for (let attempt = 1; ; attempt++) {
        const timeoutMs = requestTimeout(ctx);
        chargeHttp(ctx);
        ctx.log(`${method} request, attempt ${attempt}`);
        let retryAfter: string | undefined;
        try {
            const res = await fetch(url, { method, headers, body, timeoutMs, onRedirect: () => chargeHttp(ctx) });
            if (Date.now() >= ctx.deadline) throw new ExecError("Workflow deadline reached", undefined, "EXECUTION_LIMIT");
            if (res.status < 400) {
                history.push({ attempt, status: res.status });
                return res;
            }
            retryAfter = res.headers["retry-after"];
            throw httpFailure(res.status, method);
        } catch (cause) {
            const error = transportFailure(cause, method);
            const entry: HttpAttempt = { attempt, code: error.code, status: error.status };
            history.push(entry);
            if (!error.retryable || attempt > retries || ctx.counters.http >= ctx.limits.maxHttpCalls) throw error;
            const now = Date.now();
            const delay = retryDelay(attempt, retryAfter, now);
            if (delay + MIN_REQUEST_MS > ctx.deadline - now) {
                ctx.log("Retry skipped because the delay exceeds the remaining run budget", "warning");
                throw error;
            }
            entry.retryDelayMs = delay;
            ctx.log(`${error.code}. Retrying in ${delay} ms (${attempt}/${retries})`, "warning");
            if (ctx.waitForRetry) await ctx.waitForRetry(delay);
            else await new Promise(resolve => setTimeout(resolve, delay));
            if (ctx.deadline - Date.now() < MIN_REQUEST_MS) throw error;
        }
    }
}

import { useState, useRef, useEffect } from "react";
import { Globe, X, Plus, Trash2, Check, AlertTriangle } from "lucide-react";
import { methods, canRetry, methodOf, urlIssue, headerIssue, type Config } from "@/lib/http-editor";

const field =
    "w-full min-w-0 rounded-xl bg-muted px-3 py-2.5 text-sm text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-foreground";
const caption = "block mb-1.5 text-xs font-semibold";
const row = "flex items-center justify-between gap-3";
function readHeaders(raw: unknown) {
    if (typeof raw === "string" && raw.trim()) {
        try {
            raw = JSON.parse(raw);
        } catch {
            return null;
        }
    }
    if (!raw) return [];
    if (typeof raw !== "object" || Array.isArray(raw)) return null;
    return Object.entries(raw).map(([name, value]) => [
        name,
        typeof value === "string" ? value : JSON.stringify(value),
    ]);
}
type Props = {
    children?: React.ReactNode;
    config: Config;
    name: string;
    description: string;
    handler: string;
    choices: { id: string; label: string }[];
    credentials: string[];
    close: () => void;
    remove: () => void;
    apply: (name: string, description: string, config: Config, target: string) => void;
};
export default function HttpSettings(p: Props) {
    const c = p.config;
    const drawer = useRef<HTMLElement>(null);
    useEffect(() => {
        const previous = document.activeElement;
        drawer.current?.focus({ preventScroll: true });
        return () => {
            if (previous instanceof HTMLElement && previous.isConnected)
                previous.focus({ preventScroll: true });
        };
    }, []);
    const [name, setName] = useState(p.name);
    const [description, setDescription] = useState(p.description);
    const [method, setMethod] = useState(methodOf(c));
    const [url, setUrl] = useState(String(c.url ?? ""));
    const [rows, setRows] = useState(() => readHeaders(c.headers) ?? []);
    const [headersEdited, setHeadersEdited] = useState(false);
    const [rawHeaders, setRawHeaders] = useState(() =>
        readHeaders(c.headers) === null ? String(c.headers) : "",
    );
    const [body, setBody] = useState(
        typeof c.body === "string" ? c.body : JSON.stringify(c.body ?? null, null, 2),
    );
    const [bodyEdited, setBodyEdited] = useState(false);
    const [route, setRoute] = useState(c.onFailure === "route");
    const [target, setTarget] = useState(p.handler);
    const [count, setCount] = useState(canRetry(methodOf(c)) ? Math.min(2, Number(c.maxRetries) || 0) : 0);
    const [removed, setRemoved] = useState(!canRetry(methodOf(c)) && !!c.maxRetries);
    const safe = canRetry(method);
    const handler = p.choices.find((n) => n.id === target);
    let parsed: unknown = c.body;
    let invalidBody = false;
    if (!safe && bodyEdited && body.trim()) {
        try {
            parsed = JSON.parse(body);
        } catch {
            invalidBody = true;
        }
    }
    const headerError = rawHeaders
        ? "Replace the unrecognised headers with valid key-value pairs."
        : headerIssue(rows);
    const error =
        (!name.trim() ? "Give this step a name." : urlIssue(url)) ||
        headerError ||
        (invalidBody ? "Correct the JSON body before applying." : "");
    function save() {
        if (error) return;
        const next: Config = {
            ...c,
            url: url.trim(),
            method,
            maxRetries: safe ? count : 0,
            onFailure: route ? "route" : "stop",
        };
        if (headersEdited) next.headers = Object.fromEntries(rows.map(([key, value]) => [key.trim(), value]));
        if (!safe && bodyEdited) {
            if (body.trim()) next.body = parsed;
            else delete next.body;
        }
        p.apply(name.trim(), description, next, route && handler ? target : "");
    }
    return (
        <aside
            tabIndex={-1}
            ref={drawer}
            aria-label="HTTP request settings"
            onKeyDown={(e) => {
                if (e.key === "Escape") p.close();
            }}
            className="outline-none absolute right-3 top-3 bottom-3 z-50 flex w-[min(360px,calc(100%-24px))] flex-col overflow-hidden rounded-[22px] bg-card text-foreground shadow-2xl"
        >
            <div className={row + " px-5 py-4 border-b"}>
                <Globe size={19} />
                <h3 className="flex-1 font-semibold">HTTP request</h3>
                <button
                    aria-label="Close settings"
                    onClick={p.close}
                    className="rounded-full p-2 hover:bg-muted"
                >
                    <X size={17} />
                </button>
            </div>
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4 text-sm">
                {p.children}
                <label className="block">
                    <span className={caption}>Step name</span>
                    <input className={field} value={name} onChange={(e) => setName(e.target.value)} />
                </label>
                <div>
                    <div className={caption}>Method and URL</div>
                    <div className="flex gap-1.5">
                        <select
                            aria-label="Request method"
                            className={field + " !w-24 shrink-0 !px-2 font-semibold"}
                            value={method}
                            onChange={(e) => {
                                const m = e.target.value;
                                setMethod(m);
                                if (!canRetry(m) && count) {
                                    setRemoved(true);
                                    setCount(0);
                                }
                            }}
                        >
                            {methods.map((m) => (
                                <option key={m}>{m}</option>
                            ))}
                        </select>
                        <input
                            aria-label="Request URL"
                            className={field + " !px-2 !text-xs"}
                            value={url}
                            onChange={(e) => {
                                setUrl(e.target.value);
                                if (count) {
                                    setCount(0);
                                    setRemoved(true);
                                }
                            }}
                            placeholder="https://example.org"
                        />
                    </div>
                </div>
                <details className="group text-xs">
                    <summary className="cursor-pointer py-1 font-medium">
                        Headers ({rows.length}){safe ? "" : ", JSON body"} and description
                    </summary>
                    <div className="space-y-2 pt-2">
                        {rawHeaders && (
                            <button
                                className="text-destructive"
                                onClick={() => {
                                    setHeadersEdited(true);
                                    setRawHeaders("");
                                }}
                            >
                                Clear invalid headers
                            </button>
                        )}
                        {rows.map(([key, value], i) => (
                            <div className="flex gap-1" key={i}>
                                {[key, value].map((v, j) => (
                                    <input
                                        key={j}
                                        aria-label={`Header ${i + 1} ${j ? "value" : "name"}`}
                                        placeholder={j ? "Value" : "Name"}
                                        className={field + " !px-2 !text-xs"}
                                        value={v}
                                        onChange={(e) => {
                                            setHeadersEdited(true);
                                            setRows(
                                                rows.map((r, k) =>
                                                    k !== i
                                                        ? r
                                                        : r.map((s, l) => (j === l ? e.target.value : s)),
                                                ),
                                            );
                                        }}
                                    />
                                ))}
                                <button
                                    aria-label={`Remove header ${i + 1}`}
                                    className="p-1"
                                    onClick={() => {
                                        setHeadersEdited(true);
                                        setRows(rows.filter((_, k) => i !== k));
                                    }}
                                >
                                    <X size={15} />
                                </button>
                            </div>
                        ))}
                        <button
                            className="flex items-center gap-1 rounded-full bg-muted px-3 py-2"
                            onClick={() => {
                                setHeadersEdited(true);
                                setRows([...rows, ["", ""]]);
                            }}
                        >
                            <Plus size={13} />
                            Add header
                        </button>
                        <p className="text-muted-foreground">
                            Use saved keys like {"{{secrets.API_KEY}}"}.{" "}
                            {p.credentials.length > 0 && "Available: " + p.credentials.join(", ")}
                        </p>
                        {!safe && (
                            <label className="block">
                                JSON body
                                <textarea
                                    aria-label="JSON body"
                                    rows={4}
                                    className={field + " mt-1 font-mono"}
                                    value={bodyEdited || c.body != null ? body : ""}
                                    onChange={(e) => {
                                        setBodyEdited(true);
                                        setBody(e.target.value);
                                    }}
                                />
                            </label>
                        )}
                        <label className="block">
                            Description
                            <textarea
                                className={field + " mt-1"}
                                value={description}
                                onChange={(e) => setDescription(e.target.value)}
                            />
                        </label>
                    </div>
                </details>
                <div className="border-t pt-4">
                    <label className="block">
                        <span className="block mb-2 font-semibold">If the request fails</span>
                        <select
                            className={field}
                            value={route ? "route" : "stop"}
                            onChange={(e) => setRoute(e.target.value === "route")}
                        >
                            <option value="stop">Stop workflow</option>
                            <option value="route">Route to error branch</option>
                        </select>
                    </label>
                    {route && (
                        <>
                            <select
                                aria-label="Error handler"
                                className={field + " mt-2"}
                                value={handler?.id ?? ""}
                                onChange={(e) => setTarget(e.target.value)}
                            >
                                <option value="">Connect later on canvas</option>
                                {p.choices.map((n) => (
                                    <option key={n.id} value={n.id}>
                                        {n.label}
                                    </option>
                                ))}
                            </select>
                            <p
                                role="status"
                                className={
                                    "mt-2 flex gap-1.5 text-xs " +
                                    (handler
                                        ? "text-emerald-700 dark:text-emerald-300"
                                        : "text-amber-800 dark:text-amber-300")
                                }
                            >
                                {handler ? (
                                    <>
                                        <Check size={15} />
                                        Connected to {handler.label}
                                    </>
                                ) : (
                                    <>
                                        <AlertTriangle size={15} className="shrink-0" />
                                        Connect the Error output to a step with no other inputs before
                                        running.
                                    </>
                                )}
                            </p>
                        </>
                    )}
                    {p.handler && (!route || target !== p.handler) && (
                        <p className="mt-2 text-xs">
                            Applying disconnects the old error branch. Its steps stay on the canvas.
                        </p>
                    )}
                </div>
                <div className="border-t pt-4">
                    <div className={row}>
                        <span className="font-semibold">Retry temporary failures</span>
                        <button
                            type="button"
                            role="switch"
                            aria-label="Retry temporary failures"
                            aria-checked={!!count && safe}
                            disabled={!safe}
                            onClick={() => {
                                setCount(count ? 0 : 1);
                                setRemoved(false);
                            }}
                            className={`flex h-7 w-12 shrink-0 rounded-full p-1 disabled:opacity-50 ${count && safe ? "bg-volt justify-end" : "bg-muted-foreground/40"}`}
                        >
                            <span className="h-5 w-5 rounded-full bg-foreground dark:bg-black" />
                        </button>
                    </div>
                    {!safe ? (
                        <p role="status" className="mt-2 text-xs leading-5 text-muted-foreground">
                            {removed ? "Applying removes retries. " : ""}Repeating a {method} could duplicate
                            an action. Only GET and HEAD support retries.
                        </p>
                    ) : count > 0 ? (
                        <>
                            <fieldset className="mt-3">
                                <legend className={caption}>Maximum retries</legend>
                                <div className="flex gap-2">
                                    {[1, 2].map((n) => (
                                        <button
                                            key={n}
                                            aria-pressed={count === n}
                                            onClick={() => setCount(n)}
                                            className={`h-9 flex-1 rounded-xl border font-semibold ${count === n ? "bg-foreground text-background" : "bg-card"}`}
                                        >
                                            {n}
                                        </button>
                                    ))}
                                </div>
                            </fieldset>
                            <p className="mt-3 text-xs font-semibold">
                                {count + 1} attempts total. Wait {count === 1 ? "1s" : "1s, then 2s"}.
                            </p>
                            <p className="mt-1 text-xs leading-5 text-muted-foreground">
                                The server can request a longer wait. All attempts share the 30-second run
                                limit.
                            </p>
                        </>
                    ) : (
                        <p className="mt-2 text-xs text-muted-foreground">
                            {removed
                                ? "Retries cleared. Review the destination before enabling again."
                                : "One attempt. Enable only if repeating this request is safe."}
                        </p>
                    )}
                </div>
            </div>
            {error && (
                <p role="alert" className="px-5 py-2 text-xs text-destructive">
                    {error}
                </p>
            )}
            <div className={row + " border-t p-3"}>
                <button onClick={p.remove} aria-label="Delete step" className="p-2 text-destructive">
                    <Trash2 size={16} />
                </button>
                <button onClick={p.close} className="ml-auto px-2 text-sm">
                    Cancel
                </button>
                <button
                    onClick={save}
                    disabled={!!error}
                    className="h-10 rounded-full bg-volt px-4 text-sm font-semibold text-volt-foreground disabled:opacity-40"
                >
                    Apply changes
                </button>
            </div>
        </aside>
    );
}

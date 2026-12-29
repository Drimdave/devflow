"use client";

import { useWorkspace } from "@/components/AccountBoundary";
import { useState, useEffect, useRef, forwardRef, useImperativeHandle } from "react";
import { ArrowUp, Sparkles, X, Maximize2, Minimize2, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

type Need = { name: string; hint: string };

type Message = {
    role: "user" | "assistant";
    content: string;
    /** Saved credentials the generated workflow still needs before it can run. */
    needs?: Need[];
};

type WorkflowData = {
    nodes: any[];
    edges: any[];
};

interface ChatPanelProps {
    getCurrentWorkflow?: () => WorkflowData | null;
    onWorkflowGenerated?: (workflow: WorkflowData, opts?: { fresh?: boolean }) => void;
    /** The canvas has edits that aren't saved yet (starting fresh would discard them). */
    canvasIsDirty?: boolean;
    onGenerationEnd?: () => void;
    onGenerationStart?: () => void;
    resetKey?: number;
    pendingPrompt?: string | null;
    onPendingPromptConsumed?: () => void;
}

export interface ChatPanelHandle {
    sendMessage: (text: string) => void;
}

const ChatPanel = forwardRef<ChatPanelHandle, ChatPanelProps>(function ChatPanel({ getCurrentWorkflow, onWorkflowGenerated, onGenerationStart, onGenerationEnd, canvasIsDirty, resetKey, pendingPrompt, onPendingPromptConsumed }, ref) {
    const { request } = useWorkspace();
    const [isOpen, setIsOpen] = useState(true);
    const [isExpanded, setIsExpanded] = useState(false);
    const initialMessage: Message = {
        role: "assistant",
        content: "Hi! Tell me what you want to automate and I'll draw the workflow on the canvas. I can build with webhooks, schedules, any API (HTTP), Slack, Discord, email (Resend), Postgres (Neon) and AI steps. I can't connect to Gmail, Google Sheets or Notion with one click yet.",
    };
    const [messages, setMessages] = useState<Message[]>([initialMessage]);
    const [pending, setPending] = useState<{
        workflow: WorkflowData; snapshot: string; fresh: boolean;
        changes: string[]; needs: Need[]; ticket: number;
    } | null>(null);
    const [input, setInput] = useState("");
    const [isLoading, setIsLoading] = useState(false);
    const hasConsumedPromptRef = useRef(false);

    // With nodes on the canvas a message edits that workflow, unless the user chooses to start over
    const [mode, setMode] = useState<"edit" | "fresh">("edit");
    const [canvasHasNodes, setCanvasHasNodes] = useState(false);
    useEffect(() => {
        const check = () => setCanvasHasNodes((getCurrentWorkflow?.()?.nodes.length ?? 0) > 0);
        check();
        const t = setInterval(check, 600); // the canvas lives in a ref, so look at it periodically
        return () => clearInterval(t);
    }, [getCurrentWorkflow]);
    const fresh = mode === "fresh" && canvasHasNodes;

    // Docked on wide screens; below xl it's an overlay sheet that starts closed
    const isWide = () => typeof window !== "undefined" && window.matchMedia("(min-width: 1280px)").matches;
    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- needs the real viewport, which isn't known during SSR
        if (!isWide()) setIsOpen(false);
    }, []);
    const endRef = useRef<HTMLDivElement>(null);

    // Keep the latest message in view
    useEffect(() => {
        endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
    }, [messages, isLoading, pending]);

    const generation = useRef(0);
    // Reset chat when switching workflows
    useEffect(() => {
        generation.current++;
        setPending(null);
        setMessages([initialMessage]);
        setInput("");
        setIsLoading(false);
        setMode("edit");
        hasConsumedPromptRef.current = false;
    }, [resetKey]);

    // Auto-submit pending template prompt after reset
    useEffect(() => {
        if (pendingPrompt && !isLoading && !hasConsumedPromptRef.current) {
            hasConsumedPromptRef.current = true;
            setIsOpen(true);
            submitMessage(pendingPrompt);
            if (onPendingPromptConsumed) onPendingPromptConsumed();
        }
    }, [pendingPrompt, resetKey]);

    // Expose sendMessage to parent for template auto-generation
    useImperativeHandle(ref, () => ({
        sendMessage: (text: string) => {
            if (isLoading) return;
            setIsOpen(true);
            submitMessage(text);
        },
    }));

    const submitMessage = async (userMessage: string) => {
        if (!userMessage.trim() || isLoading || pending) return;
        if (fresh && canvasIsDirty && !window.confirm("Start a new workflow? The unsaved changes on this canvas will be discarded.")) return;
        const startingFresh = fresh;

        setInput("");

        // Add user message to chat
        setMessages(prev => [...prev, { role: "user", content: userMessage }]);
        setIsLoading(true);
        const ticket = ++generation.current;
        if (onGenerationStart) onGenerationStart();

        try {
            // Read the LATEST canvas state right now (not a stale snapshot)
            const latestWorkflow = getCurrentWorkflow ? getCurrentWorkflow() : null;
            const hasExistingWorkflow = !startingFresh && latestWorkflow && latestWorkflow.nodes.length > 0;
            const snapshot = JSON.stringify(latestWorkflow ?? null);
            const response = await request("/api/chat", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    message: userMessage,
                    ...(hasExistingWorkflow && { currentWorkflow: latestWorkflow }),
                }),
            });

            const data = await response.json();

            if (ticket !== generation.current) return;
            if (!response.ok) {
                throw new Error(data.error || "Failed to generate workflow");
            }

            if (snapshot !== JSON.stringify(getCurrentWorkflow?.() ?? null)) {
                throw new Error("The canvas changed while I was working. Your edits are safe. Please retry.");
            }
            if (data.clarification) {
                setMessages(prev => [...prev, { role: "assistant", content: data.clarification }]);
                return;
            }
            const needs: Need[] = Array.isArray(data.needsCredentials) ? data.needsCredentials : [];
            if (!Array.isArray(data.httpReview)) throw new Error("Cannot verify this proposal. Refresh and try again.");
            if (data.httpReview.length) {
                setPending({ workflow: data.proposal, snapshot, fresh: startingFresh, changes: data.httpReview, needs, ticket });
                return;
            }
            // Add assistant response: the model's own note when it gave one, plus what the workflow still needs
            const hasExisting = hasExistingWorkflow;
            const count = data.workflow.nodes.length;
            const fallback = startingFresh
                ? `Started a new workflow with ${count} nodes. Your previous one is untouched.`
                : hasExisting
                ? `Updated the workflow. It now has ${count} nodes.`
                : `Built a workflow with ${count} nodes.`;
            setMessages(prev => [
                ...prev,
                {
                    role: "assistant",
                    content: typeof data.note === "string" && data.note ? data.note : fallback,
                    ...(needs.length > 0 && { needs }),
                },
            ]);

            // Notify parent component about the new workflow
            if (onWorkflowGenerated) {
                onWorkflowGenerated(data.workflow, { fresh: startingFresh });
                if (startingFresh) setMode("edit"); // the new canvas is now the one being refined
            }
            // On small screens the chat overlays the canvas; get out of the way so the result is visible
            if (!isWide()) setTimeout(() => setIsOpen(false), 900);
        } catch (error: unknown) {
            if (ticket !== generation.current) return;
            setMessages(prev => [
                ...prev,
                {
                    role: "assistant",
                    content: error instanceof Error ? error.message : "Could not generate this workflow.",
                },
            ]);
        } finally {
            if (ticket === generation.current) {
                setIsLoading(false);
                onGenerationEnd?.();
            }
        }
    };

    function decide(apply: boolean) {
        if (!pending || pending.ticket !== generation.current) return;
        setPending(null);
        const unchanged = pending.snapshot === JSON.stringify(getCurrentWorkflow?.() ?? null);
        const accepted = apply && unchanged;
        if (accepted) {
            onWorkflowGenerated?.(pending.workflow, { fresh: pending.fresh });
            setMode("edit");
            if (!isWide()) setIsOpen(false);
        }
        const content = !apply ? "Proposal discarded. Your canvas is unchanged."
            : !unchanged ? "The canvas changed. Please ask again so I can use your latest edits."
            : "Applied to the canvas. Review your steps before saving or running.";
        setMessages(prev => [...prev, { role: "assistant", content,
            ...(accepted && pending.needs.length ? { needs: pending.needs } : {}) }]);
    }

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!input.trim() || isLoading) return;
        submitMessage(input.trim());
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
        if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            handleSubmit(e);
        }
    };

    if (!isOpen) {
        return (
            <button
                data-chat-launcher=""
                onClick={() => setIsOpen(true)}
                className="fixed bottom-6 right-6 z-30 flex h-14 items-center gap-2 rounded-full bg-foreground pl-4 pr-5 text-sm font-semibold text-background shadow-card transition-transform hover:scale-105 [body[data-node-panel=open]_&]:hidden"
            >
                <Sparkles className="h-5 w-5 text-volt" />
                Ask DevFlow
            </button>
        );
    }

    const suggestions = [
        "Send a Slack alert when a webhook receives an error",
        "Every weekday at 9am, post a reminder to Discord",
        "Call an API every hour and email me if it returns an error",
    ];

    return (
        <div className={cn("flex h-full flex-col overflow-hidden rounded-[22px] border border-border/70 bg-card shadow-card transition-all duration-300 max-xl:w-[min(400px,calc(100vw-24px))] max-xl:shadow-2xl", isExpanded ? "xl:w-[520px]" : "xl:w-[360px]")}>
            {/* Header */}
            <div className="flex items-center justify-between px-5 py-4">
                <div className="flex items-center gap-2.5">
                    <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-foreground text-volt">
                        <Sparkles className="h-4 w-4" />
                    </span>
                    <div>
                        <h2 className="text-sm font-semibold leading-tight">Ask DevFlow</h2>
                        <p className="text-[11px] text-muted-foreground">Describe it, I&apos;ll build it</p>
                    </div>
                </div>
                <div className="flex items-center gap-0.5">
                    <button
                        onClick={() => setIsExpanded(!isExpanded)}
                        className="hidden rounded-lg p-1.5 transition-colors hover:bg-muted xl:block"
                        title={isExpanded ? "Collapse" : "Expand"}
                    >
                        {isExpanded ? <Minimize2 className="h-4 w-4 text-muted-foreground" /> : <Maximize2 className="h-4 w-4 text-muted-foreground" />}
                    </button>
                    <button onClick={() => setIsOpen(false)} className="rounded-lg p-1.5 transition-colors hover:bg-muted" title="Close">
                        <X className="h-4 w-4 text-muted-foreground" />
                    </button>
                </div>
            </div>

            {/* Messages */}
            <div className="flex flex-1 flex-col gap-3 overflow-y-auto px-4 pb-3">
                {messages.map((msg, i) => (
                    <div
                        key={i}
                        className={cn(
                            "max-w-[88%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed",
                            msg.role === "assistant"
                                ? "self-start rounded-tl-md bg-muted text-foreground"
                                : "self-end rounded-tr-md bg-foreground text-background"
                        )}
                    >
                        {msg.content}
                        {msg.needs && msg.needs.length > 0 && (
                            <div className="mt-2.5 space-y-2 border-t border-border/70 pt-2.5">
                                <p className="text-xs font-semibold">Before you press Run, save {msg.needs.length === 1 ? "this credential" : "these credentials"}:</p>
                                {msg.needs.map((n) => (
                                    <div key={n.name} className="rounded-xl bg-background/70 p-2.5">
                                        <div className="flex items-center justify-between gap-2">
                                            <code className="truncate text-xs font-semibold">{n.name}</code>
                                            <button
                                                type="button"
                                                onClick={() => window.open(`/settings?add=${encodeURIComponent(n.name)}`, "_blank", "noopener")}
                                                className="shrink-0 rounded-full bg-foreground px-2.5 py-1 text-[11px] font-semibold text-background hover:opacity-90"
                                            >
                                                Add it
                                            </button>
                                        </div>
                                        <p className="mt-1 text-xs text-muted-foreground">{n.hint}</p>
                                    </div>
                                ))}
                                <p className="text-[11px] text-muted-foreground">Opens Settings in a new tab, so your canvas stays as it is.</p>
                            </div>
                        )}
                    </div>
                ))}

                {messages.length === 1 && !isLoading && (
                    <div className="mt-1 flex flex-col gap-2">
                        {suggestions.map((s) => (
                            <button
                                key={s}
                                onClick={() => submitMessage(s)}
                                className="group flex items-center justify-between gap-3 rounded-2xl border border-border px-3.5 py-2.5 text-left text-[13px] text-muted-foreground transition-all hover:border-foreground/25 hover:text-foreground"
                            >
                                {s}
                                <ArrowUp className="h-3.5 w-3.5 shrink-0 rotate-45 opacity-0 transition-opacity group-hover:opacity-100" />
                            </button>
                        ))}
                    </div>
                )}

                {isLoading && (
                    <div className="flex items-center gap-2 self-start rounded-2xl rounded-tl-md bg-muted px-4 py-2.5 text-sm text-muted-foreground">
                        <span className="flex gap-1">
                            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-foreground/60 [animation-delay:-0.3s]" />
                            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-foreground/60 [animation-delay:-0.15s]" />
                            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-foreground/60" />
                        </span>
                        Building your workflow
                    </div>
                )}
                {pending && (
                    <section aria-label="Review HTTP changes" aria-live="polite" className="rounded-2xl border bg-card p-4 text-sm">
                        <h3 className="font-semibold">Review HTTP changes</h3>
                        {pending.changes.map((line, i) => (
                            <p key={i} className="mt-3 whitespace-pre-line break-words border-l-2 border-foreground pl-3 leading-6">{line}</p>
                        ))}
                        <p className="mt-3 text-xs leading-5 text-muted-foreground">
                            {pending.fresh ? "This replaces the current canvas. " : ""}
                            Applies the entire proposal ({pending.workflow.nodes.length} steps). Nothing runs now.
                        </p>
                        <div className="mt-4 flex justify-end gap-2">
                            <button type="button" className="rounded-full border px-4 py-2" onClick={() => decide(false)}>Discard</button>
                            <button type="button" className="rounded-full bg-volt px-4 py-2 font-semibold text-volt-foreground" onClick={() => decide(true)}>Apply to canvas</button>
                        </div>
                    </section>
                )}
                <div ref={endRef} />
            </div>

            {/* Input */}
            <form onSubmit={handleSubmit} className="p-3">
                {canvasHasNodes && (
                    <div role="radiogroup" aria-label="What should your message do?" className="mb-2 flex gap-1 rounded-full bg-muted p-1 text-xs font-medium">
                        {([["edit", "Edit this workflow"], ["fresh", "Start fresh"]] as const).map(([value, label]) => (
                            <button
                                key={value}
                                type="button"
                                role="radio"
                                aria-checked={mode === value}
                                disabled={isLoading || !!pending}
                                onClick={() => setMode(value)}
                                className={cn("h-8 flex-1 rounded-full px-3 transition-colors disabled:opacity-60", mode === value ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground")}
                            >
                                {label}
                            </button>
                        ))}
                    </div>
                )}
                <div className="relative rounded-3xl bg-muted p-1.5 transition-shadow focus-within:ring-2 focus-within:ring-foreground/15">
                    <textarea aria-label="Message DevFlow"
                        value={input}
                        onChange={(e) => setInput(e.target.value)}
                        onKeyDown={handleKeyDown}
                        placeholder={pending ? "Review the proposal above…" : fresh ? "Describe the new workflow…" : canvasHasNodes ? "Describe a change…" : "Describe your workflow…"}
                        disabled={isLoading || !!pending}
                        rows={2}
                        className="min-h-[56px] w-full resize-none bg-transparent px-3 py-2 pr-12 text-sm outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50"
                    />
                    <button
                        type="submit"
                        disabled={!input.trim() || isLoading || !!pending}
                        className="absolute bottom-2.5 right-2.5 flex h-9 w-9 items-center justify-center rounded-full bg-foreground text-background transition-transform hover:scale-105 disabled:scale-100 disabled:opacity-30"
                        aria-label="Send"
                    >
                        {isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowUp className="h-4 w-4" strokeWidth={2.5} />}
                    </button>
                </div>
                <p className="mt-2 text-center text-[10px] text-muted-foreground">
                    {pending ? "Apply or discard to continue" : fresh ? "Your current workflow stays saved." : "Enter to send · Shift+Enter for a new line"}
                </p>
            </form>
        </div>
    );
});

export default ChatPanel;

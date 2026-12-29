"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { signOut, useSession } from "@/lib/auth-client";
import { ACCOUNT_HEADER, announceSessionChange, SESSION_CHANGE } from "@/lib/account";
import { showToast } from "@/components/ui/Toast";

type Workspace = {
    owner: string;
    logout: () => Promise<void>;
    signingOut: boolean;
    request: (url: string, init?: RequestInit) => Promise<Response>;
};
const Account = createContext<Workspace | null>(null);
export function useWorkspace() {
    const value = useContext(Account);
    if (!value) throw new Error("Workspace requires a verified session");
    return value;
}

export default function AccountBoundary({ owner, children }: { owner: string; children: ReactNode }) {
    const { data, isPending, error } = useSession();
    const [signingOut, setSigningOut] = useState(false);
    const [leaving, setLeaving] = useState(false);
    const busy = useRef(false);
    const closed = useRef(false);
    const requests = useRef<Set<AbortController>>(new Set());

    const leave = useCallback(() => {
        if (closed.current) return;
        closed.current = true;
        setLeaving(true);
        for (const controller of requests.current) controller.abort();
    }, []);

    useEffect(() => {
        if (leaving) window.location.replace("/");
    }, [leaving]);

    useEffect(() => {
        if (!isPending && !error && data?.user.id !== owner) leave();
    }, [data, isPending, error, owner, leave]);

    useEffect(() => {
        const storage = (event: StorageEvent) => { if (event.key === SESSION_CHANGE) leave(); };
        const restored = (event: PageTransitionEvent) => { if (event.persisted) leave(); };
        let channel: BroadcastChannel | undefined;
        try {
            channel = new BroadcastChannel(SESSION_CHANGE);
            channel.onmessage = leave;
        } catch { /* storage and the session observer still work */ }
        window.addEventListener("storage", storage);
        window.addEventListener("pageshow", restored);
        const active = requests.current;
        return () => {
            window.removeEventListener("storage", storage);
            window.removeEventListener("pageshow", restored);
            channel?.close();
            for (const controller of active) controller.abort();
        };
    }, [leave]);

    const request = useCallback(async (url: string, init: RequestInit = {}) => {
        if (closed.current || busy.current) throw new DOMException("Workspace closed", "AbortError");
        const headers = new Headers(init.headers);
        headers.set(ACCOUNT_HEADER, owner);
        const controller = new AbortController();
        requests.current.add(controller);
        try {
            const signal = init.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal;
            const response = await fetch(url, { ...init, headers, signal });
            if (response.status === 401) leave();
            return response;
        } finally {
            requests.current.delete(controller);
        }
    }, [owner, leave]);

    const logout = async () => {
        if (busy.current || closed.current) return;
        busy.current = true;
        setSigningOut(true);
        try {
            const result = await signOut();
            if (result.error) throw new Error();
            announceSessionChange();
            leave();
        } catch {
            busy.current = false;
            setSigningOut(false);
            showToast("Sign-out could not be confirmed. Please try again.", "error");
        }
    };

    if (leaving || isPending) return <div role="status">Checking session…</div>;
    if (error) return <button onClick={() => window.location.reload()}>Session unavailable. Reload DevFlow</button>;
    if (data?.user.id !== owner) return null;
    return <Account.Provider value={{ owner, logout, signingOut, request }}>{children}</Account.Provider>;
}

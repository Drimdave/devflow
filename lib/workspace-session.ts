import { auth } from "@/lib/auth";
import { matchesAccount } from "@/lib/account";

export async function workspaceSession(headers: Headers) {
    const session = await auth.api.getSession({ headers });
    return session && matchesAccount(headers, session.user.id) ? session : null;
}

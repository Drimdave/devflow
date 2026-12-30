// Stable, public metadata. Never copy exception objects, URLs, bodies or headers here.
const categories = {
    INVALID_CONFIGURATION: "validation",
    INVALID_OUTPUT_REFERENCE: "validation",
    MISSING_CREDENTIAL: "authentication",
    REQUEST_BLOCKED: "permission",
    HTTP_UNAUTHORIZED: "authentication",
    HTTP_FORBIDDEN: "permission",
    HTTP_RATE_LIMITED: "rate_limit",
    HTTP_CLIENT_ERROR: "http",
    HTTP_SERVICE_UNAVAILABLE: "service",
    HTTP_SERVER_ERROR: "service",
    REQUEST_TIMEOUT: "timeout",
    NETWORK_ERROR: "network",
    DATABASE_ERROR: "database",
    PROVIDER_ERROR: "service",
    EXECUTION_LIMIT: "execution_limit",
    INTERNAL_ERROR: "internal",
} as const;

type Code = keyof typeof categories;
export interface FailureInfo {
    code: Code;
    category: typeof categories[Code];
    status?: number;
    nodeId?: string;
    attempt: number;
    retryable: boolean;
    message: string;
}

export class ExecError extends Error {
    constructor(message: string, public output?: unknown, public code: Code = "INVALID_CONFIGURATION",
        public status?: number, public retryable = false) {
        super(message);
    }
}

export function httpFailure(status: number, method: string, message = `HTTP ${status}`) {
    const code = status === 401 ? "HTTP_UNAUTHORIZED" : status === 403 ? "HTTP_FORBIDDEN"
        : status === 429 ? "HTTP_RATE_LIMITED" : status === 503 ? "HTTP_SERVICE_UNAVAILABLE"
        : status === 408 ? "REQUEST_TIMEOUT" : status >= 500 ? "HTTP_SERVER_ERROR" : "HTTP_CLIENT_ERROR";
    const retryable = ["GET", "HEAD"].includes(method) && [408, 429, 500, 502, 503, 504].includes(status);
    return new ExecError(message, { status }, code, status, retryable);
}

export function failureInfo(error: ExecError, nodeId?: string, attempts?: number): FailureInfo {
    const { code, status, retryable, message } = error;
    return {
        code, category: categories[code], retryable, message,
        ...(status !== undefined && { status }),
        ...(nodeId !== undefined && { nodeId }),
        attempt: nodeId === undefined ? 0 : attempts ?? 1,
    };
}

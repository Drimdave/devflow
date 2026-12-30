// Check the database on every session lookup. A cached cookie can otherwise
// outlive a session revoked by password reset or remote sign-out.
export const sessionPolicy = {
    cookieCache: { enabled: false },
} as const;

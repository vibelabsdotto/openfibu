"use client";

import { createAuthClient } from "better-auth/react";

// Same-origin Next rewrite forwards to the existing Nest/Better Auth backend.
export const authClient = createAuthClient({
  basePath: "/api/auth",
  fetchOptions: { credentials: "include" },
});

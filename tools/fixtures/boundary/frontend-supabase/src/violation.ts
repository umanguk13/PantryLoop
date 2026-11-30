// DELIBERATE VIOLATION (Requirement 2.5: any @supabase/* import in the frontend).
// Never linted by the normal run (tools/fixtures/** is ignored in eslint.config.mjs).
// Proven by tools/scripts/boundary-fixture-frontend.test.mjs, which lints this file as if it lived at the path below.
// @lint-as libs/frontend/core/auth/src/lib/client.ts
import { createClient } from "@supabase/supabase-js";

export const client = createClient;

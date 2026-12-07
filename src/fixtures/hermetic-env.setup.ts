import { isHostSessionKey } from "./hermetic-env.js";

// Vitest setupFiles entry (QA-M1); see hermetic-env.ts.
for (const key of Object.keys(process.env)) if (isHostSessionKey(key)) delete process.env[key];

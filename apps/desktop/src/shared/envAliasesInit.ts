/**
 * Side-effect module: folds `DAEX_*` environment variables into the `ADE_*`
 * names the code reads (see `envAliases.ts`). Every DAEX entry point imports
 * it before anything that reads `process.env.ADE_*` at load time. ES imports
 * are hoisted, so a call in the entry's own body would run too late.
 *
 * DAEX-WINDOW: delete this module and its imports when `envAliases.ts` goes.
 */
import { applyDaexEnvAliasesToProcess } from "./envAliases";

applyDaexEnvAliasesToProcess();

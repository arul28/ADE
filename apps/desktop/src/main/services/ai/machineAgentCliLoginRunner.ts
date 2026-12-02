import { userProcessEnv } from "../shared/hostRuntimeEnv";
import { spawnLoginPty, stopLoginPty } from "../shared/cliLoginPty";
import { pinnedLoginCliState } from "../pty/pinnedProviderCli";
import { withTimeout } from "../shared/withTimeout";
import { resolveKimiCodeLogin } from "../shared/kimiCodeLogin";
import { checkDroidSavedLogin, droidSavedLoginFiles, readAgentCliSavedLogin } from "./authDetector";
import { createAgentCliLoginRunner, type AgentCliLoginRunner } from "./agentCliLoginRunner";
import { setAsideLoginFiles } from "./agentCliLoginSetAside";
import { noteProviderLoginChanged } from "./providerLoginChanged";

/** The account call that retires a dead copy waits at most this long; the sign-in goes on either way. */
const RETIRE_LIMIT_MS = 5_000;

let runner: AgentCliLoginRunner | null = null;

/**
 * The one agent CLI sign-in runner for this machine, shared by the local IPC
 * handlers and the `ai.cliLogin*` actions a pinned Settings page calls, so a
 * sign-in started through one is readable through the other.
 */
export function getMachineAgentCliLoginRunner(): AgentCliLoginRunner {
  if (runner) return runner;
  runner = createAgentCliLoginRunner({
    resolveCli: pinnedLoginCliState,
    baseEnv: () => userProcessEnv(),
    spawnPty: spawnLoginPty,
    stopPty: stopLoginPty,
    readSavedLogin: readAgentCliSavedLogin,
    // The one "login changed" path: the CLI cache, that provider's probe
    // verdict and runtime health, and every status payload built on them.
    onSignedIn: (provider) => noteProviderLoginChanged(provider),
    // Droid opens its session on a saved login, and Kimi keeps one: their
    // dead logins move aside. Only Droid has a cheap check of its own (`droid
    // doctor`); Kimi's is moved on the chat card's word alone.
    verifySavedLogin: async (provider, cli, env) => (provider === "droid" ? await checkDroidSavedLogin(cli, env) : "unknown"),
    setAsideSavedLogin: (provider, env) => {
      if (provider === "droid") return setAsideLoginFiles(droidSavedLoginFiles(env));
      const kimi = provider === "kimi" ? resolveKimiCodeLogin({ env }) : null;
      return kimi ? setAsideLoginFiles([kimi.credentialPath]) : null;
    },
    // A dead copy that came down from the account leaves it, so the sync down
    // and DAEX Cloud stop using it; the fresh login is captured in its place.
    retireDeadAccountCopy: async (provider) => {
      const { providerLoginSync } = await import("../providerLogins/providerLoginSync");
      const sync = providerLoginSync();
      if (sync) await withTimeout(sync.retireDeadCopy(provider).catch(() => null), RETIRE_LIMIT_MS);
    },
  });
  // A sign-in still open when the process ends would leave its CLI running.
  // The desktop app and the headless runtime both exit through here.
  const created = runner;
  process.once("exit", () => created.disposeAll());
  return runner;
}

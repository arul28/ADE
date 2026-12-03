/**
 * Where an `ade`/`daex` argv asks for help. The CLI prints help instead of
 * running a command that asks for it, and plan mode's read-only check in the
 * desktop app (`readOnlyShellCommand.ts`) lets a help request through as a
 * read. Both read help here, so the check never calls a command help that the
 * CLI then runs.
 *
 * No imports: the desktop main process and the SDK workers load this file.
 */

/** The value-carrying flags of a command family: a `--` right after one is its value. */
type ValueCarriers = ReadonlySet<string>;

/**
 * The index of the `--` that ends this command's own argv, or -1.
 *
 * A `--` directly after a value-carrying flag is that flag's value, not the
 * terminator: `--value --`, `--text --`, `--url --` and `--reason --` are how a
 * person passes a literal `--`, and `readValue` consumes it. Only a `--` that
 * no flag is waiting on fences off the tail.
 */
export function terminatorIndex(args: readonly string[], carriers: ValueCarriers): number {
  let previousTokenWasValueCarrier = false;
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]!;
    if (token === "--") {
      if (previousTokenWasValueCarrier) {
        previousTokenWasValueCarrier = false;
        continue;
      }
      return index;
    }
    if (token.startsWith("-")) {
      const flagName = token.includes("=")
        ? token.slice(0, token.indexOf("="))
        : token;
      previousTokenWasValueCarrier =
        !token.includes("=") && carriers.has(flagName);
      continue;
    }
    previousTokenWasValueCarrier = false;
  }
  return -1;
}

/**
 * Whether `args` holds `--help` or `-h` before its terminator. Help wins over
 * any value: this scan does not skip the token after a value-carrying flag,
 * so `ios-sim launch --device --help` prints help instead of launching a
 * device literally named "--help". `--flag=--help` and a `--help` fenced past
 * the terminator are the two ways to pass the literal string.
 */
export function helpFlagBeforeTerminator(args: readonly string[], carriers: ValueCarriers): boolean {
  const end = terminatorIndex(args, carriers);
  const searchable = end >= 0 ? args.slice(0, end) : args;
  return searchable.some((token) => token === "--help" || token === "-h");
}

const NO_VALUE_CARRIERS: ValueCarriers = new Set();
/** Output switches the CLI reads for itself; they never take the next word. */
const OUTPUT_SWITCHES: ReadonlySet<string> = new Set(["--text", "--json"]);

/**
 * Whether the CLI answers this whole argv (the words after `daex`) with help
 * on every route it can take, so a caller may count it as a read. Stricter
 * than the CLI, never looser:
 *
 * - Every `--` ends the search. The CLI reads a `--` right after a value flag
 *   as that flag's value, which only ever moves its end later.
 * - A help word right after a bare flag does not count, unless that flag is an
 *   output switch. A flag read before the plan (`--project-root`,
 *   `--machine`) can take the word as its value, and the command then runs.
 * - `main` answers its internal runners (`__ade-…`) and git's credential
 *   helper before it reads a single flag, so nothing there is help.
 */
export function argvAlwaysShowsHelp(argv: readonly string[]): boolean {
  const first = argv[0] ?? "";
  if (first.startsWith("__") || (first === "git" && argv[1] === "credential")) return false;
  const end = terminatorIndex(argv, NO_VALUE_CARRIERS);
  const searchable = end >= 0 ? argv.slice(0, end) : argv;
  return searchable.some((token, index) => {
    if (token !== "--help" && token !== "-h") return false;
    const previous = searchable[index - 1];
    return previous === undefined
      || !previous.startsWith("-")
      || previous.includes("=")
      || OUTPUT_SWITCHES.has(previous);
  });
}

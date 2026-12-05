// Run with `npm run test:lint-tooling` (node --test). Lives outside src/, so the
// desktop vitest suite does not collect it; CI runs it in the lint-desktop job.
import { createRequire } from "node:module";
import { describe, it } from "node:test";
import { RuleTester } from "eslint";
import plugin from "./ade-ui.mjs";

const require = createRequire(import.meta.url);

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({
  parser: require.resolve("@typescript-eslint/parser"),
  parserOptions: { ecmaVersion: "latest", sourceType: "module", ecmaFeatures: { jsx: true } },
});

const FILE = "/repo/apps/desktop/src/renderer/components/lanes/Thing.tsx";
const rule = (name) => plugin.rules[name];

tester.run("no-native-dialogs", rule("no-native-dialogs"), {
  valid: [
    "const ok = await confirmDialog({ title: 'Delete?' });",
    // A local function named confirm is not the native dialog.
    "function confirm(x) { return x; } confirm(1);",
    "const prompt = (s) => s; prompt('x');",
    "props.confirm();",
    "api.alert('x');",
  ],
  invalid: [
    { code: "window.confirm('Delete?');", errors: [{ messageId: "confirm" }] },
    { code: "if (!confirm('Delete?')) return;", errors: [{ messageId: "confirm" }] },
    { code: "const name = window.prompt('Name');", errors: [{ messageId: "prompt" }] },
    { code: "prompt('Name');", errors: [{ messageId: "prompt" }] },
    { code: "alert('Done');", errors: [{ messageId: "alert" }] },
    { code: "globalThis.alert('Done');", errors: [{ messageId: "alert" }] },
    { code: "window['confirm']('x');", errors: [{ messageId: "confirm" }] },
    { code: "window.confirm?.('x');", errors: [{ messageId: "confirm" }] },
  ],
});

tester.run("no-adhoc-notice-component", rule("no-adhoc-notice-component"), {
  valid: [
    {
      code: "import { Banner } from '../ui/notice';\nexport function RebaseBanner() { return <Banner model={m} />; }",
      filename: FILE,
    },
    {
      code: "import { showToast } from '../app/toast/toastStore';\nexport const SavedToast = () => null;",
      filename: FILE,
    },
    {
      code: "import { Banner } from '../../ui/notice/Banner';\nexport const X = memo(function OutageNotice() { return null; });",
      filename: FILE,
    },
    {
      // Relative import resolved against the file: components/app/x.tsx -> ./toast/toastStore.
      code: "import { showToast } from './toast/toastStore';\nexport function UndoToast() { return null; }",
      filename: "/repo/apps/desktop/src/renderer/components/app/UndoToast.tsx",
    },
    // Not components: lowercase, plural hook names, non-function values.
    "export function useLaneEventToasts() {}",
    "const bannerNotice = () => null;",
    "const ERROR_BANNER = 'x';",
    "export function BannerList() { return null; }",
  ],
  invalid: [
    {
      code: "export function PrRebaseBanner() { return <div className='rounded border' />; }",
      errors: [{ messageId: "adhoc", data: { name: "PrRebaseBanner" } }],
    },
    {
      code: "const SavedToast = () => <div />;\nconst QuotaCallout = memo(() => null);",
      errors: [{ messageId: "adhoc" }, { messageId: "adhoc" }],
    },
    {
      code: "import { X } from '../ui/Button';\nexport const UpdateSnackbar = forwardRef(() => null);\nclass LegacyNotice {}",
      errors: [{ messageId: "adhoc" }, { messageId: "adhoc" }],
    },
  ],
});

tester.run("no-fixed-overlay", rule("no-fixed-overlay"), {
  valid: [
    "const s = { position: 'absolute' };",
    "<div className='fixed-width flex' />;",
    "<div className='prefixed' />;",
    "const label = 'fixed';", // not a class list
    "doThing('fixed');",
    "<div title='fixed' />;",
    "<div className={open ? 'block' : 'hidden'} />;",
    "<div className={cond === 'fixed' ? 'a' : 'b'} />;",
  ],
  invalid: [
    { code: "const s = { position: 'fixed', inset: 0 };", errors: [{ messageId: "style" }] },
    { code: "<div style={{ position: \"fixed\" }} />;", errors: [{ messageId: "style" }] },
    { code: "const s = { position: open ? 'fixed' : 'relative' };", errors: [{ messageId: "style" }] },
    { code: "const s = { 'position': 'fixed' };", errors: [{ messageId: "style" }] },
    { code: "<div className='fixed inset-0' />;", errors: [{ messageId: "className" }] },
    { code: "<div className=\"md:fixed top-0\" />;", errors: [{ messageId: "className" }] },
    { code: "<div className={`fixed ${pos} z-10`} />;", errors: [{ messageId: "className" }] },
    { code: "<div className={cn('inset-0', open && 'fixed')} />;", errors: [{ messageId: "className" }] },
    { code: "const cls = clsx('fixed', 'inset-0');", errors: [{ messageId: "className" }] },
    { code: "<div className={open ? 'fixed inset-0' : 'hidden'} />;", errors: [{ messageId: "className" }] },
    { code: "<div className={'a ' + 'fixed'} />;", errors: [{ messageId: "className" }] },
  ],
});

tester.run("no-raw-z-index", rule("no-raw-z-index"), {
  valid: [
    "const s = { zIndex: 10 };",
    "const s = { zIndex: 49 };",
    "const s = { zIndex: Z_LAYERS.dialog };",
    "const s = { zIndex: -1 };",
    "<div className='z-10 z-40 z-[49]' />;",
    "const x = { depth: 200 };",
    "const label = 'z-50';", // not a class list
  ],
  invalid: [
    {
      code: "const s = { zIndex: 50 };",
      errors: [{ messageId: "style", data: { value: "50" } }],
    },
    { code: "<div style={{ zIndex: 9999 }} />;", errors: [{ messageId: "style" }] },
    { code: "const s = { zIndex: open ? 200 : 1 };", errors: [{ messageId: "style" }] },
    { code: "const s = { zIndex: '100' };", errors: [{ messageId: "style" }] },
    {
      code: "<div className='fixed z-[120]' />;",
      errors: [{ messageId: "className", data: { token: "z-[120]" } }],
    },
    { code: "<div className='relative z-50' />;", errors: [{ messageId: "className", data: { token: "z-50" } }] },
    { code: "<div className={cn('a', 'hover:z-[60]')} />;", errors: [{ messageId: "className" }] },
    { code: "<div className={`z-[200] ${x}`} />;", errors: [{ messageId: "className" }] },
  ],
});

tester.run("no-legacy-banner-import", rule("no-legacy-banner-import"), {
  valid: [
    { code: "import { Banner } from '../ui/notice';", filename: FILE },
    { code: "import { Banner } from './Banner';", filename: FILE },
    { code: "import { toast } from './toastStore';", filename: FILE },
    { code: "import x from 'sonnerish';", filename: FILE },
  ],
  invalid: [
    {
      code: "import { Banner } from '../shared/Banner';",
      filename: FILE,
      errors: [{ messageId: "banner" }],
    },
    {
      code: "import { Banner } from './Banner';",
      filename: "/repo/apps/desktop/src/renderer/components/shared/Other.tsx",
      errors: [{ messageId: "banner" }],
    },
    {
      code: "import { Banner } from '@/renderer/components/shared/Banner';",
      filename: FILE,
      errors: [{ messageId: "banner" }],
    },
    { code: "import { toast } from 'sonner';", errors: [{ messageId: "toast", data: { source: "sonner" } }] },
    { code: "import toast from 'react-hot-toast';", errors: [{ messageId: "toast" }] },
    { code: "import * as Toast from '@radix-ui/react-toast';", errors: [{ messageId: "toast" }] },
    { code: "import 'react-toastify/dist/ReactToastify.css';", errors: [{ messageId: "toast" }] },
    { code: "const t = await import('sonner');", errors: [{ messageId: "toast" }] },
    { code: "export { toast } from 'sonner';", errors: [{ messageId: "toast" }] },
  ],
});

tester.run("no-legacy-brand-name", rule("no-legacy-brand-name"), {
  valid: [
    "<p>{BRAND.NAME} keeps your lanes in sync.</p>;",
    "<p>Open in DAEX</p>;",
    // Internal identifiers and code strings are not copy.
    "const home = process.env.ADE_HOME;",
    "const dir = '.ade/worktrees';",
    "const link = 'ade://lane/1';",
    "const label = 'ADE Cloud';", // a constant, not rendered here
    "<div data-testid='ADE' className='ADE' />;",
    "<p>{x === 'ADE' ? 'a' : 'b'}</p>;",
    "<input placeholder='ADE-264' />;", // Linear key
    "<p>ADE_RUNTIME_PIPE</p>;",
    "showToast({ id: 'ADE', tone: 'info', title: 'Lane created' });",
    "const opts = { title: 'ADE' }; doThing(opts);",
    "type Name = 'ADE';",
    "<div style={{ fontFamily: 'ADE' }} />;",
  ],
  invalid: [
    { code: "<p>Restart ADE to finish.</p>;", errors: [{ messageId: "legacy" }] },
    { code: "<p>{ready ? 'ADE is ready' : 'Starting'}</p>;", errors: [{ messageId: "legacy" }] },
    { code: "<button title='Open ADE Cloud' />;", errors: [{ messageId: "legacy" }] },
    { code: "<input aria-label={`Search ${n} ADE chats`} />;", errors: [{ messageId: "legacy" }] },
    { code: "<Row confirmLabel=\"Quit ADE\" />;", errors: [{ messageId: "legacy" }] },
    { code: "showToast({ tone: 'info', title: 'ADE updated' });", errors: [{ messageId: "legacy" }] },
    {
      code: "await confirmDialog({ title: 'Quit?', message: 'ADE stops every chat.', actions: [{ label: 'Keep ADE' }] });",
      errors: [{ messageId: "legacy" }, { messageId: "legacy" }],
    },
    { code: "useAppBanner(down && { id: 'x', tone: 'error', detail: 'ADE cannot reach the relay.' });", errors: [{ messageId: "legacy" }] },
    { code: "<Banner model={{ id: 'x', tone: 'info', title: 'New in ADE' }} />;", errors: [{ messageId: "legacy" }] },
  ],
});

tester.run("no-locale-compare-with-options", rule("no-locale-compare-with-options"), {
  valid: [
    "a.localeCompare(b);",
    "a.localeCompare(b, 'en');",
    "compareTextInsensitive(a, b);",
  ],
  invalid: [
    {
      code: "a.localeCompare(b, undefined, { sensitivity: 'base' });",
      errors: [{ messageId: "options" }],
    },
    {
      code: "items.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));",
      errors: [{ messageId: "options" }],
    },
  ],
});

tester.run("no-primary-lane-copy", rule("no-primary-lane-copy"), {
  valid: [
    "<p>Main checkout</p>;",
    "const kind = 'primary lane';", // not rendered
    "<div data-testid='primary lane' />;",
  ],
  invalid: [
    { code: "<p>Switch to Primary lane</p>;", errors: [{ messageId: "copy" }] },
    { code: "<button title='Open primary lane' />;", errors: [{ messageId: "copy" }] },
    { code: "showToast({ tone: 'info', title: 'Primary lane updated' });", errors: [{ messageId: "copy" }] },
  ],
});

tester.run("no-raw-lane-name", rule("no-raw-lane-name"), {
  valid: [
    "<span>{laneDisplayName(lane)}</span>;",
    "<span>{user.name}</span>;",
    "const raw = lane.name;",
  ],
  invalid: [
    { code: "<span>{lane.name}</span>;", errors: [{ messageId: "raw" }] },
    { code: "<span>{activeLane.name}</span>;", errors: [{ messageId: "raw" }] },
    { code: "<>{item.lane?.name}</>;", errors: [{ messageId: "raw" }] },
  ],
});

tester.run("no-pin-object-effect-dep", rule("no-pin-object-effect-dep"), {
  valid: [
    "useEffect(() => {}, [pin?.key]);",
    "useCallback(() => {}, [runtimePin?.key]);",
    "useMemo(() => 1, [other]);",
  ],
  invalid: [
    { code: "useEffect(() => {}, [pin]);", errors: [{ messageId: "pinObj", data: { hook: "useEffect", name: "pin" } }] },
    { code: "useCallback(() => {}, [a, runtimePin]);", errors: [{ messageId: "pinObj", data: { hook: "useCallback", name: "runtimePin" } }] },
    { code: "React.useMemo(() => 1, [pin]);", errors: [{ messageId: "pinObj", data: { hook: "useMemo", name: "pin" } }] },
  ],
});

tester.run("no-direct-env-path", rule("no-direct-env-path"), {
  valid: [
    "getPathEnvValue(process.env);",
    "setPathEnvValue(env, next);",
    "const p = obj.PATH;",
  ],
  invalid: [
    { code: "const p = process.env.PATH;", errors: [{ messageId: "direct" }] },
    { code: "env.PATH = '/usr/bin';", errors: [{ messageId: "direct" }] },
    { code: "const p = childEnv.PATH;", errors: [{ messageId: "direct" }] },
  ],
});

tester.run("no-missing-windows-hide", rule("no-missing-windows-hide"), {
  valid: [
    "import { spawn } from 'node:child_process';\nspawn('git', ['status'], { windowsHide: true });",
    "import { execFileSync } from 'child_process';\nexecFileSync('git', ['status'], { cwd, windowsHide: true });",
    "import { spawn } from 'node:child_process';\nspawn('git', ['status'], { ...opts });",
    "spawn('not-imported', ['a'], { cwd });",
  ],
  invalid: [
    {
      code: "import { spawn } from 'node:child_process';\nspawn('git', ['status'], { cwd });",
      errors: [{ messageId: "missing", data: { fn: "spawn" } }],
    },
    {
      code: "import { execFile } from 'child_process';\nexecFile('git', ['status']);",
      errors: [{ messageId: "missing", data: { fn: "execFile" } }],
    },
    {
      code: "import * as cp from 'node:child_process';\ncp.spawnSync('git', ['status'], { encoding: 'utf8' });",
      errors: [{ messageId: "missing", data: { fn: "spawnSync" } }],
    },
  ],
});

tester.run("no-cross-app-relative-import", rule("no-cross-app-relative-import"), {
  valid: [
    "import { isPathInside } from './pathCompare';",
    "import { BRAND } from '../../../shared/brand';",
  ],
  invalid: [
    {
      code: "import { x } from '../../../../../ade-cli/src/lib/trustedWindowsTools';",
      errors: [{ messageId: "crossApp" }],
    },
  ],
});

tester.run("no-handrolled-path-env-key", rule("no-handrolled-path-env-key"), {
  valid: [
    "const val = getPathEnvValue(env, 'win32');",
    "if (k.toLowerCase() === 'home') {}",
  ],
  invalid: [
    { code: "Object.keys(env).find((k) => k.toLowerCase() === 'path');", errors: [{ messageId: "handrolled" }] },
    { code: "if ('PATH' === key.toUpperCase()) {}", errors: [{ messageId: "handrolled" }] },
  ],
});

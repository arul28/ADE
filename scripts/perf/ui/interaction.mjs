#!/usr/bin/env node
// node scripts/perf/ui/interaction.mjs tabs|chats|projects|pickers|lanes [rounds]
// What a switch costs the reader: the time from the click to the first frame
// that shows a change, the time until the page stops changing, and how long the
// main thread was busy in between. Finer than long tasks alone, which miss
// every frame under 50 ms. See docs/perf/macos-baseline.md.
// Three clocks, all from the click:
//   settled          the last DOM change of any kind (the number this script always reported)
//   content settled  the last DOM change that is not decoration or a ticker (settle.mjs)
//   content ready    the first frame where the page's <main> has text that was not there
//                    when the click began; chats reads the Work page's <main>, so it is early
//   tabs   round-robin over the app's tabs (history navigation)
//   chats  round-robin over the visible Work chat cards
//   projects  round-robin over the open project tabs in the top bar
//   lanes     the Lanes list from the switch: first row, first other-machine row,
//             last PR chip, rows that changed State group, and whether a loading or
//             empty message showed; for Work→Lanes, project A→B→A and a reload
//             (see `runLanesMode`). CAP_MS sets the longest watch (default 8000).
//   pickers   the composer's model, effort and permission pickers: open each,
//             and switch the model picker's provider rail (Work, a chat composer
//             on screen). Each target closes its popover before the next.
// --hash (or CDP_HASH_ROUTES=1) navigates the packaged app's hash routes; it is
// automatic on a file: page. See target.mjs.
// Round 1 is the cold visit; the summary reports it apart from the warm rounds.
import { findPage, navigateStatement, positionalArgs, useHashRoutes } from "./target.mjs";
import { contentLandmark, isDecorativeRecord } from "./settle.mjs";
const [mode = "tabs", roundsArg] = positionalArgs();
const rounds = Number(roundsArg ?? 4);
const list = await (await fetch(`http://127.0.0.1:${process.env.CDP_PORT ?? 9222}/json/list`)).json();
const page = findPage(list);
const hash = useHashRoutes(page);
const ws = new WebSocket(page.webSocketDebuggerUrl); let id = 1; const pend = new Map();
await new Promise((r) => (ws.onopen = r));
ws.onmessage = (e) => {
  const m = JSON.parse(String(e.data));
  if (m.method === "Page.screencastFrame") ws.send(JSON.stringify({ id: id++, method: "Page.screencastFrameAck", params: { sessionId: m.params.sessionId } }));
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result ?? {}); pend.delete(m.id); }
};
const send = (method, params = {}) => new Promise((r) => { const i = id++; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
// SCREENCAST=1: a window that is covered or minimized reports itself hidden and
// draws no frames, so every measurement would wait out its cap. A tiny CDP
// screencast keeps it drawing without raising it over the user's work.
if (process.env.SCREENCAST === "1") {
  await send("Page.enable");
  await send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await send("Page.startScreencast", { format: "jpeg", quality: 10, maxWidth: 200, maxHeight: 200, everyNthFrame: 1 });
}
const ev = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result?.value;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Runs `action` in the page and watches until the DOM has been quiet for
// `quietMs`. A frame counts once the rAF after a mutation batch has run and a
// task posted from it has started, which is when that frame's work is done. The
// watch ends the same way for every number (all DOM changes), so settledMs and
// contentSettledMs come from one run, and older runs stay comparable.
await ev(`(() => {
  const isDecorative = (${isDecorativeRecord.toString()});
  const landmarkOf = (${contentLandmark.toString()});
  window.__adeInteraction = (action, quietMs = 150, capMs = 6000) => new Promise((resolve) => {
    const scope = document.querySelector("main") ?? document.body;
    const landmarkText = () => (landmarkOf(${JSON.stringify(mode)}, document)?.textContent ?? "").trim();
    const busy = [];
    let po = null;
    try { po = new PerformanceObserver((l) => { for (const e of l.getEntries()) busy.push([e.startTime, e.duration]); }); po.observe({ type: "long-animation-frame" }); } catch {}
    let firstFrameAt = null, lastChangeAt = null, pendingFrame = false, mutations = 0;
    let contentPending = false, lastContentChangeAt = null, contentReadyAt = null, before = "";
    const mo = new MutationObserver((records) => {
      mutations += records.length;
      if (!contentPending && records.some((r) => !isDecorative(r, scope))) contentPending = true;
      if (pendingFrame) return;
      pendingFrame = true;
      requestAnimationFrame(() => {
        const ch = new MessageChannel();
        ch.port1.onmessage = () => {
          pendingFrame = false;
          const now = performance.now();
          if (firstFrameAt === null) firstFrameAt = now;
          lastChangeAt = now;
          if (!contentPending) return;
          contentPending = false;
          lastContentChangeAt = now;
          // Ready: the landmark has text that was not there when the click began.
          if (contentReadyAt === null) {
            const text = landmarkText();
            if (text !== "" && text !== before) contentReadyAt = now;
          }
        };
        ch.port2.postMessage(0);
      });
    });
    mo.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    const t0 = performance.now();
    before = landmarkText();
    const ok = action();
    const syncMs = performance.now() - t0;
    const poll = () => {
      const now = performance.now();
      const since = now - (lastChangeAt ?? t0);
      if ((lastChangeAt !== null && !pendingFrame && since >= quietMs) || now - t0 > capMs) {
        mo.disconnect();
        try { po?.disconnect(); } catch {}
        const end = lastChangeAt ?? now;
        const busyMs = busy.filter(([s]) => s >= t0 - 1 && s <= end).reduce((a, [, d]) => a + d, 0);
        resolve({
          ok: ok !== false, syncMs,
          firstFrameMs: firstFrameAt === null ? null : firstFrameAt - t0, settledMs: end - t0,
          contentSettledMs: lastContentChangeAt === null ? null : lastContentChangeAt - t0,
          contentReadyMs: contentReadyAt === null ? null : contentReadyAt - t0,
          longFrameMs: busyMs, mutations, nodes: document.querySelectorAll("*").length,
        });
        return;
      }
      setTimeout(poll, 25);
    };
    setTimeout(poll, 25);
  });
  return 1;
})()`);

const measure = (actionSource) => ev(`window.__adeInteraction(() => { ${actionSource} })`);
const navigate = (route) => navigateStatement(route, hash);

if (mode === "lanes") {
  await runLanesMode();
  ws.close();
  process.exit(0);
}

// lanes: what the Lanes list shows, and when, from the switch. Three cases:
//   work→lanes   from the Work page to Lanes, same project
//   project A→B→A  Lanes open in project A, switch to project B, then back to A
//                (needs two project tabs; skipped with one)
//   reload       Lanes open, then a renderer reload (the first paint after a launch)
// Each round reports, in ms from the switch (from navigation start for a reload):
//   firstRow       the first [data-testid=lane-sidebar-row] on screen
//   firstForeign   the first row of another machine (its key is machineId:laneId)
//   lastPrChip     the last change in the number of PR chips (when the chips settled)
//   groupChanges   rows that moved to another State group after they first showed
//   placeholder    whether "Loading lanes…" or an empty-list message showed at any frame
// The watch ends after 1.5 s with no change in any of these, or at CAP_MS (8 s).
async function runLanesMode() {
  const capMs = Number(process.env.CAP_MS ?? 8000);
  // Self-contained: sent into the page with Function#toString, and run there at
  // document start for the reload case.
  function lanesProbe(capMs, targetKey = null) {
    const t0 = performance.now();
    const rowSelector = '[data-testid="lane-sidebar-row"]';
    const PLACEHOLDER = /Loading lanes…|No lanes yet|No lanes match|Couldn't load lanes/;
    const result = { firstRowMs: null, firstForeignMs: null, lastPrChipMs: null, groupChanges: 0, placeholder: false, rows: 0, foreignRows: 0, prChips: 0 };
    const firstGroupByLane = new Map();
    const movedLanes = new Set();
    let lastChangeAt = t0;
    let prChips = -1;
    // Only what is on screen: a project parked behind the one in front keeps its
    // Lanes page (and its rows and chips) mounted, hidden.
    // With a target (A→B→A), only the target project's own page counts: at the
    // press, the project being left is still on screen with its own rows.
    const inTarget = (el) => {
      if (!targetKey) return true;
      const surface = el.closest("[data-project-binding-key]");
      return Boolean(surface) && (surface.getAttribute("data-project-binding-key") === targetKey || surface.getAttribute("data-project-root") === targetKey);
    };
    const onScreen = (el) => !el.closest("[data-ade-surface-hidden]") && el.getClientRects().length > 0 && inTarget(el);
    const sample = () => {
      const now = performance.now() - t0;
      const rows = [...document.querySelectorAll(rowSelector)].filter(onScreen);
      if (rows.length > 0 && result.firstRowMs === null) { result.firstRowMs = now; lastChangeAt = performance.now(); }
      const foreign = rows.filter((row) => (row.getAttribute("data-lane-id") ?? "").includes(":"));
      if (foreign.length > 0 && result.firstForeignMs === null) { result.firstForeignMs = now; lastChangeAt = performance.now(); }
      if (rows.length !== result.rows || foreign.length !== result.foreignRows) lastChangeAt = performance.now();
      result.rows = rows.length;
      result.foreignRows = foreign.length;
      const chips = [...document.querySelectorAll('[data-testid="lane-sidebar-pr-chip"]')].filter(onScreen).length;
      if (chips !== prChips) {
        if (prChips !== -1 || chips > 0) result.lastPrChipMs = now;
        prChips = chips;
        lastChangeAt = performance.now();
      }
      result.prChips = chips;
      for (const row of rows) {
        const laneId = row.getAttribute("data-lane-id");
        if (!laneId) continue;
        const group = row.closest('[data-testid="lane-sidebar-group"]')?.getAttribute("data-group-id") ?? "pinned-or-list";
        const first = firstGroupByLane.get(laneId);
        if (first === undefined) firstGroupByLane.set(laneId, group);
        else if (first !== group && !movedLanes.has(laneId)) {
          movedLanes.add(laneId);
          result.groupChanges = movedLanes.size;
          lastChangeAt = performance.now();
        }
      }
      const list = [...document.querySelectorAll('[data-testid="lane-sidebar-list"]')].find(onScreen) ?? null;
      if (list && PLACEHOLDER.test(list.textContent ?? "")) result.placeholder = true;
    };
    return new Promise((resolve) => {
      let pending = false;
      const mo = new MutationObserver(() => {
        if (pending) return;
        pending = true;
        requestAnimationFrame(() => { pending = false; sample(); });
      });
      // `document`, not `documentElement`: at document start (the reload case)
      // there is no root element yet.
      mo.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
      sample();
      const poll = () => {
        const now = performance.now();
        if ((result.firstRowMs !== null && now - lastChangeAt >= 1500) || now - t0 >= capMs) {
          mo.disconnect();
          sample();
          resolve(result);
          return;
        }
        setTimeout(poll, 50);
      };
      setTimeout(poll, 50);
    });
  }
  await ev(`(() => { window.__adeLanesProbe = (${lanesProbe.toString()}); return 1 })()`);
  const probeThen = (actionSource, targetKey = null) => ev(`(() => { const done = window.__adeLanesProbe(${capMs}, ${JSON.stringify(targetKey)}); ${actionSource}; return done; })()`);
  const results = [];
  const record = (name, round, r) => {
    results.push({ name, round, ...r });
    const f = (x) => (x == null ? "-" : Math.round(x));
    console.log(`${name.padEnd(14)} #${round} firstRow ${String(f(r.firstRowMs)).padStart(5)} firstForeign ${String(f(r.firstForeignMs)).padStart(5)} lastPrChip ${String(f(r.lastPrChipMs)).padStart(5)} groupChanges ${r.groupChanges} placeholder ${r.placeholder ? "yes" : "no"} | rows ${r.rows} foreign ${r.foreignRows} chips ${r.prChips}`);
  };

  // work→lanes
  for (let round = 0; round < rounds; round++) {
    await ev(`(() => { ${navigate("/work")} return 1 })()`);
    await sleep(1500);
    record("work→lanes", round, await probeThen(navigate("/lanes")));
  }

  // project A→B→A, with Lanes open in A
  const tabs = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll("[data-project-tab-key]")].filter((e) => e.offsetParent).map((e) => e.getAttribute("data-project-tab-key")))`));
  if (tabs.length >= 2) {
    const clickTab = (key) => `(() => { const t = [...document.querySelectorAll("[data-project-tab-key]")].find((e) => e.getAttribute("data-project-tab-key") === ${JSON.stringify(key)}); if (t) t.click(); return Boolean(t); })()`;
    const activeKey = JSON.parse(await ev(`JSON.stringify(document.querySelector("[data-project-tab-key][aria-current='true']")?.getAttribute("data-project-tab-key") ?? null)`));
    const a = activeKey ?? tabs[0];
    const b = tabs.find((key) => key !== a);
    for (let round = 0; round < rounds; round++) {
      await ev(clickTab(a));
      await sleep(1500);
      await ev(`(() => { ${navigate("/lanes")} return 1 })()`);
      await sleep(2500);
      await ev(clickTab(b));
      await sleep(2000);
      const keyA = JSON.stringify(a);
      record("project A→B→A", round, await probeThen(`const t = [...document.querySelectorAll("[data-project-tab-key]")].find((e) => e.getAttribute("data-project-tab-key") === ${keyA}); if (t) t.click()`, a));
    }
  } else {
    console.log("project A→B→A  skipped: needs two project tabs");
  }

  // reload, from Lanes: the probe runs from document start
  for (let round = 0; round < rounds; round++) {
    await ev(`(() => { ${navigate("/lanes")} return 1 })()`);
    await sleep(2000);
    await send("Page.enable");
    const { identifier } = await send("Page.addScriptToEvaluateOnNewDocument", {
      // The answer is kept as a plain value: a promise made at document start
      // did not come back through Runtime.evaluate.
      source: `window.__adeLanesReloadResult = null; try { (${lanesProbe.toString()})(${capMs}).then((r) => { window.__adeLanesReloadResult = r; }, (e) => { window.__adeLanesReloadResult = { error: String(e) }; }); } catch (e) { window.__adeLanesReloadResult = { error: String(e) }; }`,
    });
    await send("Page.reload", { ignoreCache: false });
    let result = null;
    const deadline = Date.now() + capMs + 30_000;
    while (!result && Date.now() < deadline) {
      await sleep(500);
      try {
        const r = await send("Runtime.evaluate", { expression: "window.__adeLanesReloadResult ?? null", returnByValue: true });
        result = r.result?.value ?? null;
      } catch {
        // The new page's context is not up yet.
      }
    }
    if (identifier) await send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
    if (!result) { console.log(`reload         #${round} no result within ${capMs + 30_000} ms`); continue; }
    // The probe's clock starts at document start; the times read from navigation start.
    record("reload", round, result);
    // The reload dropped the probe and the interaction helper this script installed.
    await ev(`(() => { window.__adeLanesProbe = (${lanesProbe.toString()}); return 1 })()`);
  }

  const med = (xs) => { const s = xs.filter((x) => x != null).sort((p, q) => p - q); return s.length ? s[Math.floor(s.length / 2)] : null; };
  const summary = {};
  for (const name of [...new Set(results.map((r) => r.name))]) {
    const mine = results.filter((r) => r.name === name);
    // Round 0 is the cold visit; the medians are of the warm rounds when there are any.
    const warm = mine.length > 1 ? mine.filter((r) => r.round > 0) : mine;
    summary[name] = {
      firstRowMs: med(warm.map((r) => r.firstRowMs)),
      firstForeignMs: med(warm.map((r) => r.firstForeignMs)),
      lastPrChipMs: med(warm.map((r) => r.lastPrChipMs)),
      groupChangesMax: Math.max(...warm.map((r) => r.groupChanges)),
      placeholderRounds: warm.filter((r) => r.placeholder).length,
      rounds: warm.length,
    };
  }
  console.log(JSON.stringify({ mode: "lanes", capMs, summary, rounds: results }));
}


let targets;
if (mode === "tabs") {
  targets = (process.env.ROUTES ?? "/work,/lanes,/files,/prs,/automations,/settings,/cto,/history").split(",").map((route) => ({ name: route, action: navigate(route) }));
} else if (mode === "chats") {
  await ev(`(() => { ${navigate("/work")} return 1 })()`);
  await sleep(1500);
  const ids = JSON.parse(await ev(`JSON.stringify([...new Set([...document.querySelectorAll("[data-session-id]")].filter((e) => e.offsetParent).map((e) => e.getAttribute("data-session-id")))].slice(0, ${Number(process.env.CHATS ?? 6)}))`));
  targets = ids.map((sid) => ({
    name: sid.slice(0, 8),
    action: `const el = [...document.querySelectorAll('[data-session-id="${sid}"]')].find((e) => e.offsetParent); const t = el && (el.querySelector('[aria-label][class*="cursor-pointer"]') || el.querySelector('[aria-label]') || el); if (!t) return false; t.click();`,
  }));
} else if (mode === "projects") {
  const keys = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll("[data-project-tab-key]")].filter((e) => e.offsetParent).map((e) => [e.getAttribute("data-project-tab-key"), e.innerText.trim()]))`));
  targets = keys.map(([key, name]) => ({
    name: name.slice(0, 13) || key.slice(-13),
    action: `const t = [...document.querySelectorAll("[data-project-tab-key]")].find((e) => e.getAttribute("data-project-tab-key") === ${JSON.stringify(key)}); if (!t) return false; t.click();`,
  }));
} else if (mode === "pickers") {
  // Escape closes every one of these popovers; the model picker is left open
  // only for the rail switch, which needs it.
  const close = `document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));`;
  const click = (selector) => `const t = document.querySelector(${JSON.stringify(selector)}); if (!t) return false; t.click();`;
  const openModel = click("[data-model-picker-trigger]");
  targets = [
    { name: "model open", action: openModel, reset: close },
    { name: "rail cursor", setup: openModel, action: click('[data-rail-selection="provider:cursor"]'), reset: close },
    { name: "rail anthrop", setup: openModel, action: click('[data-rail-selection="provider:anthropic"]'), reset: close },
    { name: "effort open", action: click("[data-reasoning-effort-picker-trigger]"), reset: close },
    { name: "perm open", action: click(".ade-chat-composer-permission-trigger"), reset: close },
  ];
} else {
  console.error("mode must be tabs, chats, projects, pickers or lanes");
  process.exit(2);
}
if (targets.length < 2) { console.error(`need two or more targets, found ${targets.length}`); process.exit(1); }

const rows = [];
for (let round = 0; round < rounds; round++) {
  for (const target of targets) {
    if (target.setup) { await ev(`(() => { ${target.setup} return 1 })()`); await sleep(600); }
    const r = await measure(target.action);
    rows.push({ round, name: target.name, ...r });
    if (target.reset) { await ev(`(() => { ${target.reset} return 1 })()`); }
    await sleep(500);
  }
}
const med = (xs) => { const s = xs.filter((x) => x != null).sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };
const fmt = (x) => (x == null ? "-" : x.toFixed(0));
const summary = [];
for (const target of targets) {
  const mine = rows.filter((r) => r.name === target.name);
  const cold = mine.find((r) => r.round === 0);
  const warm = mine.filter((r) => r.round > 0);
  const row = {
    name: target.name,
    coldFirstFrameMs: cold?.firstFrameMs ?? null, coldSettledMs: cold?.settledMs ?? null, coldLongFrameMs: cold?.longFrameMs ?? null,
    warmFirstFrameMs: med(warm.map((r) => r.firstFrameMs)), warmSettledMs: med(warm.map((r) => r.settledMs)),
    warmLongFrameMs: med(warm.map((r) => r.longFrameMs)), warmSyncMs: med(warm.map((r) => r.syncMs)),
    coldContentSettledMs: cold?.contentSettledMs ?? null, coldContentReadyMs: cold?.contentReadyMs ?? null,
    warmContentSettledMs: med(warm.map((r) => r.contentSettledMs)), warmContentReadyMs: med(warm.map((r) => r.contentReadyMs)),
    nodes: mine.at(-1)?.nodes ?? null,
  };
  summary.push(row);
  console.log(`${row.name.padEnd(13)} cold first ${fmt(row.coldFirstFrameMs).padStart(5)} settled ${fmt(row.coldSettledMs).padStart(5)} long ${fmt(row.coldLongFrameMs).padStart(5)} | warm first ${fmt(row.warmFirstFrameMs).padStart(4)} settled ${fmt(row.warmSettledMs).padStart(5)} long ${fmt(row.warmLongFrameMs).padStart(4)} sync ${fmt(row.warmSyncMs).padStart(3)} | content settled ${fmt(row.warmContentSettledMs).padStart(5)} ready ${fmt(row.warmContentReadyMs).padStart(5)} | nodes ${row.nodes}`);
}
const all = (k) => med(summary.map((r) => r[k]));
console.log(JSON.stringify({ mode, rounds, medianWarmFirstFrameMs: all("warmFirstFrameMs"), medianWarmSettledMs: all("warmSettledMs"), medianWarmContentSettledMs: all("warmContentSettledMs"), medianWarmContentReadyMs: all("warmContentReadyMs"), worstWarmSettledMs: Math.max(...summary.map((r) => r.warmSettledMs ?? 0)), worstWarmLongFrameMs: Math.max(...summary.map((r) => r.warmLongFrameMs ?? 0)), rows: summary }));
ws.close();
process.exit(0);

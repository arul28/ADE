import { beforeEach, describe, expect, it, vi } from "vitest";
import { expectNoJargon } from "../../test/jargonGuard";

// ---------------------------------------------------------------------------
// Mock window.localStorage and window.ade before importing the store
// ---------------------------------------------------------------------------
const mockStorage = new Map<string, string>();

const mockLocalStorage = {
  getItem: vi.fn((key: string) => mockStorage.get(key) ?? null),
  setItem: vi.fn((key: string, value: string) => { mockStorage.set(key, value); }),
  removeItem: vi.fn((key: string) => { mockStorage.delete(key); }),
  clear: vi.fn(() => { mockStorage.clear(); }),
  get length() { return mockStorage.size; },
  key: vi.fn(() => null),
};

// Must be set before the module is imported so readInitialTheme() works.
(globalThis as any).window = {
  localStorage: mockLocalStorage,
  setTimeout: globalThis.setTimeout,
  clearTimeout: globalThis.clearTimeout,
  ade: {
    app: { getProject: vi.fn(async () => null) },
    lanes: { list: vi.fn(async () => []), listSnapshots: vi.fn(async () => []) },
    projectConfig: { get: vi.fn(async () => ({ effective: {} })) },
    ai: { getStatus: vi.fn(async () => null) },
    keybindings: { get: vi.fn(async () => null) },
    project: {
      openRepo: vi.fn(async () => null),
      // openRepo picks a folder, then runs the worktree gate. inspectPath is
      // deliberately left unmocked here so the gate falls through (its catch)
      // to a normal open — the gate itself is covered in appStoreWorktreeGate.test.ts.
      chooseDirectory: vi.fn(async () => "/p/picked"),
      listRecent: vi.fn(async () => []),
      switchToPath: vi.fn(async () => null),
      closeCurrent: vi.fn(async () => {}),
    },
    remoteRuntime: {
      openProject: vi.fn(async () => ({
        kind: "remote",
        key: "remote:target-1:project-1",
        targetId: "target-1",
        runtimeName: "Remote",
        projectId: "project-1",
        rootPath: "/remote/one",
        displayName: "Remote One",
      })),
    },
  },
};

// Import after window is set up
import { createProjectAppStore, effectiveThemeId, flushWorkViewStatePersistForTests, registerProjectSurfaceStore, releaseProjectAppStore, reloadSavedUserPreferences, retainProjectAppStoreState, selectEffectiveThemeId, useAppStore, DEFAULT_TERMINAL_PREFERENCES, DEFAULT_CHAT_FONT_SIZE_PX } from "./appStore";
import { DEFAULT_APPLE_DEVICE_PREFERENCES } from "../../shared/appleDeviceSettings";
import { rememberProjectOriginSummaries, resetProjectOriginMemory } from "../components/lanes/laneMachines";
import { publishAccountStatus } from "../lib/account";
import { accountScope } from "./accountScopedStorage";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Binds the tab to its project's copy on this computer, as opening a project does. */
function bindTabCopy() {
  const rootPath = useAppStore.getState().project?.rootPath ?? "/repo";
  useAppStore.setState({ projectBinding: { kind: "local", key: `local:${rootPath}`, rootPath, displayName: "repo" } });
}

/** The tab's copy: the machine a lane refresh reads. */
function tabCopy() {
  return useAppStore.getState().projectBinding;
}

/** Reset store to initial state between tests */
function resetStore() {
  useAppStore.setState({
    project: null,
    projectBinding: null,
    projectHydrated: false,
    showWelcome: true,
    projectTransition: null,
    projectTransitionError: null,
    isNewTabOpen: false,
    standaloneSettingsOpen: false,
    personalChatsTabOpen: false,
    laneSnapshots: [],
    lanes: [],
    lanesLoading: false,
    laneDeleteProgressByLaneId: {},
    selectedLaneId: null,
    focusedSessionId: null,
    theme: "dark",
    terminalPreferences: { ...DEFAULT_TERMINAL_PREFERENCES },
    codeBlockCopyButtonPosition: "top" as const,
    agentTurnCompletionSound: "off" as const,
    chatFontSizePx: DEFAULT_CHAT_FONT_SIZE_PX,
    chatUserMinimapEnabled: true,
    chatTranscriptDensity: "comfortable",
    chatChromeTint: "colored",
    chatShellGeometry: "default",
    smartTooltipsEnabled: true,
    promptClipboardCopyEnabled: true,
    launchPromptClipboardNoticeEnabled: true,
    draftsButtonEnabled: true,
    appleDevice: { ...DEFAULT_APPLE_DEVICE_PREFERENCES },
    laneInspectorTabs: {},
    workViewByProject: {},
    laneWorkViewByScope: {},
    laneSelectionByProject: {},
    laneCacheByProject: {},
    sessionsCacheByProject: {},
    dismissedMissingAiBannerRoots: {},
    dismissedGithubBannerRoots: {},
    openRemoteProjectTabs: [],
    openProjectTabRoots: [],
    projectInfoByRoot: {},
  });
}

function makeLaneDeleteProgress(laneId: string) {
  return {
    laneId,
    steps: [],
    startedAt: "2026-05-14T00:00:00.000Z",
    overallStatus: "running",
    cancellable: false,
  } as any;
}

function laneCacheKey(projectRoot: string): string {
  return `ade.laneCache.v1:${encodeURIComponent(projectRoot)}`;
}

describe("appStore", () => {
  beforeEach(() => {
    // A test's debounced work-view write (a real 300 ms timer) must not land in
    // the next test: on a slow runner it fired mid-way through one and wrote
    // its stale project over that test's state.
    flushWorkViewStatePersistForTests();
    mockStorage.clear();
    vi.clearAllMocks();
    resetStore();
  });

  describe("personal Chats tab", () => {
    it("defaults closed, toggles through its session actions, and is not persisted", () => {
      expect(useAppStore.getState().personalChatsTabOpen).toBe(false);

      useAppStore.getState().setPersonalChatsTabOpen(true);
      expect(useAppStore.getState().personalChatsTabOpen).toBe(true);

      useAppStore.getState().closePersonalChatsTab();
      expect(useAppStore.getState().personalChatsTabOpen).toBe(false);
      expect(mockLocalStorage.setItem).not.toHaveBeenCalled();
    });

    it("starts closed in a project-scoped store even when the root machine tab is open", () => {
      useAppStore.getState().setPersonalChatsTabOpen(true);

      const projectStore = createProjectAppStore({
        rootPath: "/p/a",
        displayName: "A",
        baseRef: "main",
      } as any);

      expect(useAppStore.getState().personalChatsTabOpen).toBe(true);
      expect(projectStore.getState().personalChatsTabOpen).toBe(false);
      expect(projectStore.getState().isNewTabOpen).toBe(false);
    });

    it("survives opening, switching, and closing projects", async () => {
      useAppStore.getState().setPersonalChatsTabOpen(true);
      (window.ade.project.openRepo as any).mockResolvedValueOnce({
        rootPath: "/p/a",
        displayName: "A",
        baseRef: "main",
      });

      await useAppStore.getState().openRepo();
      expect(useAppStore.getState().personalChatsTabOpen).toBe(true);

      (window.ade.project.switchToPath as any).mockResolvedValueOnce({
        rootPath: "/p/b",
        displayName: "B",
        baseRef: "main",
      });
      await useAppStore.getState().switchProjectToPath("/p/b");
      expect(useAppStore.getState().personalChatsTabOpen).toBe(true);

      await useAppStore.getState().closeProject();
      expect(useAppStore.getState().personalChatsTabOpen).toBe(true);
    });
  });

  describe("project-scoped store retention", () => {
    it("retains the reconciled live selection instead of a stale selection map", () => {
      const binding = {
        kind: "remote" as const,
        key: "remote:target-1:project-1",
        targetId: "target-1",
        runtimeName: "Remote",
        projectId: "project-1",
        rootPath: "/remote/one",
        displayName: "Remote One",
      };
      const project = {
        rootPath: binding.rootPath,
        displayName: binding.displayName,
        baseRef: "main",
      };
      useAppStore.setState({
        laneSelectionByProject: {
          [binding.key]: {
            laneId: "removed-lane",
            sessionId: "removed-session",
          },
        },
      } as any);
      const projectStore = createProjectAppStore(project, binding);
      projectStore.setState({
        selectedLaneId: "remaining-lane",
        focusedSessionId: "remaining-session",
      });

      retainProjectAppStoreState(projectStore, binding);

      expect(
        useAppStore.getState().laneSelectionByProject[binding.key],
      ).toEqual({
        laneId: "remaining-lane",
        sessionId: "remaining-session",
      });
      const restoredStore = createProjectAppStore(project, binding);
      expect(restoredStore.getState().selectedLaneId).toBe("remaining-lane");
      expect(restoredStore.getState().focusedSessionId).toBe(
        "remaining-session",
      );
    });
  });

  describe("setTheme", () => {
    // A long-lived page (the quick prompt pop-up) re-reads what another window
    // saved; a later setter there must not put back its stale copy, and the
    // star pill, saved under its own key, counts on from the saved count.
    it("re-reads preferences and the star pill another window saved, so later writes keep them", () => {
      mockStorage.set("ade.userPreferences.v1", JSON.stringify({ theme: "light", voiceInputEnabled: false }));
      mockStorage.set("ade.starPill.v1", JSON.stringify({ messagesSent: 7 }));

      reloadSavedUserPreferences();
      useAppStore.getState().setVoiceInputEnabled(true);
      useAppStore.getState().updateStarPill((prev) => ({ ...prev, messagesSent: prev.messagesSent + 1 }));

      expect(JSON.parse(mockStorage.get("ade.userPreferences.v1")!)).toMatchObject({ theme: "light", voiceInputEnabled: true });
      expect(JSON.parse(mockStorage.get("ade.starPill.v1")!)).toMatchObject({ messagesSent: 8 });
    });

    it("updates the theme in state and persists to localStorage", () => {
      useAppStore.getState().setTheme("light");
      expect(useAppStore.getState().theme).toBe("light");
      const calls = mockLocalStorage.setItem.mock.calls.filter(
        ([key]) => key === "ade.userPreferences.v1",
      );
      const latest = calls[calls.length - 1];
      expect(latest).toBeTruthy();
      expect(JSON.parse(latest![1])).toMatchObject({ theme: "light" });
    });

    it("selects a shipped theme and resolves a retired id to its replacement", () => {
      useAppStore.getState().setTheme("parchment");
      // `parchment` is a retired shipped id, so it canonicalizes to the variant
      // that replaced it; a stored choice keeps its look instead of falling
      // back to ADE dark.
      expect(useAppStore.getState().themeId).toBe("dune-light");
      // Dune is a light family; `theme` stays the base mode every existing
      // surface reads.
      expect(useAppStore.getState().theme).toBe("light");
      const latestCalls = mockLocalStorage.setItem.mock.calls
        .filter(([key]) => key === "ade.userPreferences.v1");
      const latest = latestCalls[latestCalls.length - 1];
      expect(JSON.parse(latest[1])).toMatchObject({ themeId: "dune-light", theme: "light" });
      useAppStore.getState().setTheme("dark");
    });

    it("round-trips a custom theme and its selection through the preferences blob", () => {
      const custom = {
        formatVersion: 1 as const,
        id: "my-theme",
        name: "My Theme",
        baseMode: "light" as const,
        source: "custom" as const,
        palette: { bg: "#ffffff", fg: "#111111", surface: "#fafafa", card: "#ffffff", accent: "#be185d" },
      };
      useAppStore.getState().setCustomThemes([custom]);
      useAppStore.getState().setTheme("my-theme");

      expect(useAppStore.getState().themeId).toBe("my-theme");
      expect(useAppStore.getState().theme).toBe("light");
      expect(useAppStore.getState().customThemes).toHaveLength(1);

      const latestCalls = mockLocalStorage.setItem.mock.calls
        .filter(([key]) => key === "ade.userPreferences.v1");
      const latest = latestCalls[latestCalls.length - 1];
      const persisted = JSON.parse(latest[1]);
      expect(persisted).toMatchObject({ themeId: "my-theme", theme: "light" });
      expect(persisted.customThemes).toHaveLength(1);
      expect(persisted.customThemes[0]).toMatchObject({ id: "my-theme", name: "My Theme" });

      useAppStore.getState().setTheme("dark");
      useAppStore.getState().setCustomThemes([]);
    });
  });

  describe("follow-the-system colour scheme", () => {
    it("paints the chosen family's variant for the OS mode without rewriting the choice", () => {
      useAppStore.getState().setCustomThemes([]);
      useAppStore.getState().setThemeFollowsSystem(false);
      useAppStore.getState().setTheme("ocean-dark");

      useAppStore.getState().setThemeFollowsSystem(true);
      useAppStore.getState().setSystemColorScheme("light");
      // The stored choice keeps the family; only the painted id moves.
      expect(useAppStore.getState().themeId).toBe("ocean-dark");
      expect(selectEffectiveThemeId(useAppStore.getState())).toBe("ocean-light");

      // An OS flip repaints again, still without touching the choice.
      useAppStore.getState().setSystemColorScheme("dark");
      expect(useAppStore.getState().themeId).toBe("ocean-dark");
      expect(selectEffectiveThemeId(useAppStore.getState())).toBe("ocean-dark");

      useAppStore.getState().setThemeFollowsSystem(false);
      useAppStore.getState().setTheme("dark");
    });

    it("leaves a custom theme, which has one mode, unchanged when the system flips", () => {
      const custom = {
        formatVersion: 1 as const,
        id: "follow-system-custom",
        name: "Follow System Custom",
        baseMode: "dark" as const,
        source: "custom" as const,
        palette: { bg: "#111111", fg: "#eeeeee", surface: "#141414", card: "#161616", accent: "#60a5fa" },
      };
      useAppStore.getState().setCustomThemes([custom]);
      useAppStore.getState().setTheme("follow-system-custom");
      useAppStore.getState().setThemeFollowsSystem(true);

      expect(effectiveThemeId("follow-system-custom", true, "light")).toBe("follow-system-custom");
      expect(effectiveThemeId("follow-system-custom", true, "dark")).toBe("follow-system-custom");
      expect(selectEffectiveThemeId(useAppStore.getState())).toBe("follow-system-custom");

      useAppStore.getState().setThemeFollowsSystem(false);
      useAppStore.getState().setTheme("dark");
      useAppStore.getState().setCustomThemes([]);
    });
  });

  describe("setTerminalPreferences", () => {
    it("updates terminal preferences in state and persists them to localStorage", () => {
      useAppStore.getState().setTerminalPreferences({
        fontSize: 14,
        lineHeight: 1.3,
        scrollback: 20_000,
      });

      expect(useAppStore.getState().terminalPreferences).toEqual({
        fontFamily: DEFAULT_TERMINAL_PREFERENCES.fontFamily,
        fontSize: 14,
        lineHeight: 1.3,
        scrollback: 20_000,
      });
      const calls = mockLocalStorage.setItem.mock.calls.filter(
        ([key]) => key === "ade.userPreferences.v1",
      );
      const latest = calls[calls.length - 1];
      expect(latest).toBeTruthy();
      expect(JSON.parse(latest![1]).terminalPreferences).toEqual({
        fontFamily: DEFAULT_TERMINAL_PREFERENCES.fontFamily,
        fontSize: 14,
        lineHeight: 1.3,
        scrollback: 20_000,
      });
    });

    it("clamps invalid terminal preferences to safe bounds", () => {
      useAppStore.getState().setTerminalPreferences({
        fontSize: 99,
        lineHeight: 0.2,
        scrollback: 10,
      });

      expect(useAppStore.getState().terminalPreferences).toEqual({
        fontFamily: DEFAULT_TERMINAL_PREFERENCES.fontFamily,
        fontSize: 18,
        lineHeight: 1,
        scrollback: 2000,
      });
    });

    it("caps scrollback at the renderer safety limit", () => {
      useAppStore.getState().setTerminalPreferences({
        scrollback: 250_000,
      });

      expect(useAppStore.getState().terminalPreferences.scrollback).toBe(30_000);
    });
  });

  describe("chat and notification preferences", () => {
    it("persists code block copy position and agent completion sound", () => {
      useAppStore.getState().setCodeBlockCopyButtonPosition("bottom");
      useAppStore.getState().setAgentTurnCompletionSound("chime");
      expect(useAppStore.getState().codeBlockCopyButtonPosition).toBe("bottom");
      expect(useAppStore.getState().agentTurnCompletionSound).toBe("chime");
      const calls = mockLocalStorage.setItem.mock.calls.filter(
        ([key]) => key === "ade.userPreferences.v1",
      );
      const latest = calls[calls.length - 1];
      expect(latest).toBeTruthy();
      expect(JSON.parse(latest![1])).toMatchObject({
        codeBlockCopyButtonPosition: "bottom",
        agentTurnCompletionSound: "chime",
      });
    });

    it("persists chat font size and clamps to range", () => {
      useAppStore.getState().setChatFontSizePx(20);
      expect(useAppStore.getState().chatFontSizePx).toBe(20);
      useAppStore.getState().setChatFontSizePx(99);
      expect(useAppStore.getState().chatFontSizePx).toBe(24);
      useAppStore.getState().setChatFontSizePx(8);
      expect(useAppStore.getState().chatFontSizePx).toBe(12);
    });

    it("persists chat user minimap toggle", () => {
      useAppStore.getState().setChatUserMinimapEnabled(false);
      expect(useAppStore.getState().chatUserMinimapEnabled).toBe(false);
      const calls = mockLocalStorage.setItem.mock.calls.filter(
        ([key]) => key === "ade.userPreferences.v1",
      );
      const latest = calls[calls.length - 1];
      expect(latest).toBeTruthy();
      expect(JSON.parse(latest![1])).toMatchObject({ chatUserMinimapEnabled: false });
      useAppStore.getState().setChatUserMinimapEnabled(true);
      expect(useAppStore.getState().chatUserMinimapEnabled).toBe(true);
    });

    it("persists the launch prompt clipboard toggles", () => {
      expect(useAppStore.getState().promptClipboardCopyEnabled).toBe(true);
      expect(useAppStore.getState().launchPromptClipboardNoticeEnabled).toBe(true);
      useAppStore.getState().setPromptClipboardCopyEnabled(false);
      useAppStore.getState().setLaunchPromptClipboardNoticeEnabled(false);
      expect(useAppStore.getState().promptClipboardCopyEnabled).toBe(false);
      expect(useAppStore.getState().launchPromptClipboardNoticeEnabled).toBe(false);
      const calls = mockLocalStorage.setItem.mock.calls.filter(
        ([key]) => key === "ade.userPreferences.v1",
      );
      const latest = calls[calls.length - 1];
      expect(latest).toBeTruthy();
      expect(JSON.parse(latest![1])).toMatchObject({
        promptClipboardCopyEnabled: false,
        launchPromptClipboardNoticeEnabled: false,
      });
    });

    it("shows the prompt stash button by default and persists hiding it", () => {
      expect(useAppStore.getState().draftsButtonEnabled).toBe(true);
      useAppStore.getState().setDraftsButtonEnabled(false);
      expect(useAppStore.getState().draftsButtonEnabled).toBe(false);
      const calls = mockLocalStorage.setItem.mock.calls.filter(
        ([key]) => key === "ade.userPreferences.v1",
      );
      const latest = calls[calls.length - 1];
      expect(latest).toBeTruthy();
      expect(JSON.parse(latest![1])).toMatchObject({
        draftsButtonEnabled: false,
      });
    });

    it("persists transcript density and shell geometry prefs", () => {
      useAppStore.getState().setChatTranscriptDensity("compact");
      useAppStore.getState().setChatShellGeometry("sharp");
      expect(useAppStore.getState().chatTranscriptDensity).toBe("compact");
      expect(useAppStore.getState().chatShellGeometry).toBe("sharp");
    });

    it("resetThemeAndChatFontDefaults restores theme + font size only", () => {
      useAppStore.getState().setTheme("light");
      useAppStore.getState().setChatFontSizePx(20);
      useAppStore.getState().setChatTranscriptDensity("spacious");
      useAppStore.getState().resetThemeAndChatFontDefaults();
      expect(useAppStore.getState().theme).toBe("dark");
      expect(useAppStore.getState().chatFontSizePx).toBe(DEFAULT_CHAT_FONT_SIZE_PX);
      expect(useAppStore.getState().chatTranscriptDensity).toBe("spacious");
    });
  });

  // ─────────────────────────────────────────────────────────────
  // Simple setters
  // ─────────────────────────────────────────────────────────────

  describe("simple state setters", () => {
    it("setProject sets the project", () => {
      const project = { id: "p1", name: "Test", rootPath: "/tmp/test", gitRemoteUrl: null, gitDefaultBranch: "main", createdAt: "" } as any;
      useAppStore.getState().setProject(project);
      expect(useAppStore.getState().project).toBe(project);
      const binding = useAppStore.getState().projectBinding;

      // The host sends a fresh object on every switch. Equal fields keep the
      // stored project and binding, so nothing that reads them renders again.
      useAppStore.getState().setProject({ ...project });
      expect(useAppStore.getState().project).toBe(project);
      expect(useAppStore.getState().projectBinding).toBe(binding);

      const renamed = { ...project, displayName: "Renamed" };
      useAppStore.getState().setProject(renamed);
      expect(useAppStore.getState().project).toBe(renamed);
      expect(useAppStore.getState().projectBinding).not.toBe(binding);
    });

    it("replaces lane selection at binding change before project hydration, including A → B → A", () => {
      const a = { rootPath: "/repo/a", displayName: "A", baseRef: "main" } as any;
      const b = { rootPath: "/repo/b", displayName: "B", baseRef: "main" } as any;
      const laneA = { id: "lane-a", laneType: "primary" } as any;
      const laneB = { id: "lane-b", laneType: "primary" } as any;
      useAppStore.setState({
        laneCacheByProject: {
          [a.rootPath]: { lanes: [laneA], laneSnapshots: [], readFor: null },
          [b.rootPath]: { lanes: [laneB], laneSnapshots: [], readFor: null },
        },
        laneSelectionByProject: { [b.rootPath]: { laneId: laneA.id, sessionId: "stale" } },
      });
      useAppStore.getState().setProject(a);
      for (const [project, lane] of [[b, laneB], [a, laneA]]) {
        useAppStore.getState().setProjectBinding({
          kind: "local", key: `local:${project.rootPath}`, rootPath: project.rootPath, displayName: project.displayName,
        });
        expect(useAppStore.getState().lanes).toEqual([lane]);
        expect(useAppStore.getState().selectedLaneId).toBe(lane.id);
        expect(useAppStore.getState().focusedSessionId).toBeNull();
        useAppStore.getState().setProject(project);
        expect(useAppStore.getState().selectedLaneId).toBe(lane.id);
      }
    });

    it("setProject restores a persisted lane cache before the first refresh", () => {
      const project = { id: "p1", name: "Test", rootPath: "/tmp/test", gitRemoteUrl: null, gitDefaultBranch: "main", createdAt: "" } as any;
      const persistedLane = { id: "lane-cached", name: "Cached lane" } as any;
      mockStorage.set(laneCacheKey(project.rootPath), JSON.stringify({
        savedAt: Date.now(),
        lanes: [persistedLane],
      }));

      useAppStore.getState().setProject(project);

      expect(useAppStore.getState().lanes).toEqual([persistedLane]);
      expect(useAppStore.getState().laneSnapshots).toEqual([]);
      expect(useAppStore.getState().lanesLoading).toBe(false);
      expect(useAppStore.getState().laneCacheByProject[project.rootPath]?.lanes).toEqual([persistedLane]);
    });

    it("setProject restores a remote project's lane cache under its binding key once the account is known", () => {
      // The warm cache is written under the binding key
      // (`remote:<targetId>:<projectId>`), never the rootPath, and names the
      // account it was read for. At launch the tab can open before the account
      // status answers: the restore waits for it, then fills the store
      // (the account rules themselves: accountOwnedCaches.test.ts).
      const remoteBinding = {
        kind: "remote" as const,
        key: "remote:target-1:project-1",
        targetId: "target-1",
        runtimeName: "MacBook Pro (97)",
        projectId: "project-1",
        rootPath: "/remote/one",
        displayName: "Remote One",
      };
      const persistedLane = { id: "lane-remote-cached", name: "Remote cached lane" } as any;
      mockStorage.set(laneCacheKey(remoteBinding.key), JSON.stringify({
        savedAt: Date.now(),
        lanes: [persistedLane],
        owner: "user-a",
      }));

      useAppStore.getState().setProjectBinding(remoteBinding);
      useAppStore.getState().setProject({
        id: "p-remote",
        name: "Remote One",
        rootPath: remoteBinding.rootPath,
        gitRemoteUrl: null,
        gitDefaultBranch: "main",
        createdAt: "",
      } as any);
      expect(useAppStore.getState().lanes).toEqual([]);

      publishAccountStatus({ signedIn: true, userId: "user-a" } as any);

      expect(useAppStore.getState().lanes).toEqual([persistedLane]);
      expect(useAppStore.getState().lanesLoading).toBe(false);
      expect(useAppStore.getState().laneCacheByProject[remoteBinding.key]?.lanes).toEqual([persistedLane]);
      // The rootPath must never become a cache key for a remote project — that is
      // what let a local checkout and a remote checkout collide.
      expect(useAppStore.getState().laneCacheByProject[remoteBinding.rootPath]).toBeUndefined();
    });

    it("refreshLanes drops a remote lane read that lands after another account signed in", async () => {
      // Another machine's lane list is account data: a read asked for account A
      // that answers once B is signed in is neither shown nor saved for B, and
      // the lists A left in memory go too.
      const remoteBinding = {
        kind: "remote" as const,
        key: "remote:target-late:project-late",
        targetId: "target-late",
        runtimeName: "Studio",
        projectId: "project-late",
        rootPath: "/remote/late",
        displayName: "Late",
      };
      const otherRemoteKey = "remote:target-other:project-other";
      useAppStore.getState().setProjectBinding(remoteBinding);
      useAppStore.getState().setProject({
        id: "p-late",
        name: "Late",
        rootPath: remoteBinding.rootPath,
        gitRemoteUrl: null,
        gitDefaultBranch: "main",
        createdAt: "",
      } as any);
      // Opening the tab started following the account; A is signed in.
      publishAccountStatus({ signedIn: true, userId: "user-a" } as any);
      useAppStore.setState((prev) => ({
        laneCacheByProject: {
          ...prev.laneCacheByProject,
          [otherRemoteKey]: { lanes: [{ id: "lane-a-other", name: "A's other lane" }] as any[], laneSnapshots: [], readFor: null },
        },
      }));
      const read: { answer: ((rows: unknown[]) => void) | null } = { answer: null };
      (window.ade.lanes.listSnapshots as any).mockImplementationOnce(
        () => new Promise((resolve) => { read.answer = resolve; }),
      );
      const refresh = useAppStore.getState().refreshLanes();
      await vi.waitFor(() => expect(read.answer).not.toBeNull());

      publishAccountStatus({ signedIn: true, userId: "user-b" } as any);
      read.answer?.([{
        lane: { id: "lane-of-a", name: "A's lane" },
        runtime: { bucket: "idle", runningCount: 0, awaitingInputCount: 0, endedCount: 0, sessionCount: 0 },
        conflictStatus: null,
        stateSnapshot: null,
      }]);
      await refresh;

      expect(useAppStore.getState().lanes).toEqual([]);
      expect(mockStorage.has(laneCacheKey(remoteBinding.key))).toBe(false);
      expect(useAppStore.getState().laneCacheByProject[otherRemoteKey]).toBeUndefined();
    });

    it("an account change clears another machine's lane list on screen, and retaining its surface saves none of it", async () => {
      // Account A's remote tab shows A's lanes; B signs in; later the tab's
      // surface leaves the warm set. Nothing of A's may stay on screen or be
      // saved for B's next launch.
      const binding = {
        kind: "remote" as const,
        key: "remote:target-acct:project-acct",
        targetId: "target-acct",
        runtimeName: "Studio",
        projectId: "project-acct",
        rootPath: "/remote/acct",
        displayName: "Acct",
      };
      const project = { rootPath: binding.rootPath, displayName: binding.displayName, baseRef: "main" } as any;
      // The window follows the account status from load (in the app the store's import starts it).
      accountScope();
      publishAccountStatus({ signedIn: true, userId: "user-a" } as any);
      const projectStore = createProjectAppStore(project, binding);
      registerProjectSurfaceStore(binding.key, projectStore);
      const laneRow = (id: string) => ({
        lane: { id, name: id },
        runtime: { bucket: "idle", runningCount: 0, awaitingInputCount: 0, endedCount: 0, sessionCount: 0 },
        conflictStatus: null,
        stateSnapshot: null,
      });
      // This copy's reads, in order (other stores' reads answer nothing): A's
      // list, then a read of A's still on its way when B signs in, then B's.
      const readOfA: { answer: ((rows: unknown[]) => void) | null } = { answer: null };
      const answers: Array<() => Promise<unknown[]>> = [
        async () => [laneRow("lane-of-a")],
        () => new Promise((resolve) => { readOfA.answer = resolve; }),
        async () => [laneRow("lane-of-b")],
      ];
      (window.ade.lanes.listSnapshots as any).mockImplementation(async (_args: unknown, pin?: { key?: string }) =>
        pin?.key === binding.key ? (answers.shift() ?? (async () => []))() : []);
      await projectStore.getState().refreshLanes();
      expect(projectStore.getState().lanes.map((lane) => lane.id)).toEqual(["lane-of-a"]);
      // A's own saved copy goes with the account change (accountOwnedCaches.test.ts).
      mockStorage.delete(laneCacheKey(binding.key));
      // Work's rows of that copy, read under A, in the surface and the root store.
      const rowsOfA = { [binding.key]: [{ id: "session-of-a", laneId: "lane-of-a" }] as any[] };
      projectStore.setState({ sessionsCacheByProject: rowsOfA });
      useAppStore.setState((prev) => ({ sessionsCacheByProject: { ...prev.sessionsCacheByProject, ...rowsOfA } }));
      // Another read of A's lanes is on its way when B signs in.
      const readStillOut = projectStore.getState().refreshLanes();
      await vi.waitFor(() => expect(readOfA.answer).not.toBeNull());

      publishAccountStatus({ signedIn: true, userId: "user-b" } as any);
      expect(projectStore.getState().lanes).toEqual([]);
      expect(projectStore.getState().sessionsCacheByProject[binding.key]).toBeUndefined();
      expect(useAppStore.getState().sessionsCacheByProject[binding.key]).toBeUndefined();

      retainProjectAppStoreState(projectStore, binding);
      expect(mockStorage.get(laneCacheKey(binding.key)) ?? "").not.toContain("lane-of-a");
      expect(useAppStore.getState().laneCacheByProject[binding.key]?.lanes ?? []).toEqual([]);

      // A's read lands and is dropped; B's own read was made, and its lanes show.
      readOfA.answer?.([laneRow("lane-of-a")]);
      await readStillOut;
      await vi.waitFor(() => expect(projectStore.getState().lanes.map((lane) => lane.id)).toEqual(["lane-of-b"]));
      releaseProjectAppStore(projectStore, binding);
      (window.ade.lanes.listSnapshots as any).mockImplementation(async () => []);
    });

    it("setProjectHydrated tracks whether startup project hydration finished", () => {
      useAppStore.getState().setProjectHydrated(true);
      expect(useAppStore.getState().projectHydrated).toBe(true);
      useAppStore.getState().setProjectHydrated(false);
      expect(useAppStore.getState().projectHydrated).toBe(false);
    });

    it("setProjectBinding removes a stale matching tab root for remote projects", () => {
      const remoteBinding = {
        kind: "remote" as const,
        key: "remote:target-1:project-a",
        targetId: "target-1",
        runtimeName: "Mac Studio",
        projectId: "project-a",
        rootPath: "/Users/admin/Projects/perf pass",
        displayName: "perf pass",
      };

      useAppStore.setState({
        openProjectTabRoots: ["/Users/arul/ADE", remoteBinding.rootPath],
      } as any);

      useAppStore.getState().setProjectBinding(remoteBinding);

      expect(useAppStore.getState().projectBinding).toEqual(remoteBinding);
      expect(useAppStore.getState().openProjectTabRoots).toEqual([
        "/Users/arul/ADE",
      ]);
    });

    it("setProjectBinding preserves a known local tab with the same root as a remote project", () => {
      const remoteBinding = {
        kind: "remote" as const,
        key: "remote:target-1:project-a",
        targetId: "target-1",
        runtimeName: "Mac Studio",
        projectId: "project-a",
        rootPath: "/Users/arul/Projects/perf pass",
        displayName: "perf pass",
      };

      useAppStore.setState({
        projectInfoByRoot: {
          [remoteBinding.rootPath]: {
            rootPath: remoteBinding.rootPath,
            displayName: "Local perf pass",
            baseRef: "main",
          },
        },
        openProjectTabRoots: [remoteBinding.rootPath],
      } as any);

      useAppStore.getState().setProjectBinding(remoteBinding);

      expect(useAppStore.getState().projectBinding).toEqual(remoteBinding);
      expect(useAppStore.getState().openProjectTabRoots).toEqual([
        remoteBinding.rootPath,
      ]);
    });

    it("setProject does not create a local tab for an active remote binding", () => {
      const remoteBinding = {
        kind: "remote" as const,
        key: "remote:target-1:project-a",
        targetId: "target-1",
        runtimeName: "Mac Studio",
        projectId: "project-a",
        rootPath: "/Users/admin/Projects/perf pass",
        displayName: "perf pass",
      };

      useAppStore.getState().setProjectBinding(remoteBinding);
      useAppStore.getState().setProject({
        rootPath: remoteBinding.rootPath,
        displayName: remoteBinding.displayName,
        baseRef: "main",
      } as any);

      expect(useAppStore.getState().projectBinding).toEqual(remoteBinding);
      expect(useAppStore.getState().openProjectTabRoots).toEqual([]);
      expect(useAppStore.getState().projectInfoByRoot[remoteBinding.rootPath]).toBeUndefined();
    });

    it("refreshProviderMode auto-elevates when runtime provider signals exist", async () => {
      useAppStore.setState({
        project: { rootPath: "/tmp/provider-mode", displayName: "Provider mode", baseRef: "main" } as any,
        providerMode: "guest",
      });
      (window.ade.projectConfig.get as any).mockResolvedValueOnce({ effective: { providerMode: "guest" } });
      (window.ade.ai.getStatus as any).mockResolvedValueOnce({
        mode: "guest",
        availableProviders: {
          claude: {
            binary: { present: false, source: "missing", path: null },
            auth: { ready: false, mode: "none", detail: null },
          },
          codex: false,
          cursor: false,
          droid: false,
        },
        models: { claude: [], codex: [], cursor: [], droid: [] },
        features: [],
        runtimeConnections: {
          openrouter: {
            provider: "openrouter",
            label: "OpenRouter",
            kind: "openrouter",
            configured: true,
            authAvailable: true,
            runtimeDetected: true,
            runtimeAvailable: true,
            health: "ready",
            blocker: null,
            lastCheckedAt: "2026-05-28T00:00:00.000Z",
          },
        },
      });

      await useAppStore.getState().refreshProviderMode();

      expect(useAppStore.getState().providerMode).toBe("subscription");
    });

    it("a new tab ends Settings-without-a-project and shows the new-project screen", () => {
      useAppStore.getState().setStandaloneSettingsOpen(true);
      expect(useAppStore.getState().standaloneSettingsOpen).toBe(true);

      useAppStore.getState().openNewTab();

      const state = useAppStore.getState();
      expect(state.standaloneSettingsOpen).toBe(false);
      expect(state.isNewTabOpen).toBe(true);
      expect(state.showWelcome).toBe(true);
    });

    it("keeps lane delete progress in app state across local updates", () => {
      const progress = makeLaneDeleteProgress("lane-1");

      useAppStore.getState().setLaneDeleteProgressByLaneId({ [progress.laneId]: progress });
      useAppStore.getState().setLaneDeleteProgressByLaneId((prev) => ({
        ...prev,
        "lane-2": makeLaneDeleteProgress("lane-2"),
      }));

      expect(Object.keys(useAppStore.getState().laneDeleteProgressByLaneId).sort()).toEqual(["lane-1", "lane-2"]);
    });

    it("clears lane delete progress only when the project root changes", () => {
      const progress = makeLaneDeleteProgress("lane-1");
      const projectA = { rootPath: "/repo/a", displayName: "A", baseRef: "main" } as any;

      useAppStore.getState().setProject(projectA);
      useAppStore.getState().setLaneDeleteProgressByLaneId({ [progress.laneId]: progress });
      useAppStore.getState().setProject({ ...projectA, displayName: "A renamed" });
      expect(useAppStore.getState().laneDeleteProgressByLaneId).toEqual({ [progress.laneId]: progress });

      useAppStore.getState().setProject({ rootPath: "/repo/b", displayName: "B", baseRef: "main" } as any);
      expect(useAppStore.getState().laneDeleteProgressByLaneId).toEqual({});
    });

    it("refreshLanes hydrates lane snapshots and derives lanes", async () => {
      bindTabCopy();
      const snapshots = [
        {
          lane: { id: "lane-1", name: "Lane 1" },
          runtime: {
            bucket: "running",
            runningCount: 1,
            awaitingInputCount: 0,
            endedCount: 0,
            sessionCount: 1,
          },
          conflictStatus: null,
          stateSnapshot: null,
        },
      ] as any[];
      (window.ade.lanes.listSnapshots as any).mockResolvedValueOnce(snapshots);

      await useAppStore.getState().refreshLanes();

      expect(window.ade.lanes.listSnapshots).toHaveBeenCalledWith({
        includeArchived: false,
        includeStatus: true,
        includeConflictStatus: true,
      }, tabCopy());
      expect(useAppStore.getState().laneSnapshots).toEqual(snapshots);
      expect(useAppStore.getState().lanes).toEqual([snapshots[0].lane]);
    });

    it("refreshLanes keeps per-lane view state when the lane list comes back empty", async () => {
      // An empty first tick is normal right after a project switch or a remote
      // reconnect. Pruning against it deleted every per-lane view state for the
      // project and flushed the deletion to storage immediately, so the state
      // could not come back when the real lane list arrived.
      useAppStore.setState({ project: { rootPath: "/proj" } as any });
      bindTabCopy();
      useAppStore.getState().setLaneWorkViewState("/proj", "lane-1", { search: "keep-me" });
      (window.ade.lanes.listSnapshots as any).mockResolvedValueOnce([]);

      await useAppStore.getState().refreshLanes();

      expect(useAppStore.getState().getLaneWorkViewState("/proj", "lane-1").search).toBe("keep-me");
    });

    it("refreshLanes prunes per-lane view state only for lanes the list omits", async () => {
      useAppStore.setState({ project: { rootPath: "/proj" } as any });
      bindTabCopy();
      useAppStore.getState().setLaneWorkViewState("/proj", "lane-live", { search: "live" });
      useAppStore.getState().setLaneWorkViewState("/proj", "lane-gone", { search: "gone" });
      (window.ade.lanes.listSnapshots as any).mockResolvedValueOnce([
        {
          lane: { id: "lane-live", name: "Live" },
          runtime: {
            bucket: "running",
            runningCount: 1,
            awaitingInputCount: 0,
            endedCount: 0,
            sessionCount: 1,
          },
          conflictStatus: null,
          stateSnapshot: null,
        },
      ] as any[]);

      await useAppStore.getState().refreshLanes();

      expect(useAppStore.getState().getLaneWorkViewState("/proj", "lane-live").search).toBe("live");
      expect(useAppStore.getState().getLaneWorkViewState("/proj", "lane-gone").search).toBe("");
    });

    it("refreshLanes keeps the previous lanes visible when the runtime call fails", async () => {
      // Offline contract: when a machine drops, its lanes must stay on screen as
      // stale data rather than vanishing. Today that only holds because the await
      // happens before any set() — nothing asserts it, so a future `catch` that
      // sets `lanes: []` would silently make a dropped connection wipe the
      // sidebar. This pins the behaviour.
      const existingLane = { id: "lane-live", name: "Live lane" } as any;
      useAppStore.setState({
        project: { rootPath: "/p/offline", displayName: "Offline", baseRef: "main" } as any,
        lanes: [existingLane],
        laneSnapshots: [],
        selectedLaneId: existingLane.id,
      } as any);
      bindTabCopy();
      (window.ade.lanes.listSnapshots as any).mockRejectedValueOnce(
        new Error("Remote ADE service is not connected"),
      );

      await expect(useAppStore.getState().refreshLanes()).rejects.toThrow(/not connected/);

      expect(useAppStore.getState().lanes).toEqual([existingLane]);
      expect(useAppStore.getState().selectedLaneId).toBe(existingLane.id);
      expect(useAppStore.getState().lanesLoading).toBe(false);
    });

    it("a fresh lane read queued behind a failing status read still runs, and the status read's callers still see the failure", async () => {
      // A lane lifecycle event (a lane the CTO just made) queues a fresh read
      // while a status read is out. That read failing must not drop the fresh
      // one, and must not turn into a success for the callers that asked for
      // status the fresh read never measured.
      useAppStore.setState({ project: { rootPath: "/p/queued", displayName: "Queued", baseRef: "main" } as any, lanes: [] } as any);
      bindTabCopy();
      let failStatusRead!: (error: Error) => void;
      (window.ade.lanes.list as any)
        .mockImplementationOnce(() => new Promise((_resolve, reject) => { failStatusRead = reject; }))
        .mockResolvedValueOnce([{ id: "lane-new", name: "Made by the CTO", status: { ahead: 0, behind: 0 } }]);

      const statusRead = useAppStore.getState().refreshLanes({ includeStatus: true, includeSnapshots: false });
      const freshRead = useAppStore.getState().refreshLanes({ includeStatus: false, includeSnapshots: false, fresh: true });
      failStatusRead(new Error("brain unreachable"));

      await expect(statusRead).rejects.toThrow(/brain unreachable/);
      await expect(freshRead).rejects.toThrow(/brain unreachable/);
      expect(window.ade.lanes.list).toHaveBeenCalledTimes(2);
      expect(useAppStore.getState().lanes.map((lane) => lane.id)).toEqual(["lane-new"]);
    });

    it("refreshLanes keeps what a status read measured through a read without status, and takes what that read changed", async () => {
      useAppStore.setState({ project: { rootPath: "/p/measured", displayName: "Measured", baseRef: "main" } as any });
      bindTabCopy();
      const measured = { dirty: false, ahead: 2, behind: 0, remoteBehind: 0, rebaseInProgress: false, headBranchRef: "feature/x" };
      const placeholder = { dirty: false, ahead: 0, behind: 0, remoteBehind: 0, rebaseInProgress: false };
      // The brain's two shapes: a status read measures, a read without status
      // carries placeholders and no worktree check (`toLaneSummary`).
      const withStatus = (name: string) => ({
        id: "lane-m", name, worktreePath: "/w/m", worktreeAvailable: true, status: measured,
        branchDrift: null, lastCommitAt: "2026-11-01T10:00:00.000Z", trackedFileCount: 12,
      });
      const withoutStatus = (name: string) => ({
        id: "lane-m", name, worktreePath: "/w/m", status: placeholder,
        branchDrift: null, lastCommitAt: null, trackedFileCount: null,
      });
      (window.ade.lanes.list as any).mockResolvedValueOnce([withStatus("Lane m")]);
      await useAppStore.getState().refreshLanes({ includeStatus: true, includeSnapshots: false });
      const afterStatusRead = useAppStore.getState().lanes;

      // Nothing changed: the same list and row objects, and no store write at all.
      const writes = vi.fn();
      const unsubscribe = useAppStore.subscribe(writes);
      (window.ade.lanes.list as any).mockResolvedValueOnce([withoutStatus("Lane m")]);
      await useAppStore.getState().refreshLanes({ includeStatus: false });
      unsubscribe();
      expect(useAppStore.getState().lanes).toBe(afterStatusRead);
      expect(writes).not.toHaveBeenCalled();

      // What the lighter read does carry still lands; what it does not measure stays.
      (window.ade.lanes.list as any).mockResolvedValueOnce([withoutStatus("Lane m renamed")]);
      await useAppStore.getState().refreshLanes({ includeStatus: false });
      expect(useAppStore.getState().lanes[0]).toEqual(expect.objectContaining({
        name: "Lane m renamed",
        status: measured,
        worktreeAvailable: true,
        lastCommitAt: "2026-11-01T10:00:00.000Z",
        trackedFileCount: 12,
      }));
    });

    it("refreshLanes can request the cheaper lane-list path while preserving prior git status", async () => {
      useAppStore.setState({
        project: { rootPath: "/p/lite", displayName: "Lite", baseRef: "main" } as any,
        lanes: [{ id: "lane-lite", name: "Lane lite", status: { dirty: true } }] as any[],
      });
      bindTabCopy();
      (window.ade.lanes.list as any).mockResolvedValueOnce([{ id: "lane-lite", name: "Lane lite", color: "#7dd3fc" }] as any[]);

      await useAppStore.getState().refreshLanes({ includeStatus: false });

      expect(window.ade.lanes.list).toHaveBeenCalledWith({
        includeArchived: false,
        includeStatus: false,
      }, tabCopy());
      expect(window.ade.lanes.listSnapshots).not.toHaveBeenCalled();
      expect(useAppStore.getState().lanes[0]).toEqual(
        expect.objectContaining({
          id: "lane-lite",
          color: "#7dd3fc",
          status: { dirty: true },
        }),
      );
      expect(JSON.parse(mockStorage.get(laneCacheKey("/p/lite")) ?? "{}").lanes[0]).toEqual(
        expect.objectContaining({ id: "lane-lite", color: "#7dd3fc" }),
      );
    });

    const activateSurface = (store: ReturnType<typeof createProjectAppStore>) => {
      store.getState().requestLaneStatusRead();
    };
    const identityRefresh = (store: ReturnType<typeof createProjectAppStore>) => {
      void store.getState().refreshLanes({ includeStatus: false });
    };
    it.each([
      ["the surface becomes active", activateSurface, false],
      ["an identity-only refresh runs", identityRefresh, false],
      ["the surface becomes active and the status read fails", activateSurface, true],
    ])("a project surface seeded with a cached lane status measures it when %s", async (_trigger, trigger, readFails) => {
      // The History drift pill showed ↑4 ↓17 for a lane git had at 6/34: the
      // surface was seeded from the lane cache and only ever refreshed without
      // status, so the cached number was carried forward and re-persisted.
      vi.useFakeTimers();
      // The window stub captured the real timers at load; hand it the fake ones.
      const realTimers = { setTimeout: window.setTimeout, clearTimeout: window.clearTimeout };
      window.setTimeout = globalThis.setTimeout as typeof window.setTimeout;
      window.clearTimeout = globalThis.clearTimeout as typeof window.clearTimeout;
      try {
        const project = { rootPath: "/p/stale", displayName: "Stale", baseRef: "main" } as any;
        mockStorage.set(laneCacheKey("/p/stale"), JSON.stringify({
          savedAt: Date.now(),
          lanes: [{ id: "lane-w", name: "windows-desktop", status: { ahead: 4, behind: 17 } }],
        }));
        // The brain: a status-less read returns its 0/0 placeholder, a status
        // read returns what git measures now (or fails, for that row).
        let measured = { ahead: 6, behind: 34 };
        (window.ade.lanes.list as any).mockImplementation(async (args: { includeStatus?: boolean }) => {
          if (args.includeStatus && readFails) throw new Error("brain unreachable");
          return [{ id: "lane-w", name: "windows-desktop", status: args.includeStatus ? measured : { ahead: 0, behind: 0 } }];
        });
        const store = createProjectAppStore(project);
        const shown = () => ({ status: store.getState().lanes[0].status, stale: store.getState().laneStatusStale });
        // A cached number of unknown age is never current.
        expect(shown()).toEqual({ status: { ahead: 4, behind: 17 }, stale: true });

        trigger(store);
        await vi.advanceTimersByTimeAsync(5_000);
        if (readFails) {
          // The last numbers stay, still marked not fresh; never the 0/0 placeholder.
          expect(shown()).toEqual({ status: { ahead: 4, behind: 17 }, stale: true });
          return;
        }
        expect(shown()).toEqual({ status: { ahead: 6, behind: 34 }, stale: false });

        // Measured a moment ago: identity reads keep it, fresh, without re-paying git.
        measured = { ahead: 7, behind: 34 };
        await store.getState().refreshLanes({ includeStatus: false });
        await vi.advanceTimersByTimeAsync(5_000);
        expect(shown()).toEqual({ status: { ahead: 6, behind: 34 }, stale: false });

        // Once that ages out, the next identity read marks it not current while
        // the read is out, then the measured numbers replace it in place.
        await vi.advanceTimersByTimeAsync(30_000);
        await store.getState().refreshLanes({ includeStatus: false });
        expect(shown()).toEqual({ status: { ahead: 6, behind: 34 }, stale: true });
        await vi.advanceTimersByTimeAsync(5_000);
        expect(shown()).toEqual({ status: { ahead: 7, behind: 34 }, stale: false });
      } finally {
        window.setTimeout = realTimers.setTimeout;
        window.clearTimeout = realTimers.clearTimeout;
        vi.useRealTimers();
      }
    });

    it("collapses a burst of lane-status requests into one measured read", async () => {
      vi.useFakeTimers();
      const realTimers = { setTimeout: window.setTimeout, clearTimeout: window.clearTimeout };
      window.setTimeout = globalThis.setTimeout as typeof window.setTimeout;
      window.clearTimeout = globalThis.clearTimeout as typeof window.clearTimeout;
      try {
        const project = { rootPath: "/p/burst", displayName: "Burst", baseRef: "main" } as any;
        (window.ade.lanes.list as any).mockImplementation(async (args: { includeStatus?: boolean }) => [
          { id: "lane-b", name: "B", status: args.includeStatus ? { ahead: 1, behind: 0 } : { ahead: 0, behind: 0 } },
        ]);
        const store = createProjectAppStore(project);
        // Several surfaces ask at once (tab activation, History open, a reload).
        store.getState().requestLaneStatusRead();
        store.getState().requestLaneStatusRead();
        store.getState().requestLaneStatusRead();
        void store.getState().refreshLanes({ includeStatus: false });
        await vi.advanceTimersByTimeAsync(5_000);

        const measured = (window.ade.lanes.list as any).mock.calls
          .filter(([args]: [{ includeStatus?: boolean }]) => args?.includeStatus === true);
        expect(measured).toHaveLength(1);
        expect(store.getState().laneStatusStale).toBe(false);
      } finally {
        window.setTimeout = realTimers.setTimeout;
        window.clearTimeout = realTimers.clearTimeout;
        vi.useRealTimers();
      }
    });

    it("does not drop a forced status read behind a pending looser timer", async () => {
      vi.useFakeTimers();
      const realTimers = { setTimeout: window.setTimeout, clearTimeout: window.clearTimeout };
      window.setTimeout = globalThis.setTimeout as typeof window.setTimeout;
      window.clearTimeout = globalThis.clearTimeout as typeof window.clearTimeout;
      try {
        const project = { rootPath: "/p/forced", displayName: "Forced", baseRef: "main" } as any;
        (window.ade.lanes.list as any).mockImplementation(async (args: { includeStatus?: boolean }) => [
          { id: "lane-f", name: "F", status: args.includeStatus ? { ahead: 5, behind: 0 } : { ahead: 0, behind: 0 } },
        ]);
        const measured = () => (window.ade.lanes.list as any).mock.calls
          .filter(([args]: [{ includeStatus?: boolean }]) => args?.includeStatus === true).length;
        const store = createProjectAppStore(project);

        await store.getState().refreshLanes({ includeStatus: true, includeSnapshots: false });
        // Age the status out, then arm the default (30 s) timer.
        await vi.advanceTimersByTimeAsync(31_000);
        store.getState().requestLaneStatusRead();

        // Another surface's full read lands before that timer fires and makes
        // the status fresh again — but it predates the branch move.
        await store.getState().refreshLanes({ includeStatus: true, includeSnapshots: false });
        const before = measured();

        // History's commit-list reload asks for an immediate read.
        store.getState().requestLaneStatusRead({ maxAgeMs: 0 });
        await vi.advanceTimersByTimeAsync(5_000);

        expect(measured()).toBeGreaterThan(before);
      } finally {
        window.setTimeout = realTimers.setTimeout;
        window.clearTimeout = realTimers.clearTimeout;
        vi.useRealTimers();
      }
    });

    it("measures a lane this store has never seen instead of trusting the brain's 0/0", async () => {
      vi.useFakeTimers();
      const realTimers = { setTimeout: window.setTimeout, clearTimeout: window.clearTimeout };
      window.setTimeout = globalThis.setTimeout as typeof window.setTimeout;
      window.clearTimeout = globalThis.clearTimeout as typeof window.clearTimeout;
      try {
        const project = { rootPath: "/p/unknown", displayName: "Unknown", baseRef: "main" } as any;
        // `lane-a` is measured first; `lane-b` first appears in a status-less
        // read and carries only the brain's 0/0 placeholder.
        let includeB = false;
        (window.ade.lanes.list as any).mockImplementation(async (args: { includeStatus?: boolean }) => [
          { id: "lane-a", name: "A", status: args.includeStatus ? { ahead: 3, behind: 9 } : { ahead: 0, behind: 0 } },
          ...(includeB ? [{ id: "lane-b", name: "B", status: args.includeStatus ? { ahead: 2, behind: 4 } : { ahead: 0, behind: 0 } }] : []),
        ]);
        const store = createProjectAppStore(project);

        // Measure the store, so the freshness window is not what forces the read.
        await store.getState().refreshLanes({ includeStatus: true, includeSnapshots: false });
        expect(store.getState().laneStatusStale).toBe(false);

        // A status-less read now returns the measured lane plus a brand-new one.
        includeB = true;
        await store.getState().refreshLanes({ includeStatus: false });
        expect(store.getState().laneStatusStale).toBe(true);

        await vi.advanceTimersByTimeAsync(5_000);
        expect(store.getState().lanes.find((lane) => lane.id === "lane-b")?.status).toEqual({ ahead: 2, behind: 4 });
        expect(store.getState().laneStatusStale).toBe(false);
      } finally {
        window.setTimeout = realTimers.setTimeout;
        window.clearTimeout = realTimers.clearTimeout;
        vi.useRealTimers();
      }
    });

    it("refreshLanes can update lane git status without snapshot decorations", async () => {
      bindTabCopy();
      const lanes = [{ id: "lane-status", name: "Lane status", status: { dirty: true } }] as any[];
      (window.ade.lanes.list as any).mockResolvedValueOnce(lanes);

      await useAppStore.getState().refreshLanes({ includeStatus: true, includeSnapshots: false });

      expect(window.ade.lanes.list).toHaveBeenCalledWith({
        includeArchived: false,
        includeStatus: true,
      }, tabCopy());
      expect(window.ade.lanes.listSnapshots).not.toHaveBeenCalled();
      expect(useAppStore.getState().lanes).toEqual(lanes);
    });

    it("refreshLanes tracks loading while lane state is pending", async () => {
      bindTabCopy();
      const lanes = [{ id: "lane-loading", name: "Lane loading" }] as any[];
      let resolveLanes: (value: any[]) => void = () => {};
      const pendingLanes = new Promise<any[]>((resolve) => {
        resolveLanes = resolve;
      });
      (window.ade.lanes.list as any).mockReturnValueOnce(pendingLanes);

      const refresh = useAppStore.getState().refreshLanes({ includeStatus: false });

      expect(useAppStore.getState().lanesLoading).toBe(true);

      resolveLanes(lanes);
      await refresh;

      expect(useAppStore.getState().lanes).toEqual(lanes);
      expect(useAppStore.getState().lanesLoading).toBe(false);
    });

    it("refreshLanes can update runtime snapshots without recomputing lane git status", async () => {
      bindTabCopy();
      useAppStore.setState({
        lanes: [{ id: "lane-1", name: "Lane 1", status: { dirty: true } }] as any[],
      });
      const snapshots = [
        {
          lane: { id: "lane-1", name: "Lane 1", status: { dirty: false } },
          runtime: {
            bucket: "running",
            runningCount: 1,
            awaitingInputCount: 0,
            endedCount: 0,
            sessionCount: 1,
          },
          conflictStatus: null,
          stateSnapshot: null,
        },
      ] as any[];
      (window.ade.lanes.listSnapshots as any).mockResolvedValueOnce(snapshots);

      await useAppStore.getState().refreshLanes({
        includeStatus: false,
        includeSnapshots: true,
        includeConflictStatus: false,
      });

      expect(window.ade.lanes.listSnapshots).toHaveBeenCalledWith({
        includeArchived: false,
        includeStatus: false,
        includeConflictStatus: false,
      }, tabCopy());
      expect(useAppStore.getState().laneSnapshots[0].runtime.bucket).toBe("running");
      expect(useAppStore.getState().lanes[0].status).toEqual({ dirty: true });
      expect(useAppStore.getState().laneSnapshots[0].lane).toBe(useAppStore.getState().lanes[0]);
    });

    it("refreshLanes can skip conflict status for cheaper warmup snapshots", async () => {
      bindTabCopy();
      (window.ade.lanes.listSnapshots as any).mockResolvedValueOnce([]);

      await useAppStore.getState().refreshLanes({ includeStatus: true, includeConflictStatus: false });

      expect(window.ade.lanes.listSnapshots).toHaveBeenCalledWith({
        includeArchived: false,
        includeStatus: true,
        includeConflictStatus: false,
      }, tabCopy());
    });

    it("refreshLanes syncs retained snapshots to statusless lane metadata during lightweight refresh", async () => {
      bindTabCopy();
      useAppStore.setState({
        laneSnapshots: [
          {
            lane: {
              id: "lane-1",
              name: "Lane 1",
              color: "#0f172a",
              status: { dirty: true },
            },
            runtime: {
              bucket: "running",
              runningCount: 1,
              awaitingInputCount: 0,
              endedCount: 0,
              sessionCount: 1,
            },
            conflictStatus: null,
            stateSnapshot: null,
          },
          {
            lane: { id: "lane-2", name: "Lane 2" },
            runtime: {
              bucket: "none",
              runningCount: 0,
              awaitingInputCount: 0,
              endedCount: 0,
              sessionCount: 0,
            },
            conflictStatus: null,
            stateSnapshot: null,
          },
        ] as any[],
      });
      (window.ade.lanes.list as any).mockResolvedValueOnce([
        { id: "lane-1", name: "Lane 1", color: "#7dd3fc" },
      ] as any[]);

      await useAppStore.getState().refreshLanes({ includeStatus: false });

      expect(window.ade.lanes.listSnapshots).not.toHaveBeenCalled();
      expect(useAppStore.getState().laneSnapshots).toEqual([
        expect.objectContaining({
          lane: expect.objectContaining({
            id: "lane-1",
            color: "#7dd3fc",
            status: { dirty: true },
          }),
          runtime: expect.objectContaining({ bucket: "running" }),
        }),
      ]);
    });

    it("selectLane records the choice in laneSelectionByProject when a project is active", () => {
      useAppStore.setState({ project: { rootPath: "/p/a" } as any });
      useAppStore.getState().selectLane("lane-42");
      expect(useAppStore.getState().laneSelectionByProject["/p/a"]).toEqual({
        laneId: "lane-42",
        sessionId: null,
      });
    });

    it("selectLane does not write laneSelectionByProject when there is no project", () => {
      useAppStore.getState().selectLane("lane-42");
      expect(useAppStore.getState().laneSelectionByProject).toEqual({});
    });

    it("focusSession records the choice in laneSelectionByProject without clobbering laneId", () => {
      useAppStore.setState({ project: { rootPath: "/p/a" } as any });
      useAppStore.getState().selectLane("lane-7");
      useAppStore.getState().focusSession("session-abc");
      expect(useAppStore.getState().laneSelectionByProject["/p/a"]).toEqual({
        laneId: "lane-7",
        sessionId: "session-abc",
      });
    });

    const otherRecovery = { message: "Out of space", code: "disk_full", rootPath: "/repo/b" };
    it.each([
      { name: "nothing on screen", existing: null, shown: { code: "project_data_missing", rootPath: "/repo/a" } },
      {
        name: "a plain error with no recovery code",
        existing: { message: "Switching took longer than 30 seconds" },
        shown: { code: "project_data_missing", rootPath: "/repo/a" },
      },
      { name: "another recovery screen", existing: otherRecovery, shown: otherRecovery },
    ])("reportProjectDataProblem over $name", ({ existing, shown }) => {
      useAppStore.setState({ projectTransitionError: existing });
      useAppStore.getState().reportProjectDataProblem("/repo/a", "missing");
      expect(useAppStore.getState().projectTransitionError).toMatchObject(shown);
    });

    it("clearProjectTransitionError clears project action errors", () => {
      useAppStore.setState({ projectTransitionError: { message: "Switch failed" } });
      useAppStore.getState().clearProjectTransitionError();
      expect(useAppStore.getState().projectTransitionError).toBeNull();
    });
  });

  // ─────────────────────────────────────────────────────────────
  // Work view state (project-level)
  // ─────────────────────────────────────────────────────────────

  describe("getWorkViewState / setWorkViewState", () => {
    it("returns default state when no project root is set", () => {
      const state = useAppStore.getState().getWorkViewState(null);
      expect(state.draftKind).toBe("chat");
      expect(state.openItemIds).toEqual([]);
    });

    it("stores and retrieves work view state by project root", () => {
      useAppStore.getState().setWorkViewState("/project/a", { search: "running" });
      const state = useAppStore.getState().getWorkViewState("/project/a");
      expect(state.search).toBe("running");
      expect(state.draftKind).toBe("chat"); // default preserved
    });

    it("ignores setWorkViewState for null project root", () => {
      useAppStore.getState().setWorkViewState(null, { search: "ignored" });
      expect(useAppStore.getState().workViewByProject).toEqual({});
    });

    it("supports function updater for setWorkViewState", () => {
      useAppStore.getState().setWorkViewState("/project/b", { search: "seed" });
      useAppStore.getState().setWorkViewState("/project/b", (prev) => ({
        ...prev,
        search: `${prev.search} hello`,
      }));
      const state = useAppStore.getState().getWorkViewState("/project/b");
      expect(state.search).toBe("seed hello");
    });

    it("trims project root keys for normalization", () => {
      useAppStore.getState().setWorkViewState("  /project/c  ", { laneFilter: "my-lane" });
      const state = useAppStore.getState().getWorkViewState("/project/c");
      expect(state.laneFilter).toBe("my-lane");
    });

    it("defaults work sidebar state to closed/picker/36% and persists overrides", () => {
      const fresh = useAppStore.getState().getWorkViewState("/project/sidebar");
      expect(fresh.workSidebarOpen).toBe(false);
      expect(fresh.workSidebarTool).toBe(null);
      expect(fresh.workSidebarWidthPct).toBe(36);

      useAppStore.getState().setWorkViewState("/project/sidebar", {
        workSidebarOpen: true,
        workSidebarTool: "browser",
        workSidebarWidthPct: 48,
      });
      const updated = useAppStore.getState().getWorkViewState("/project/sidebar");
      expect(updated.workSidebarOpen).toBe(true);
      expect(updated.workSidebarTool).toBe("browser");
      expect(updated.workSidebarWidthPct).toBe(48);
      expect(updated.draftKind).toBe("chat");
    });

    it("migrates settled collapse and Focus once, and keeps a later change across reload", async () => {
      vi.useFakeTimers();
      try {
        mockStorage.set("ade.workViewState.v1", JSON.stringify({
          workViewByProject: {
            "/project/legacy": {
              statusFilter: "running",
              showSettled: false,
              workCollapsedSectionIds: [],
              workFoldBusyLanes: false,
            },
          },
          laneWorkViewByScope: {},
        }));

        vi.resetModules();
        const firstLoad = await import("./appStore");
        const migrated = firstLoad.useAppStore.getState().getWorkViewState("/project/legacy");
        expect(migrated.workCollapsedSectionIds).toEqual(["status:settled"]);
        // Every blob before v7 stored Focus off; the upgrade turns it on once.
        expect(migrated.workFoldBusyLanes).toBe(true);
        expect("statusFilter" in migrated).toBe(false);
        expect("showSettled" in migrated).toBe(false);

        firstLoad.useAppStore.getState().setWorkViewState("/project/legacy", {
          workCollapsedSectionIds: [],
          workFoldBusyLanes: false,
        });
        await vi.advanceTimersByTimeAsync(300);

        const persisted = JSON.parse(mockStorage.get("ade.workViewState.v1") ?? "{}") as {
          version?: number;
          workViewByProject?: Record<string, Record<string, unknown>>;
        };
        expect(persisted.version).toBe(7);
        expect(persisted.workViewByProject?.["/project/legacy"]?.workCollapsedSectionIds).toEqual([]);
        expect(persisted.workViewByProject?.["/project/legacy"]?.workFoldBusyLanes).toBe(false);
        expect(persisted.workViewByProject?.["/project/legacy"]).not.toHaveProperty("statusFilter");
        expect(persisted.workViewByProject?.["/project/legacy"]).not.toHaveProperty("showSettled");

        vi.resetModules();
        const secondLoad = await import("./appStore");
        const reloaded = secondLoad.useAppStore.getState().getWorkViewState("/project/legacy");
        expect(reloaded.workCollapsedSectionIds).toEqual([]);
        // Turned off after the upgrade, it stays off.
        expect(reloaded.workFoldBusyLanes).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it("keeps Lanes-tab view state per project", () => {
      useAppStore.getState().setWorkViewState("/proj-one", {
        lanesFilter: "auth",
      });
      useAppStore.getState().setWorkViewState("/proj-two", { lanesFilter: "docs" });

      const one = useAppStore.getState().getWorkViewState("/proj-one");
      expect(one.lanesFilter).toBe("auth");
      const two = useAppStore.getState().getWorkViewState("/proj-two");
      expect(two.lanesFilter).toBe("docs");
    });

    it("keeps Work-sidebar lane ordering and chip filters per project", () => {
      useAppStore.getState().setWorkViewState("/proj-order", {
        workPinnedLaneIds: ["lane-1"],
        workLaneSortMode: "manual",
        workLaneOrder: ["lane-2", "lane-1"],
        workSessionFilters: {
          status: ["awaiting-input"], tool: ["claude"], hasPr: true, dirtyLane: false, machine: [],
        },
      });

      const scoped = useAppStore.getState().getWorkViewState("/proj-order");
      expect(scoped.workPinnedLaneIds).toEqual(["lane-1"]);
      expect(scoped.workLaneSortMode).toBe("manual");
      expect(scoped.workLaneOrder).toEqual(["lane-2", "lane-1"]);
      expect(scoped.workSessionFilters.status).toEqual(["awaiting-input"]);

      // A different project is untouched — the Work sidebar's ordering is not global.
      const other = useAppStore.getState().getWorkViewState("/proj-order-other");
      expect(other.workPinnedLaneIds).toEqual([]);
      expect(other.workLaneSortMode).toBe("created");
      expect(other.workSessionFilters).toEqual({
        status: [], tool: [], hasPr: false, dirtyLane: false, machine: [],
      });
    });

    it("reads a v3 blob as today's ordering, so the version bump needs no migration", async () => {
      // The whole no-migration claim rests on this: a blob written before the
      // lane-ordering fields existed must come back as primary-first /
      // created-desc with no pins and no chips — i.e. unchanged behaviour.
      mockStorage.set("ade.workViewState.v1", JSON.stringify({
        version: 3,
        workViewByProject: {
          "/project/v3": { workCollapsedLaneIds: ["lane-x"], search: "keep me" },
        },
        laneWorkViewByScope: {},
      }));

      vi.resetModules();
      const mod = await import("./appStore");
      const restored = mod.useAppStore.getState().getWorkViewState("/project/v3");

      expect(restored.search).toBe("keep me");
      expect(restored.workCollapsedLaneIds).toEqual(["lane-x"]);
      expect(restored.workLaneSortMode).toBe("created");
      expect(restored.workPinnedLaneIds).toEqual([]);
      expect(restored.workLaneOrder).toEqual([]);
      expect(restored.workSessionFilters).toEqual({
        status: [], tool: [], hasPr: false, dirtyLane: false, machine: [],
      });
    });

    it("defaults a stored state with no workViewMode to the list, with no version bump", async () => {
      // The additive-default claim in `normalizeWorkProjectViewState`: a blob
      // written before the Kanban board existed carries no `workViewMode` at
      // all, and must come back as the list — the exact shape it already had.
      // The version deliberately stays at 4; an additive default is not a
      // migration, and bumping would re-run the one-time Settled collapse.
      mockStorage.set("ade.workViewState.v1", JSON.stringify({
        version: 4,
        workViewByProject: {
          "/project/no-view-mode": { search: "still here", sessionListOrganization: "by-time" },
          "/project/board": { workViewMode: "board" },
          "/project/garbage": { workViewMode: "kanban" },
        },
        laneWorkViewByScope: {},
      }));

      vi.resetModules();
      const mod = await import("./appStore");
      const state = mod.useAppStore.getState();

      const legacy = state.getWorkViewState("/project/no-view-mode");
      expect(legacy.workViewMode).toBe("list");
      // Grouping is orthogonal and survives untouched.
      expect(legacy.sessionListOrganization).toBe("by-time");
      expect(legacy.search).toBe("still here");

      expect(state.getWorkViewState("/project/board").workViewMode).toBe("board");
      // An unknown value is not a third mode; it falls back to the default.
      expect(state.getWorkViewState("/project/garbage").workViewMode).toBe("list");
      // A project that has never been seen at all gets the same default.
      expect(state.getWorkViewState("/project/unknown").workViewMode).toBe("list");
      expect(mod.createDefaultWorkProjectViewState().workViewMode).toBe("list");
    });

    it("keeps the board mode independent of the grouping mode", () => {
      useAppStore.getState().setWorkViewState("/proj-board", {
        workViewMode: "board",
        sessionListOrganization: "by-time",
      });
      useAppStore.getState().setWorkViewState("/proj-board", { workViewMode: "list" });

      // Flipping back to the list must land in the grouping the user left,
      // not reset it — that is the whole reason the two are separate fields.
      const restored = useAppStore.getState().getWorkViewState("/proj-board");
      expect(restored.workViewMode).toBe("list");
      expect(restored.sessionListOrganization).toBe("by-time");
    });

    it("drops duplicate and unknown persisted ordering values", async () => {
      mockStorage.set("ade.workViewState.v1", JSON.stringify({
        version: 4,
        workViewByProject: {
          "/project/dup": {
            workPinnedLaneIds: ["lane-1", "lane-1", "  ", "lane-2"],
            workLaneOrder: ["lane-2", "lane-2", "lane-1"],
            workLaneSortMode: "nonsense",
            workSessionFilters: { status: ["running", "bogus"], tool: "not-an-array" },
          },
        },
        laneWorkViewByScope: {},
      }));

      vi.resetModules();
      const mod = await import("./appStore");
      const restored = mod.useAppStore.getState().getWorkViewState("/project/dup");

      // A duplicated id would otherwise render one lane twice and hand the
      // comparator two positions for it.
      expect(restored.workPinnedLaneIds).toEqual(["lane-1", "lane-2"]);
      expect(restored.workLaneOrder).toEqual(["lane-2", "lane-1"]);
      expect(restored.workLaneSortMode).toBe("created");
      expect(restored.workSessionFilters).toEqual({
        status: ["running"], tool: [], hasPr: false, dirtyLane: false, machine: [],
      });
    });

    it("turns a pre-strip blob's single tool into a one-tab strip", async () => {
      mockStorage.set("ade.workViewState.v1", JSON.stringify({
        version: 5,
        workViewByProject: {
          "/project/strip": { workSidebarTool: "browser" },
          "/project/picker": { workSidebarTool: null },
        },
        laneWorkViewByScope: {},
      }));

      vi.resetModules();
      const mod = await import("./appStore");
      const restored = mod.useAppStore.getState().getWorkViewState("/project/strip");
      // Upgrading lands on the pane the user left, not on an empty picker.
      expect(restored.workSidebarOpenTools).toEqual(["browser"]);
      expect(mod.useAppStore.getState().getWorkViewState("/project/picker").workSidebarOpenTools)
        .toEqual([]);
    });

    it("drops unknown and duplicated strip entries and keeps the active tab in the strip", async () => {
      mockStorage.set("ade.workViewState.v1", JSON.stringify({
        version: 6,
        workViewByProject: {
          "/project/strip2": {
            workSidebarTool: "git",
            workSidebarOpenTools: ["browser", "browser", "nonsense", 7],
          },
        },
        laneWorkViewByScope: {},
      }));

      vi.resetModules();
      const mod = await import("./appStore");
      const restored = mod.useAppStore.getState().getWorkViewState("/project/strip2");
      expect(restored.workSidebarOpenTools).toEqual(["browser", "git"]);
    });
  });

  // ─────────────────────────────────────────────────────────────
  // Lane work view state (project + lane scoped)
  // ─────────────────────────────────────────────────────────────

  describe("getLaneWorkViewState / setLaneWorkViewState", () => {
    it("returns default state when project root or laneId is missing", () => {
      expect(useAppStore.getState().getLaneWorkViewState(null, "lane-1").draftKind).toBe("chat");
      expect(useAppStore.getState().getLaneWorkViewState("/proj", null).draftKind).toBe("chat");
      expect(useAppStore.getState().getLaneWorkViewState(null, null).draftKind).toBe("chat");
    });

    it("keeps separate state per lane", () => {
      useAppStore.getState().setLaneWorkViewState("/proj", "lane-1", { search: "running" });
      useAppStore.getState().setLaneWorkViewState("/proj", "lane-2", { search: "ended" });
      expect(useAppStore.getState().getLaneWorkViewState("/proj", "lane-1").search).toBe("running");
      expect(useAppStore.getState().getLaneWorkViewState("/proj", "lane-2").search).toBe("ended");
    });

    it("supports function updater", () => {
      useAppStore.getState().setLaneWorkViewState("/proj", "lane-1", { search: "abc" });
      useAppStore.getState().setLaneWorkViewState("/proj", "lane-1", (prev) => ({
        ...prev,
        search: prev.search + "def",
      }));
      expect(useAppStore.getState().getLaneWorkViewState("/proj", "lane-1").search).toBe("abcdef");
    });

    it("ignores set when keys are empty", () => {
      useAppStore.getState().setLaneWorkViewState("", "lane-1", { search: "ignored" });
      useAppStore.getState().setLaneWorkViewState("/proj", "", { search: "ignored" });
      expect(useAppStore.getState().laneWorkViewByScope).toEqual({});
    });
  });

  describe("onboarding preferences", () => {
    it("defaults smartTooltipsEnabled to true and persists a toggle", () => {
      expect(useAppStore.getState().smartTooltipsEnabled).toBe(true);
      useAppStore.getState().setSmartTooltipsEnabled(false);
      expect(useAppStore.getState().smartTooltipsEnabled).toBe(false);

      const calls = mockLocalStorage.setItem.mock.calls.filter(
        ([key]) => key === "ade.userPreferences.v1",
      );
      const latest = calls[calls.length - 1];
      expect(latest).toBeTruthy();
      const parsed = JSON.parse(latest![1]);
      expect(parsed.smartTooltipsEnabled).toBe(false);
    });
  });

  describe("Apple device preferences", () => {
    it("defaults the contract keys and persists them under apple", () => {
      expect(useAppStore.getState().appleDevice.realisticBody).toBe(true);
      expect(useAppStore.getState().appleDevice.autoRecordAgentInput).toBe(true);
      expect(useAppStore.getState().appleDevice.recordingTapRings).toBe(true);
      expect(useAppStore.getState().appleDevice.recordingKeyBadges).toBe(true);
      expect(useAppStore.getState().appleDevice.remoteBitrateKbpsCap).toBe(2500);
      expect(useAppStore.getState().appleDevice.recordingsWarnBytes).toBe(5 * 1024 ** 3);

      useAppStore.getState().setAppleDevicePreferences({ realisticBody: false, remoteBitrateKbpsCap: 1000 });
      const calls = mockLocalStorage.setItem.mock.calls.filter(
        ([key]) => key === "ade.userPreferences.v1",
      );
      const parsed = JSON.parse(calls[calls.length - 1]![1]);
      expect(parsed.apple).toEqual({
        autoRecordAgentInput: true,
        realisticBody: false,
        recordingOverlays: { tapRings: true, keyBadges: true },
        remoteBitrateKbpsCap: 1000,
        recordingsWarnBytes: 5 * 1024 ** 3,
      });
    });
  });

  describe("background (scene) preferences", () => {
    // The release that ships pictures puts every user on the shipped default
    // once — on desktop a shuffle of the pictures that fit the screen, with the
    // shuffle settings back to their defaults — whatever they had before. After that, their own choice
    // survives a relaunch.
    it("resets older preferences to the shipped default once, then keeps the user's choice", async () => {
      mockStorage.set("ade.userPreferences.v1", JSON.stringify({
        interfacePreferences: {
          scene: { mode: "gradient", shuffleEvery: "day", shuffleExclude: ["ade:storm-field"], matchTheme: false },
        },
      }));
      vi.resetModules();
      const firstLoad = await import("./appStore");
      const reset = firstLoad.useAppStore.getState().interfacePreferences.scene;
      expect(reset).toMatchObject({ mode: "shuffle", shuffleEvery: "wake", shuffleExclude: [], matchTheme: true });

      firstLoad.useAppStore.getState().setInterfacePreferences({
        scene: { ...reset, mode: "gradient", shuffleExclude: ["ade:storm-field"] },
      });
      vi.resetModules();
      const relaunch = await import("./appStore");
      expect(relaunch.useAppStore.getState().interfacePreferences.scene).toMatchObject({
        mode: "gradient",
        shuffleExclude: ["ade:storm-field"],
      });
    });
  });

  describe("project transitions", () => {
    it.each([
      ["a switch to another tab keeps that tab's own view", undefined, "chat-b"],
      ["the same tab moving to another copy brings its view", true, "chat-a"],
    ])("two folders of one repository on this computer: %s", async (_label, carryWorkView, expectedActive) => {
      // Two clones of one repository: the same origin, separate tabs.
      const origin = "https://github.com/demo-org/atlas.git";
      rememberProjectOriginSummaries([
        { rootPath: "/clones/atlas-1", kind: "local", gitOriginUrl: origin },
        { rootPath: "/clones/atlas-2", kind: "local", gitOriginUrl: origin },
      ] as any, { replace: true });
      const projectB = { rootPath: "/clones/atlas-2", displayName: "atlas", baseRef: "main" } as any;
      useAppStore.setState({
        project: { rootPath: "/clones/atlas-1", displayName: "atlas", baseRef: "main" } as any,
        projectBinding: { kind: "local", key: "/clones/atlas-1", rootPath: "/clones/atlas-1", displayName: "atlas" },
      } as any);
      useAppStore.getState().setWorkViewState("/clones/atlas-1", { openItemIds: ["chat-a"], activeItemId: "chat-a", selectedItemId: "chat-a" });
      useAppStore.getState().setWorkViewState("/clones/atlas-2", { openItemIds: ["chat-b"], activeItemId: "chat-b", selectedItemId: "chat-b" });
      (window.ade.project.switchToPath as any).mockResolvedValueOnce(projectB);

      await useAppStore.getState().switchProjectToPath("/clones/atlas-2", carryWorkView ? { carryWorkView } : undefined);

      expect(useAppStore.getState().getWorkViewState("/clones/atlas-2").activeItemId).toBe(expectedActive);
      resetProjectOriginMemory();
    });

    it("tracks project switching progress and clears it on success", async () => {
      const nextProject = { rootPath: "/tmp/next", displayName: "Next", baseRef: "main" } as any;
      (window.ade.project.switchToPath as any).mockResolvedValueOnce(nextProject);
      useAppStore.setState({
        projectBinding: {
          kind: "local",
          key: "local:/tmp/old",
          rootPath: "/tmp/old",
          displayName: "Old",
        },
      } as any);

      const pending = useAppStore.getState().switchProjectToPath("/tmp/next");
      expect(useAppStore.getState().projectTransition).toEqual(
        expect.objectContaining({
          kind: "switching",
          rootPath: "/tmp/next",
        }),
      );
      // The open project's binding stays until the new project replaces it,
      // so a slow or failed switch never leaves the window bound to nothing.
      expect(useAppStore.getState().projectBinding).toEqual(
        expect.objectContaining({ kind: "local", rootPath: "/tmp/old" }),
      );

      await pending;

      expect(useAppStore.getState().project).toEqual(nextProject);
      expect(useAppStore.getState().projectBinding).toEqual(
        expect.objectContaining({ kind: "local", rootPath: "/tmp/next" }),
      );
      expect(useAppStore.getState().projectTransition).toBeNull();
      expect(useAppStore.getState().projectTransitionError).toBeNull();
    });

    it("stashes the outgoing project's lane/session selection and restores the incoming project's on switch", async () => {
      // Seed: user is on project A with lane-A1 and session-A1 selected.
      useAppStore.setState({
        project: { rootPath: "/p/a", displayName: "A", baseRef: "main" } as any,
        selectedLaneId: "lane-A1",
        focusedSessionId: "session-A1",
        // Project B has prior selection saved.
        laneSelectionByProject: {
          "/p/b": { laneId: "lane-B2", sessionId: "session-B2" },
        },
      });

      const projectB = { rootPath: "/p/b", displayName: "B", baseRef: "main" } as any;
      (window.ade.project.switchToPath as any).mockResolvedValueOnce(projectB);

      await useAppStore.getState().switchProjectToPath("/p/b");

      // Outgoing /p/a stashed.
      expect(useAppStore.getState().laneSelectionByProject["/p/a"]).toEqual({
        laneId: "lane-A1",
        sessionId: "session-A1",
      });
      // Incoming /p/b restored.
      expect(useAppStore.getState().selectedLaneId).toBe("lane-B2");
      expect(useAppStore.getState().focusedSessionId).toBe("session-B2");
    });

    it("restores null selection when switching to a project that has no saved selection", async () => {
      useAppStore.setState({
        project: { rootPath: "/p/a", displayName: "A", baseRef: "main" } as any,
        selectedLaneId: "lane-A1",
        focusedSessionId: "session-A1",
      });

      const projectFresh = { rootPath: "/p/fresh", displayName: "Fresh", baseRef: "main" } as any;
      (window.ade.project.switchToPath as any).mockResolvedValueOnce(projectFresh);

      await useAppStore.getState().switchProjectToPath("/p/fresh");

      expect(useAppStore.getState().selectedLaneId).toBeNull();
      expect(useAppStore.getState().focusedSessionId).toBeNull();
    });

    it("applies cached lanes immediately on switch back to a warm project (no loading flicker)", async () => {
      const cachedLanes = [{ id: "lane-A1", name: "Primary", status: "idle" }] as any[];
      const cachedSnapshots = [{ lane: cachedLanes[0] }] as any[];
      useAppStore.setState({
        project: { rootPath: "/p/a", displayName: "A", baseRef: "main" } as any,
        laneCacheByProject: {
          "/p/b": { lanes: cachedLanes, laneSnapshots: cachedSnapshots, readFor: null },
        },
      });

      const projectB = { rootPath: "/p/b", displayName: "B", baseRef: "main" } as any;
      (window.ade.project.switchToPath as any).mockResolvedValueOnce(projectB);

      await useAppStore.getState().switchProjectToPath("/p/b");

      // Cached lanes applied immediately — no empty state, no spinner.
      expect(useAppStore.getState().lanes).toBe(cachedLanes);
      expect(useAppStore.getState().laneSnapshots).toBe(cachedSnapshots);
      expect(useAppStore.getState().lanesLoading).toBe(false);
    });

    it("activates a warm project tab before the backend switch round trip finishes", async () => {
      const projectA = { rootPath: "/p/a", displayName: "A", baseRef: "main" } as any;
      const projectB = { rootPath: "/p/b", displayName: "B", baseRef: "main" } as any;
      const cachedLanesB = [{ id: "lane-B2", name: "Lane B2" }] as any[];
      const cachedSnapshotsB = [{ lane: cachedLanesB[0] }] as any[];
      let resolveSwitch!: (project: typeof projectB) => void;
      (window.ade.project.switchToPath as any).mockReturnValueOnce(
        new Promise((resolve) => {
          resolveSwitch = resolve;
        }),
      );
      useAppStore.setState({
        project: projectA,
        selectedLaneId: "lane-A1",
        focusedSessionId: "session-A1",
        openProjectTabRoots: ["/p/a", "/p/b"],
        projectInfoByRoot: {
          "/p/a": projectA,
          "/p/b": projectB,
        },
        laneSelectionByProject: {
          "/p/b": { laneId: "lane-B2", sessionId: "session-B2" },
        },
        lanes: [{ id: "lane-A1", name: "Lane A1" }] as any[],
        laneCacheByProject: {
          "/p/b": { lanes: cachedLanesB, laneSnapshots: cachedSnapshotsB, readFor: null },
        },
      });

      const pending = useAppStore.getState().switchProjectToPath("/p/b");

      expect(useAppStore.getState().project).toEqual(projectB);
      expect(useAppStore.getState().projectTransition).toBeNull();
      expect(useAppStore.getState().projectBinding).toEqual(
        expect.objectContaining({ kind: "local", rootPath: "/p/b" }),
      );
      expect(useAppStore.getState().selectedLaneId).toBe("lane-B2");
      expect(useAppStore.getState().focusedSessionId).toBe("session-B2");
      expect(useAppStore.getState().lanes).toBe(cachedLanesB);
      expect(useAppStore.getState().laneSnapshots).toBe(cachedSnapshotsB);
      expect(useAppStore.getState().lanesLoading).toBe(false);
      expect(useAppStore.getState().laneSelectionByProject["/p/a"]).toEqual({
        laneId: "lane-A1",
        sessionId: "session-A1",
      });

      resolveSwitch(projectB);
      await pending;
    });

    it("shows the loading spinner only when switching to a cold project (no cache)", async () => {
      useAppStore.setState({
        project: { rootPath: "/p/a", displayName: "A", baseRef: "main" } as any,
        laneCacheByProject: {},
      });

      const projectFresh = { rootPath: "/p/fresh", displayName: "Fresh", baseRef: "main" } as any;
      (window.ade.project.switchToPath as any).mockResolvedValueOnce(projectFresh);

      await useAppStore.getState().switchProjectToPath("/p/fresh");

      expect(useAppStore.getState().lanes).toEqual([]);
      expect(useAppStore.getState().lanesLoading).toBe(true);
    });

    it("stores a friendly timeout error when switching projects fails", async () => {
      (window.ade.project.switchToPath as any).mockRejectedValueOnce(
        new Error("IPC handler for 'ade.project.switchToPath' timed out after 30000ms (callId=51)"),
      );

      await expect(
        useAppStore.getState().switchProjectToPath("/tmp/slow-project"),
      ).rejects.toThrow("timed out after 30000ms");

      expect(useAppStore.getState().projectTransition).toBeNull();
      expect(useAppStore.getState().projectTransitionError).toEqual({
        message:
          "Switching projects took longer than 30 seconds, so DAEX kept the current project open. It's still working on it in the background — you can try again now.",
        // The banner offers "Try again" for uncoded switch failures.
        retryRootPath: "/tmp/slow-project",
      });
    });

    it("removes Electron's remote-method wrapper from project errors", async () => {
      (window.ade.project.switchToPath as any).mockRejectedValueOnce(
        new Error(
          "Error invoking remote method 'ade.project.switchToPath': Error: ADE needs Git to open this project.",
        ),
      );

      await expect(
        useAppStore.getState().switchProjectToPath("/tmp/project"),
      ).rejects.toThrow("Error invoking remote method");

      expect(useAppStore.getState().projectTransitionError).toEqual({
        message: "ADE needs Git to open this project.",
        retryRootPath: "/tmp/project",
      });
    });

    it("round-trips a coded recovery error into typed project transition state", async () => {
      (window.ade.project.switchToPath as any).mockRejectedValueOnce(
        new Error(
          "Error invoking remote method 'ade.project.switchToPath': Error: disk_full: internal database detail",
        ),
      );

      await expect(
        useAppStore.getState().switchProjectToPath("/tmp/project"),
      ).rejects.toThrow("disk_full");

      expect(useAppStore.getState().projectTransitionError).toEqual({
        code: "disk_full",
        message: "Your computer is out of space. Free up some space, then try again.",
        detail: "internal database detail",
        rootPath: "/tmp/project",
      });
    });

    it("keeps the brain's own words for a code this screen has nothing better to say about", async () => {
      // `storage_read_failed` names the unreadable file and the cloud provider
      // holding it. Replacing that with a generic line — and demoting the real
      // sentence into the collapsed `detail` fold — was the regression.
      const brainMessage =
        "ADE couldn't read this project's data at /tmp/project/.ade/ade.db. "
        + "Move the project out of iCloud Drive, Dropbox, or OneDrive, then try again.";
      (window.ade.project.switchToPath as any).mockRejectedValueOnce(
        new Error(
          `Error invoking remote method 'ade.project.switchToPath': Error: storage_read_failed: ${brainMessage}`,
        ),
      );

      await expect(
        useAppStore.getState().switchProjectToPath("/tmp/project"),
      ).rejects.toThrow("storage_read_failed");

      const transitionError = useAppStore.getState().projectTransitionError;
      expect(transitionError).toEqual({
        code: "storage_read_failed",
        message: brainMessage,
        rootPath: "/tmp/project",
      });
      // The brain's sentence is now the headline, so it must hold the same
      // no-jargon bar the generic copy did.
      expectNoJargon(transitionError?.message ?? "");
    });

    it.each([
      "provider_thread_missing",
      "provider_resume_failed",
      "continuity_reconstruction_required",
      "optional_mcp_failed",
    ] as const)("falls back to calm copy when %s arrives with nothing to say", async (code) => {
      // A bare code and an empty message is the only case a generic line is an
      // improvement on — the alternative is a blank recovery screen.
      (window.ade.project.switchToPath as any).mockRejectedValueOnce(
        Object.assign(new Error(""), { code }),
      );

      await expect(
        useAppStore.getState().switchProjectToPath("/tmp/project"),
      ).rejects.toThrow();

      const transitionError = useAppStore.getState().projectTransitionError;
      expect(transitionError).toEqual({
        code,
        message: "DAEX ran into a problem with this project.",
        rootPath: "/tmp/project",
      });
      expectNoJargon(transitionError?.message ?? "");
    });

    it("attaches the active project root to coded close failures", async () => {
      useAppStore.setState({
        project: { rootPath: "/tmp/closing", displayName: "Closing", baseRef: "main" } as any,
      });
      (window.ade.project.closeCurrent as any).mockRejectedValueOnce(
        new Error("Error invoking remote method 'ade.project.closeCurrent': Error: db_integrity: damaged index"),
      );

      await expect(useAppStore.getState().closeProject()).rejects.toThrow("db_integrity");

      expect(useAppStore.getState().projectTransitionError).toEqual({
        code: "db_integrity",
        message: "This project needs a quick fix before it can open.",
        detail: "damaged index",
        rootPath: "/tmp/closing",
      });
    });

    it("prunes banner-dismiss maps to the new project after switch settles", async () => {
      const originalWindowSetTimeout = window.setTimeout;
      vi.useFakeTimers();
      window.setTimeout = globalThis.setTimeout as typeof window.setTimeout;
      // Seed dismissals for three projects, then switch to one of them with a
      // listRecent that only includes two. The third should be dropped.
      try {
        useAppStore.setState({
          dismissedMissingAiBannerRoots: { "/p/a": true, "/p/b": true, "/p/c": true },
          dismissedGithubBannerRoots: { "/p/a": true, "/p/b": true },
        } as any);

        const nextProject = { rootPath: "/p/a", displayName: "A", baseRef: "main" } as any;
        (window.ade.project.switchToPath as any).mockResolvedValueOnce(nextProject);
        (window.ade.project.listRecent as any).mockResolvedValueOnce([
          { rootPath: "/p/a" },
          { rootPath: "/p/b" },
        ]);

        await useAppStore.getState().switchProjectToPath("/p/a");

        expect(useAppStore.getState().dismissedMissingAiBannerRoots).toEqual({
          "/p/a": true,
          "/p/b": true,
          "/p/c": true,
        });

        await vi.advanceTimersByTimeAsync(750);

        // `/p/c` was neither active nor in recents → pruned from all banner maps.
        expect(useAppStore.getState().dismissedMissingAiBannerRoots).toEqual({
          "/p/a": true,
          "/p/b": true,
        });
        expect(useAppStore.getState().dismissedGithubBannerRoots).toEqual({
          "/p/a": true,
          "/p/b": true,
        });
      } finally {
        window.setTimeout = originalWindowSetTimeout;
        vi.useRealTimers();
      }
    });

    it("retains project-scoped Work and lane caches for open project tabs even when they are absent from recents", async () => {
      const originalWindowSetTimeout = window.setTimeout;
      vi.useFakeTimers();
      window.setTimeout = globalThis.setTimeout as typeof window.setTimeout;
      try {
        const workState = useAppStore.getState().getWorkViewState("/p/c");
        useAppStore.setState({
          project: { rootPath: "/p/b", displayName: "B", baseRef: "main" } as any,
          openProjectTabRoots: ["/p/a", "/p/b", "/p/c"],
          workViewByProject: {
            "/p/c": { ...workState, openItemIds: ["session-c"], activeItemId: "session-c", selectedItemId: "session-c" },
            "/p/d": { ...workState, openItemIds: ["session-d"], activeItemId: "session-d", selectedItemId: "session-d" },
          },
          laneWorkViewByScope: {
            "/p/c::lane-c": { ...workState, openItemIds: ["session-c"] },
            "/p/d::lane-d": { ...workState, openItemIds: ["session-d"] },
          },
          laneSelectionByProject: {
            "/p/c": { laneId: "lane-c", sessionId: "session-c" },
            "/p/d": { laneId: "lane-d", sessionId: "session-d" },
          },
          laneCacheByProject: {
            "/p/c": { lanes: [{ id: "lane-c", name: "Lane C" }] as any[], laneSnapshots: [] },
            "/p/d": { lanes: [{ id: "lane-d", name: "Lane D" }] as any[], laneSnapshots: [] },
          },
          sessionsCacheByProject: {
            "/p/c": [{ id: "session-c" }],
            "/p/d": [{ id: "session-d" }],
          },
        } as any);

        const nextProject = { rootPath: "/p/a", displayName: "A", baseRef: "main" } as any;
        (window.ade.project.switchToPath as any).mockResolvedValueOnce(nextProject);
        (window.ade.project.listRecent as any).mockResolvedValueOnce([
          { rootPath: "/p/a" },
          { rootPath: "/p/b" },
        ]);

        await useAppStore.getState().switchProjectToPath("/p/a");
        await vi.advanceTimersByTimeAsync(750);

        expect(useAppStore.getState().workViewByProject["/p/c"]?.openItemIds).toEqual(["session-c"]);
        expect(useAppStore.getState().laneWorkViewByScope["/p/c::lane-c"]?.openItemIds).toEqual(["session-c"]);
        expect(useAppStore.getState().laneSelectionByProject["/p/c"]).toEqual({
          laneId: "lane-c",
          sessionId: "session-c",
        });
        expect(useAppStore.getState().laneCacheByProject["/p/c"]?.lanes[0]?.id).toBe("lane-c");
        expect(useAppStore.getState().sessionsCacheByProject["/p/c"]).toEqual([{ id: "session-c" }]);

        expect(useAppStore.getState().workViewByProject["/p/d"]).toBeUndefined();
        expect(useAppStore.getState().laneWorkViewByScope["/p/d::lane-d"]).toBeUndefined();
        expect(useAppStore.getState().laneSelectionByProject["/p/d"]).toBeUndefined();
        expect(useAppStore.getState().laneCacheByProject["/p/d"]).toBeUndefined();
        expect(useAppStore.getState().sessionsCacheByProject["/p/d"]).toBeUndefined();
      } finally {
        window.setTimeout = originalWindowSetTimeout;
        vi.useRealTimers();
      }
    });

    it("clears all banner-dismiss maps when the project is closed", async () => {
      useAppStore.setState({
        project: { rootPath: "/p/x" } as any,
        dismissedMissingAiBannerRoots: { "/p/x": true, "/p/y": true },
        dismissedGithubBannerRoots: { "/p/x": true },
      } as any);

      await useAppStore.getState().closeProject();

      expect(useAppStore.getState().dismissedMissingAiBannerRoots).toEqual({});
      expect(useAppStore.getState().dismissedGithubBannerRoots).toEqual({});
    });

    it("dismiss setters append to the session-scoped map without touching other keys", () => {
      useAppStore.setState({
        dismissedMissingAiBannerRoots: { "/p/existing": true },
      } as any);
      useAppStore.getState().dismissMissingAiBanner("/p/new");
      expect(useAppStore.getState().dismissedMissingAiBannerRoots).toEqual({
        "/p/existing": true,
        "/p/new": true,
      });
    });

    it("tracks project opening progress and clears it when the user cancels", async () => {
      // openRepo shows the "opening" transition up front, then awaits the native
      // folder picker. Cancelling the picker (chooseDirectory → null) must clear
      // the transition without binding a project.
      let resolvePick: (value: string | null) => void = () => {};
      (window.ade.project.chooseDirectory as any).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolvePick = resolve;
          }),
      );

      const pending = useAppStore.getState().openRepo();
      expect(useAppStore.getState().projectTransition).toEqual(
        expect.objectContaining({
          kind: "opening",
          rootPath: null,
        }),
      );

      resolvePick(null);
      const result = await pending;

      expect(result).toBeNull();
      expect(window.ade.project.openRepo).not.toHaveBeenCalled();
      expect(useAppStore.getState().projectTransition).toBeNull();
      expect(useAppStore.getState().projectTransitionError).toBeNull();
    });

    const staleBindingA = {
      kind: "remote" as const,
      key: "remote:target-1:project-a",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-a",
      rootPath: "/remote/a",
      displayName: "Project A",
    };
    const staleBindingB = {
      kind: "remote" as const,
      key: "remote:target-1:project-b",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-b",
      rootPath: "/remote/b",
      displayName: "Project B",
    };
    it.each([
      {
        what: "a newer switch",
        supersede: () => useAppStore.getState().switchRemoteProject("target-1", "project-b"),
        expectFront: () => {
          expect(useAppStore.getState().project?.rootPath).toBe("/remote/b");
          expect(useAppStore.getState().projectBinding).toEqual(staleBindingB);
        },
      },
      {
        what: "Home",
        supersede: () => useAppStore.getState().openNewTab(),
        expectFront: () => {
          expect(useAppStore.getState().isNewTabOpen).toBe(true);
          expect(useAppStore.getState().projectBinding?.key).not.toBe(staleBindingA.key);
        },
      },
    ])("a pending switchRemoteProject never finishes over $what, and its switching state ends", async ({ supersede, expectFront }) => {
      let resolveSlow: (value: typeof staleBindingA) => void = () => {};
      (window.ade.remoteRuntime.openProject as any).mockImplementation(
        async (_targetId: string, projectId: string) => {
          if (projectId === "project-a") {
            return await new Promise((resolve) => {
              resolveSlow = resolve as (value: typeof staleBindingA) => void;
            });
          }
          return staleBindingB;
        },
      );

      const slowSwitch = useAppStore.getState().switchRemoteProject("target-1", "project-a");
      expect(useAppStore.getState().projectTransition?.kind).toBe("switching");
      await supersede();

      expect(useAppStore.getState().projectTransition).toBeNull();
      expectFront();

      resolveSlow(staleBindingA);
      await slowSwitch;

      expect(useAppStore.getState().projectTransition).toBeNull();
      expectFront();
    });

    it("restores binding-scoped Work, lane, and session state when returning to a remote project", async () => {
      const binding = {
        kind: "remote" as const,
        key: "remote:target-1:project-a",
        targetId: "target-1",
        runtimeName: "Remote",
        projectId: "project-a",
        rootPath: "/remote/a",
        displayName: "Project A",
      };
      const defaultWorkState = useAppStore.getState().getWorkViewState(binding.key);
      (window.ade.remoteRuntime.openProject as any).mockResolvedValueOnce(binding);
      useAppStore.setState({
        project: { rootPath: "/local/project", displayName: "Local", baseRef: "main" } as any,
        projectBinding: {
          kind: "local",
          key: "local:/local/project",
          rootPath: "/local/project",
          displayName: "Local",
        },
        selectedLaneId: "local-lane",
        focusedSessionId: "local-session",
        openRemoteProjectTabs: [binding],
        workViewByProject: {
          [binding.key]: {
            ...defaultWorkState,
            openItemIds: ["remote-session"],
            activeItemId: "remote-session",
            selectedItemId: "remote-session",
          },
          "/local/project": {
            ...defaultWorkState,
            openItemIds: ["local-session"],
            activeItemId: "local-session",
          },
        },
        laneWorkViewByScope: {
          [`${binding.key}::remote-lane`]: {
            ...defaultWorkState,
            openItemIds: ["remote-session"],
          },
          "/local/project::local-lane": {
            ...defaultWorkState,
            openItemIds: ["local-session"],
          },
        },
        laneSelectionByProject: {
          [binding.key]: { laneId: "remote-lane", sessionId: "remote-session" },
          "/local/project": { laneId: "local-lane", sessionId: "local-session" },
        },
        laneCacheByProject: {
          [binding.key]: { lanes: [{ id: "remote-lane", name: "Remote lane" }] as any[], laneSnapshots: [] },
          "/local/project": { lanes: [{ id: "local-lane", name: "Local lane" }] as any[], laneSnapshots: [] },
        },
        sessionsCacheByProject: {
          [binding.key]: [{ id: "remote-session", laneId: "remote-lane" }],
          "/local/project": [{ id: "local-session", laneId: "local-lane" }],
        },
      } as any);

      await useAppStore.getState().switchRemoteProject("target-1", "project-a");
      await new Promise<void>((resolve) => queueMicrotask(resolve));

      const state = useAppStore.getState();
      expect(state.project).toEqual({
        rootPath: "/remote/a",
        displayName: "Project A",
        baseRef: "main",
      });
      expect(state.selectedLaneId).toBe("remote-lane");
      expect(state.focusedSessionId).toBe("remote-session");
      expect(state.workViewByProject[binding.key]?.openItemIds).toEqual(["remote-session"]);
      expect(state.laneWorkViewByScope[`${binding.key}::remote-lane`]?.openItemIds).toEqual(["remote-session"]);
      expect(state.laneSelectionByProject[binding.key]).toEqual({
        laneId: "remote-lane",
        sessionId: "remote-session",
      });
      expect(state.laneCacheByProject[binding.key]?.lanes[0]?.id).toBe("remote-lane");
      expect(state.sessionsCacheByProject[binding.key]).toEqual([
        { id: "remote-session", laneId: "remote-lane" },
      ]);
      expect(state.workViewByProject["/local/project"]?.openItemIds).toEqual(["local-session"]);
      expect(state.laneWorkViewByScope["/local/project::local-lane"]?.openItemIds).toEqual(["local-session"]);
      expect(state.laneSelectionByProject["/local/project"]).toEqual({
        laneId: "local-lane",
        sessionId: "local-session",
      });
      expect(state.laneCacheByProject["/local/project"]?.lanes[0]?.id).toBe("local-lane");
      expect(state.sessionsCacheByProject["/local/project"]).toEqual([
        { id: "local-session", laneId: "local-lane" },
      ]);
      expect(window.ade.lanes.list).toHaveBeenCalled();
    });

    it("isolates remote projects with the same root path by target and project identity", async () => {
      const bindingA = {
        kind: "remote" as const,
        key: "remote:target-a:project-1",
        targetId: "target-a",
        runtimeName: "Studio A",
        projectId: "project-1",
        rootPath: "/srv/shared",
        displayName: "Shared A",
      };
      const bindingB = {
        ...bindingA,
        key: "remote:target-b:project-1",
        targetId: "target-b",
        runtimeName: "Studio B",
        displayName: "Shared B",
      };
      const workState = useAppStore.getState().getWorkViewState(bindingA.key);
      useAppStore.setState({
        workViewByProject: {
          [bindingA.key]: { ...workState, openItemIds: ["session-a"], activeItemId: "session-a" },
          [bindingB.key]: { ...workState, openItemIds: ["session-b"], activeItemId: "session-b" },
          "/srv/shared": { ...workState, openItemIds: ["local-session"], activeItemId: "local-session" },
        },
        laneSelectionByProject: {
          [bindingA.key]: { laneId: "lane-a", sessionId: "session-a" },
          [bindingB.key]: { laneId: "lane-b", sessionId: "session-b" },
          "/srv/shared": { laneId: "local-lane", sessionId: "local-session" },
        },
        laneCacheByProject: {
          [bindingA.key]: { lanes: [{ id: "lane-a", name: "Lane A" }] as any[], laneSnapshots: [] },
          [bindingB.key]: { lanes: [{ id: "lane-b", name: "Lane B" }] as any[], laneSnapshots: [] },
          "/srv/shared": { lanes: [{ id: "local-lane", name: "Local lane" }] as any[], laneSnapshots: [] },
        },
        sessionsCacheByProject: {
          [bindingA.key]: [{ id: "session-a" }],
          [bindingB.key]: [{ id: "session-b" }],
          "/srv/shared": [{ id: "local-session" }],
        },
      } as any);
      (window.ade.remoteRuntime.openProject as any)
        .mockResolvedValueOnce(bindingA)
        .mockResolvedValueOnce(bindingB)
        .mockResolvedValueOnce(bindingA);

      await useAppStore.getState().switchRemoteProject(bindingA.targetId, bindingA.projectId);
      expect(useAppStore.getState().selectedLaneId).toBe("lane-a");
      await useAppStore.getState().switchRemoteProject(bindingB.targetId, bindingB.projectId);
      expect(useAppStore.getState().selectedLaneId).toBe("lane-b");
      await useAppStore.getState().switchRemoteProject(bindingA.targetId, bindingA.projectId);

      const state = useAppStore.getState();
      expect(state.selectedLaneId).toBe("lane-a");
      expect(state.focusedSessionId).toBe("session-a");
      expect(state.workViewByProject[bindingA.key]?.openItemIds).toEqual(["session-a"]);
      expect(state.workViewByProject[bindingB.key]?.openItemIds).toEqual(["session-b"]);
      expect(state.workViewByProject["/srv/shared"]?.openItemIds).toEqual(["local-session"]);
      expect(state.openRemoteProjectTabs.map((entry) => entry.key)).toEqual([
        bindingA.key,
        bindingB.key,
      ]);
    });

    it("keeps the active remote selection and Work view across a reconnect", async () => {
      const binding = {
        kind: "remote" as const,
        key: "remote:target-1:project-a",
        targetId: "target-1",
        runtimeName: "Remote",
        projectId: "project-a",
        rootPath: "/remote/a",
        displayName: "Project A",
      };
      (window.ade.remoteRuntime.openProject as any)
        .mockResolvedValueOnce(binding)
        .mockResolvedValueOnce(binding);

      await useAppStore.getState().switchRemoteProject(binding.targetId, binding.projectId);
      useAppStore.getState().selectLane("remote-lane");
      useAppStore.getState().focusSession("remote-session");
      useAppStore.getState().setWorkViewState(binding.rootPath, {
        openItemIds: ["remote-session"],
        activeItemId: "remote-session",
        selectedItemId: "remote-session",
      });

      await useAppStore.getState().switchRemoteProject(binding.targetId, binding.projectId);

      const state = useAppStore.getState();
      expect(state.selectedLaneId).toBe("remote-lane");
      expect(state.focusedSessionId).toBe("remote-session");
      expect(state.workViewByProject[binding.key]?.openItemIds).toEqual([
        "remote-session",
      ]);
    });

    it("keeps the stale remote surface intact when a reconnect fails", async () => {
      const binding = {
        kind: "remote" as const,
        key: "remote:target-1:project-a",
        targetId: "target-1",
        runtimeName: "Remote",
        projectId: "project-a",
        rootPath: "/remote/a",
        displayName: "Project A",
      };
      const workState = useAppStore.getState().getWorkViewState(binding.key);
      useAppStore.setState({
        project: {
          rootPath: binding.rootPath,
          displayName: binding.displayName,
          baseRef: "main",
        } as any,
        projectBinding: binding,
        openRemoteProjectTabs: [binding],
        selectedLaneId: "remote-lane",
        focusedSessionId: "remote-session",
        workViewByProject: {
          [binding.key]: {
            ...workState,
            openItemIds: ["remote-session"],
            activeItemId: "remote-session",
          },
        },
      } as any);
      (window.ade.remoteRuntime.openProject as any).mockRejectedValueOnce(
        new Error("remote unavailable"),
      );

      await expect(
        useAppStore.getState().switchRemoteProject(
          binding.targetId,
          binding.projectId,
        ),
      ).rejects.toThrow("remote unavailable");

      const state = useAppStore.getState();
      expect(state.projectBinding).toEqual(binding);
      expect(state.project?.rootPath).toBe(binding.rootPath);
      expect(state.selectedLaneId).toBe("remote-lane");
      expect(state.focusedSessionId).toBe("remote-session");
      expect(state.workViewByProject[binding.key]?.openItemIds).toEqual([
        "remote-session",
      ]);
      expect(state.projectTransition).toBeNull();
      expect(state.projectTransitionError?.message).toContain(
        "remote unavailable",
      );
    });

    it("evicts only the explicitly closed remote project's retained state", () => {
      const stateA = useAppStore.getState().getWorkViewState("remote:target:project-a");
      const stateB = useAppStore.getState().getWorkViewState("remote:target:project-b");
      useAppStore.setState({
        workViewByProject: {
          "remote:target:project-a": { ...stateA, openItemIds: ["session-a"] },
          "remote:target:project-b": { ...stateB, openItemIds: ["session-b"] },
        },
        laneSelectionByProject: {
          "remote:target:project-a": { laneId: "lane-a", sessionId: "session-a" },
          "remote:target:project-b": { laneId: "lane-b", sessionId: "session-b" },
        },
        sessionsCacheByProject: {
          "remote:target:project-a": [{ id: "session-a" }],
          "remote:target:project-b": [{ id: "session-b" }],
        },
      } as any);

      useAppStore.getState().evictProjectState("remote:target:project-a");

      expect(useAppStore.getState().workViewByProject["remote:target:project-a"]).toBeUndefined();
      expect(useAppStore.getState().laneSelectionByProject["remote:target:project-a"]).toBeUndefined();
      expect(useAppStore.getState().sessionsCacheByProject["remote:target:project-a"]).toBeUndefined();
      expect(useAppStore.getState().workViewByProject["remote:target:project-b"]?.openItemIds).toEqual(["session-b"]);
      expect(useAppStore.getState().laneSelectionByProject["remote:target:project-b"]?.laneId).toBe("lane-b");
      expect(useAppStore.getState().sessionsCacheByProject["remote:target:project-b"]).toEqual([{ id: "session-b" }]);
    });

    it("drops only the data caches on disconnect and keeps the view state", () => {
      const stateA = useAppStore.getState().getWorkViewState("remote:target:project-a");
      const stateB = useAppStore.getState().getWorkViewState("remote:target:project-b");
      useAppStore.setState({
        workViewByProject: {
          "remote:target:project-a": { ...stateA, openItemIds: ["session-a"], activeItemId: "session-a" },
          "remote:target:project-b": { ...stateB, openItemIds: ["session-b"] },
        },
        laneWorkViewByScope: {
          "remote:target:project-a::lane-a": { ...stateA, openItemIds: ["session-a"] },
          "remote:target:project-b::lane-b": { ...stateB, openItemIds: ["session-b"] },
        },
        laneSelectionByProject: {
          "remote:target:project-a": { laneId: "lane-a", sessionId: "session-a" },
          "remote:target:project-b": { laneId: "lane-b", sessionId: "session-b" },
        },
        laneCacheByProject: {
          "remote:target:project-a": { lanes: [{ id: "lane-a", name: "Lane A" }], laneSnapshots: [] },
          "remote:target:project-b": { lanes: [{ id: "lane-b", name: "Lane B" }], laneSnapshots: [] },
        },
        sessionsCacheByProject: {
          "remote:target:project-a": [{ id: "session-a" }],
          "remote:target:project-b": [{ id: "session-b" }],
        },
      } as any);

      useAppStore.getState().evictProjectDataCaches("remote:target:project-a");

      const state = useAppStore.getState();
      // Stale-able snapshots are gone: a remote can change while unreachable.
      expect(state.laneCacheByProject["remote:target:project-a"]).toBeUndefined();
      expect(state.sessionsCacheByProject["remote:target:project-a"]).toBeUndefined();
      expect(state.laneSelectionByProject["remote:target:project-a"]).toBeUndefined();
      // View state survives so reconnecting restores the chat that was open.
      expect(state.workViewByProject["remote:target:project-a"]?.openItemIds).toEqual(["session-a"]);
      expect(state.workViewByProject["remote:target:project-a"]?.activeItemId).toBe("session-a");
      expect(state.laneWorkViewByScope["remote:target:project-a::lane-a"]?.openItemIds).toEqual(["session-a"]);
      // Other project keys are untouched.
      expect(state.workViewByProject["remote:target:project-b"]?.openItemIds).toEqual(["session-b"]);
      expect(state.laneWorkViewByScope["remote:target:project-b::lane-b"]?.openItemIds).toEqual(["session-b"]);
      expect(state.laneSelectionByProject["remote:target:project-b"]?.laneId).toBe("lane-b");
      expect(state.laneCacheByProject["remote:target:project-b"]?.lanes).toEqual([{ id: "lane-b", name: "Lane B" }]);
      expect(state.sessionsCacheByProject["remote:target:project-b"]).toEqual([{ id: "session-b" }]);
    });

    it("still wipes lane-scoped view state when a tab is explicitly closed", () => {
      const stateA = useAppStore.getState().getWorkViewState("remote:target:project-a");
      const stateB = useAppStore.getState().getWorkViewState("remote:target:project-b");
      useAppStore.setState({
        workViewByProject: {
          "remote:target:project-a": { ...stateA, openItemIds: ["session-a"] },
          "remote:target:project-b": { ...stateB, openItemIds: ["session-b"] },
        },
        laneWorkViewByScope: {
          "remote:target:project-a::lane-a": { ...stateA, openItemIds: ["session-a"] },
          "remote:target:project-b::lane-b": { ...stateB, openItemIds: ["session-b"] },
        },
        laneCacheByProject: {
          "remote:target:project-a": { lanes: [{ id: "lane-a", name: "Lane A" }], laneSnapshots: [] },
          "remote:target:project-b": { lanes: [{ id: "lane-b", name: "Lane B" }], laneSnapshots: [] },
        },
      } as any);

      useAppStore.getState().evictProjectState("remote:target:project-a");

      const state = useAppStore.getState();
      expect(state.workViewByProject["remote:target:project-a"]).toBeUndefined();
      expect(state.laneWorkViewByScope["remote:target:project-a::lane-a"]).toBeUndefined();
      expect(state.laneCacheByProject["remote:target:project-a"]).toBeUndefined();
      expect(state.workViewByProject["remote:target:project-b"]?.openItemIds).toEqual(["session-b"]);
      expect(state.laneWorkViewByScope["remote:target:project-b::lane-b"]?.openItemIds).toEqual(["session-b"]);
      expect(state.laneCacheByProject["remote:target:project-b"]?.lanes).toEqual([{ id: "lane-b", name: "Lane B" }]);
    });

    it("keeps remote view state when the LAST tab closes because of a disconnect", async () => {
      const stateA = useAppStore.getState().getWorkViewState("remote:target:project-a");
      useAppStore.setState({
        openRemoteProjectTabs: [{ key: "remote:target:project-a" }],
        workViewByProject: {
          "remote:target:project-a": { ...stateA, openItemIds: ["session-a"], activeItemId: "session-a" },
        },
        laneCacheByProject: {
          "remote:target:project-a": { lanes: [{ id: "lane-a", name: "Lane A" }], laneSnapshots: [] },
        },
      } as any);

      await useAppStore.getState().closeProject({ preserveRemoteViewState: true });

      const state = useAppStore.getState();
      // The stale-able snapshot still goes.
      expect(state.laneCacheByProject["remote:target:project-a"]).toBeUndefined();
      // But the open chat survives, so reconnecting lands where we left off.
      expect(state.workViewByProject["remote:target:project-a"]?.activeItemId).toBe("session-a");
    });

    it("wipes remote view state when the last tab is closed outright", async () => {
      const stateA = useAppStore.getState().getWorkViewState("remote:target:project-a");
      useAppStore.setState({
        openRemoteProjectTabs: [{ key: "remote:target:project-a" }],
        workViewByProject: {
          "remote:target:project-a": { ...stateA, openItemIds: ["session-a"] },
        },
      } as any);

      await useAppStore.getState().closeProject();

      expect(useAppStore.getState().workViewByProject["remote:target:project-a"]).toBeUndefined();
    });
  });
});

describe("machine-level top tabs", () => {
  it("reports a Browser or Music tab once when it joins the tab strip, not on every visit", () => {
    const capture = vi.fn(async (_payload: any) => undefined);
    (window as any).ade.analytics = { capture };
    useAppStore.setState({ browserTabOpen: false, musicTabOpen: false } as any);

    useAppStore.getState().setBrowserTabOpen(true);
    useAppStore.getState().setBrowserTabOpen(true);
    useAppStore.getState().setMusicTabOpen(true);
    useAppStore.getState().setBrowserTabOpen(false);
    useAppStore.getState().setBrowserTabOpen(true);

    expect(capture.mock.calls.map(([payload]: any[]) => [payload.properties.outcome, payload.dedupeKey])).toEqual([
      ["tab_browser", "home_tab_opened:tab_browser"],
      ["tab_music", "home_tab_opened:tab_music"],
      ["tab_browser", "home_tab_opened:tab_browser"],
    ]);
    expect(capture.mock.calls[0]![0]).toMatchObject({
      event: "ade_feature_used",
      properties: { feature: "home", action: "tab_opened", source: "renderer_route" },
      minimumIntervalMs: 24 * 60 * 60_000,
    });
    delete (window as any).ade.analytics;
  });
});

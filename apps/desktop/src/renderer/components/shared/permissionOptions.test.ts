import { describe, expect, it } from "vitest";
import { normalizePermissionModeForProfile, resolvePersistentIdentityGuardedPermissionMode, familyToPermissionKey } from "./permissionOptions";

describe("resolvePersistentIdentityGuardedPermissionMode", () => {
  it("returns 'default' for CLI-wrapped anthropic", () => {
    expect(resolvePersistentIdentityGuardedPermissionMode({ family: "anthropic", isCliWrapped: true })).toBe("default");
    // 'claude' normalizes to 'anthropic'
    expect(resolvePersistentIdentityGuardedPermissionMode({ family: "claude", isCliWrapped: true })).toBe("default");
  });

  it("returns 'edit' for non-CLI-wrapped or non-anthropic families", () => {
    expect(resolvePersistentIdentityGuardedPermissionMode({ family: "anthropic", isCliWrapped: false })).toBe("edit");
    expect(resolvePersistentIdentityGuardedPermissionMode({ family: "openai", isCliWrapped: true })).toBe("edit");
    expect(resolvePersistentIdentityGuardedPermissionMode({ family: "local", isCliWrapped: false })).toBe("edit");
  });
});

describe("normalizePermissionModeForProfile", () => {
  it("returns provided mode for non-persistent_identity profiles", () => {
    expect(normalizePermissionModeForProfile({ family: "anthropic", isCliWrapped: true, mode: "full-auto" })).toBe("full-auto");
    expect(normalizePermissionModeForProfile({ family: "anthropic", isCliWrapped: true, mode: "edit" })).toBe("edit");
  });

  it("defaults to 'plan' for non-persistent_identity without mode", () => {
    expect(normalizePermissionModeForProfile({ family: "anthropic", isCliWrapped: true })).toBe("plan");
  });

  it("returns 'full-auto' for persistent_identity when mode is full-auto", () => {
    expect(
      normalizePermissionModeForProfile({
        profile: "persistent_identity",
        family: "anthropic",
        isCliWrapped: true,
        mode: "full-auto",
      }),
    ).toBe("full-auto");
  });

  it("returns guarded mode for persistent_identity with non-full-auto mode", () => {
    expect(
      normalizePermissionModeForProfile({
        profile: "persistent_identity",
        family: "anthropic",
        isCliWrapped: true,
        mode: "plan",
      }),
    ).toBe("default"); // CLI-wrapped anthropic -> "default"
  });
});

describe("familyToPermissionKey", () => {
  it("maps CLI-wrapped anthropic to 'claude'", () => {
    expect(familyToPermissionKey("anthropic", true)).toBe("claude");
  });

  it("maps CLI-wrapped openai to 'codex'", () => {
    expect(familyToPermissionKey("openai", true)).toBe("codex");
  });

  it("maps CLI-wrapped factory models to 'droid'", () => {
    expect(familyToPermissionKey("factory", true)).toBe("droid");
  });

  it("maps cursor to 'cursor' for both the CLI and the SDK", () => {
    expect(familyToPermissionKey("cursor", true)).toBe("cursor");
    expect(familyToPermissionKey("cursor", false)).toBe("cursor");
  });

  it("maps everything else to 'opencode'", () => {
    expect(familyToPermissionKey("anthropic", false)).toBe("opencode");
    expect(familyToPermissionKey("openai", false)).toBe("opencode");
    expect(familyToPermissionKey("local", true)).toBe("opencode");
    expect(familyToPermissionKey("unknown", false)).toBe("opencode");
  });
});

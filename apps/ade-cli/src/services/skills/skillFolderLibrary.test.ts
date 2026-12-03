import fs from "node:fs/promises";
import fsSync from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { changeSkillFolder, listSkillFolders, skillFolderDetails } from "./skillFolderLibrary";

let root: string | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  if (root) await fs.rm(root, { recursive: true, force: true });
});

async function fixture() {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "skill-library-"));
  const home = path.join(root, "home");
  const project = path.join(root, "repo");
  const location = path.join(project, ".agents", "skills", "release-notes");
  await fs.mkdir(home);
  await fs.mkdir(location, { recursive: true });
  const text = "---\nname: release-notes\ndescription: Describe a release.\n---\nRead the changes.";
  await fs.writeFile(path.join(location, "SKILL.md"), text);
  await fs.mkdir(path.join(location, "work", "drafts"), { recursive: true });
  vi.spyOn(os, "homedir").mockReturnValue(home);
  vi.stubEnv("DAEX_HOME", home);
  vi.stubEnv("ADE_HOME", home);
  const library = await listSkillFolders(project);
  const entry = library.entries.find((row) => row.name === "release-notes")!;
  return { home, project, location, library, entry, text };
}

it("preserves a replacement at the original path when moving the reviewed skill to global", async () => {
  const { project, location, library, entry, text } = await fixture();
  const change = { id: entry.id, context: library.context, operation: "move" as const, destination: "global" as const };
  const review = await changeSkillFolder(project, change);
  await changeSkillFolder(project, change, review.digest, async (claimed) => {
    await fs.mkdir(location);
    await fs.writeFile(path.join(location, "SKILL.md"), "Replacement");
    await fs.rm(claimed, { recursive: true });
  });
  expect(await fs.readFile(path.join(location, "SKILL.md"), "utf8")).toBe("Replacement");
  expect(await fs.readFile(path.join(review.to!, "SKILL.md"), "utf8")).toBe(text);
  expect(await fs.readdir(path.join(review.to!, "work", "drafts"))).toEqual([]);
});

it("keeps the original and removes the new copy when Trash fails; the move can be retried", async () => {
  const { project, home, library, entry } = await fixture();
  const change = { id: entry.id, context: library.context, operation: "move" as const, destination: "global" as const };
  const review = await changeSkillFolder(project, change);
  await expect(changeSkillFolder(project, change, review.digest, async () => { throw Error("Trash unavailable"); })).rejects.toThrow("Trash unavailable");
  expect((await skillFolderDetails(project, library.context, entry.id)).description).toBe("Describe a release.");
  expect((await changeSkillFolder(project, change)).digest).toBe(review.digest);
  expect((await listSkillFolders(home)).project).toBeNull();
});

it("removes a partially written skill and permits retrying the reviewed copy", async () => {
  const { project, location, library, entry, text } = await fixture();
  const change = { id: entry.id, context: library.context, operation: "copy" as const, destination: "global" as const };
  const review = await changeSkillFolder(project, change);
  const newFolder = path.join(location, "new-folder");
  await fs.mkdir(newFolder);
  await expect(changeSkillFolder(project, change, review.digest)).rejects.toThrow("changed");
  await fs.rmdir(newFolder);
  vi.spyOn(fsSync, "writeFileSync").mockImplementationOnce((fd) => {
    if (typeof fd !== "number") throw Error("Expected an open destination file");
    fsSync.writeSync(fd, "partial");
    throw Error("Disk full");
  });
  await expect(changeSkillFolder(project, change, review.digest)).rejects.toThrow("Disk full");
  await changeSkillFolder(project, change, review.digest);
  expect(await fs.readFile(path.join(review.to!, "SKILL.md"), "utf8")).toBe(text);
  expect(await fs.readdir(path.join(review.to!, "work", "drafts"))).toEqual([]);
});

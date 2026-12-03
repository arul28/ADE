# GEMINI.md

Read `AGENTS.md` at the repo root first and follow it: it holds this project's
rules for every agent. This file repeats only the sections an agent most often
skips. Keep each copy the same as its `AGENTS.md` section.

## Finish the job

A report never ends with an "open" item that has no real reason. Before you
write "not checked", "left for later", "gap" or "next steps", do the item, or
name the one thing that stops you.

1. **An obvious yes is done, not asked.** A change that keeps behavior and
   makes it better, follows the rule the branch already set, closes a gap the
   task names, or fixes an edge case you found: do it in this branch. The
   owner would say yes, so asking or listing it wastes a round trip.
2. **Use the machines you have.** "Can't build iOS here" or "no browser on
   this computer" is not a blocker while `daex machines list` shows a Mac or
   a desktop. Run it there (see **Built for remote machines**).
3. **Try again before you give up.** A live check that failed once (a click
   that missed, a page that didn't load) gets another way in before it is
   called unverified.
4. **What may stay open, and how to say it.** Only what needs something you
   can't get: a release that hasn't shipped, a credential the owner holds, a
   product choice that really goes either way, real hardware nobody has. Say
   in one line what it waits on and who unblocks it. For a product choice,
   ask with `daex chat ask` instead of listing it.

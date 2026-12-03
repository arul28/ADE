-- The update track ('stable' or 'beta') each of the person's own computers
-- follows, from its heartbeat. Null from older builds and from DAEX Cloud
-- computers. While one is on Beta, the account's DAEX Cloud computers are too
-- (`accountOnBeta` in src/cloud/updates.ts).
-- Additive only: apply before the Worker that writes it.
alter table machines add column update_track text;

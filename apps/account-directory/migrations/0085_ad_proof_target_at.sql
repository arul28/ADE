-- Each proof's own window start (`src/cloud/adPrice.ts`, `countAdProof`): the
-- time its targets' `proof_at` (or `fm_proof_at`) was set to when it counted.
-- A message in a chat no computer saved yet holds only a short window, and a
-- new computer's first message counts from its create, so this is not always
-- `at`. A repeat of a counted proof sets its targets back to this time if a
-- request cut short never wrote them, and a Retry that removes a proof
-- recomputes the computer's window from the rows left. Null on a row from
-- before this column (read as `at`, or for an unsaved chat's `new:` row the
-- short window's start). Only adds: the live Worker writes and reads nothing here.
alter table cloud_ad_proofs add column target_at integer;

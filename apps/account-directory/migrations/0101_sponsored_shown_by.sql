-- Where a reply's kept card was shown (src/cloud/sponsoredTurns.ts
-- `markTurnShown`): the placement whose reply's-end ask drew it, so the card
-- shows once, on whichever surface reaches the reply first. '' on a row claimed
-- since this column: kept, shown nowhere yet, so another surface of the same
-- format may show it. Null on an older row or a timed or routed card's: only
-- its own placement ever shows it. Additive only: apply before the Worker
-- that reads it.
alter table cloud_sponsored_turns add column shown_by text;

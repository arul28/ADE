-- Pricing v3, where ads start on (the US outside California): an account that
-- never answered the ads notice. `ad_notice_shown_at`: when a reply's ad
-- request delivered the notice (`src/cloud/gravity.ts`, `handleAd`): from then
-- on, with no answer, ads are on and show. Not an answer: the consent row stays
-- as it was. `ad_first_proof_at`: the account's first counted proof (not a
-- Free Models one); before the notice is delivered, proofs count for 24 hours
-- from it (`src/cloud/adPrice.ts`, `adsOnHere`).
-- Only adds: the live Worker and older apps read nothing here.
alter table cloud_accounts add column ad_notice_shown_at integer;
alter table cloud_accounts add column ad_first_proof_at integer;

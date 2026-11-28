-- A launch's Mac that a cancel, a timeout or a Retry deleted while NoMac still
-- saved its drive (NoMac refuses the label's delete until the save ends): when
-- that delete was asked, and who asked and why (JSON), so the launch sweep
-- deletes the Mac and its drive once the save ends
-- (`deleteMacsAfterSave` in src/cloud/launches.ts). Only adds.
alter table cloud_computers add column mac_delete_after_save_at integer;
alter table cloud_computers add column mac_delete_after_save_json text;

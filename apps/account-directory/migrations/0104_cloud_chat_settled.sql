-- Account-backed settle timestamp for saved DAEX Cloud chats (ADE-325),
-- so resting or deleted-computer cloud chats can be settled and unsettled
-- across Desktop, Web, and iOS without waking a computer.
alter table cloud_chat_copies add column settled_at integer;

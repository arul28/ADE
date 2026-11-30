-- Which chat drove which cloud iPhone (src/cloud/phones.ts `linkPhoneChat`),
-- so `GET /cloud/phone?chat=` answers what a chat's phones used this period
-- (`CloudPhoneState.chatUse`) the same on every machine, and after a brain
-- restarts. A brain sends a pair once, the first time a chat's call drives a
-- phone; a phone of another account is never linked. `chat_id` is the chat
-- session's opaque id. The rows go with the account (`accountDeletion.ts`).
-- Additive only: apply before the Worker that reads it.
create table if not exists cloud_phone_chats (
  phone_id text not null,
  user_id text not null,
  chat_id text not null,
  created_at integer not null,
  primary key (phone_id, chat_id)
);

create index if not exists cloud_phone_chats_user_chat on cloud_phone_chats (user_id, chat_id);

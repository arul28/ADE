-- Hosted PR proof media uploaded as a fallback when a DAEX Cloud computer
-- only has the DAEX GitHub App token (GitHub refuses App tokens on `gh --attach`).
-- Public reads use the 128-bit random id in the R2 key (`pr-proof/<id>.<ext>`).
create table if not exists cloud_pr_proof (
  id text primary key,
  user_id text not null,
  r2_key text not null,
  content_type text not null,
  bytes integer not null,
  created_at integer not null
);

create index if not exists idx_cloud_pr_proof_user_created
  on cloud_pr_proof (user_id, created_at);

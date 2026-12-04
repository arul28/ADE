-- Where a vault item may be read: the person's choice of computers for one
-- sign-in, as JSON (`WhereScope`, apps/account-directory/src/whereScope.ts).
-- Null is every computer, as before this column. `where_at` is when it last
-- changed, so a computer that was off knows whether it has applied it.
alter table account_vault_items add column where_scope text;
alter table account_vault_items add column where_at text;

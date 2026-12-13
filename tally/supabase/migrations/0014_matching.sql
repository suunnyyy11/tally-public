-- Which kind of email backs a purchase. A bank or card alert proves the money moved; a shop's receipt names what
-- was bought. A purchase with a receipt but no alert is shown as "Unconfirmed: no payment alert".
-- Rows typed in by hand count as confirmed (has_alert true).
alter table public.transactions
  add column has_alert boolean not null default true,
  add column has_receipt boolean not null default false;

-- ATM withdrawals: money left the account as cash. Shown as "Cash out", never counted as spending.
alter table public.transactions drop constraint transactions_kind_check;
alter table public.transactions add constraint transactions_kind_check
  check (kind in ('spend', 'income', 'transfer', 'refund', 'cashback', 'cash_out'));

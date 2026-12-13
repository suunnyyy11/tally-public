-- Why Tally flagged a transaction "not sure", in plain words; several reasons are joined with "; ".
-- Kept after the user confirms, so the rules that flag too often can be found and fixed.
alter table public.transactions add column check_reason text check (char_length(check_reason) <= 500);

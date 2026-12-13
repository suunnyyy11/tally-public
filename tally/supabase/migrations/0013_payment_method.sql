-- How each payment was made, as the alert or receipt says it ("HDFC credit card ••1234", "Axis A/c ••4321 (UPI)").
alter table public.transactions add column payment_method text check (char_length(payment_method) <= 80);

set local lock_timeout = '5s';

-- S20b: the one-subject CHECK re-added `not valid` in 20261209145146 (eighth subject), validated here in
-- its own transaction, as every earlier subject was (db review M1).
alter table public.notifications validate constraint notifications_one_subject;

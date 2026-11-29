alter table desk_settings add column if not exists min_sl_pct double precision not null default 0;
alter table desk_settings add column if not exists min_tp_pct double precision not null default 0;

alter table limit_orders add column if not exists tp1 double precision;
alter table limit_orders add column if not exists tp1_frac double precision;
alter table limit_orders add column if not exists be_offset_r double precision;
alter table limit_orders add column if not exists max_hold_bars integer;
alter table limit_orders add column if not exists cancel_on_tp integer not null default 0;
alter table limit_orders add column if not exists front_run_r double precision;
alter table limit_orders add column if not exists open_gap_guard integer not null default 0;
alter table limit_orders add column if not exists replace_every_bar integer not null default 0;

drop index if exists limit_orders_dedupe_idx;
create unique index if not exists limit_orders_dedupe_idx
  on limit_orders (symbol, timeframe, indicator, side, armed_bar_time);

alter table positions add column if not exists tp1 double precision;
alter table positions add column if not exists tp1_frac double precision;
alter table positions add column if not exists be_at_r double precision;
alter table positions add column if not exists be_offset_r double precision;
alter table positions add column if not exists max_hold_bars integer;
alter table positions add column if not exists tp1_hit integer not null default 0;
alter table positions add column if not exists orig_qty double precision;
alter table positions add column if not exists realized_tp1_pnl double precision not null default 0;
alter table positions add column if not exists realized_tp1_fees double precision not null default 0;

update desk_settings
set entry_mode = 'limit',
    entry_phase_mode = 'both',
    limit_ttl_bars = 0,
    min_sl_pct = 0,
    min_tp_pct = 0
where id = 1;

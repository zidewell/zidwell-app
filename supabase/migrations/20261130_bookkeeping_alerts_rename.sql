-- Rename the first-pass bookkeeping tables to the admin_bookkeeping_* names.
-- Safe to run on a fresh database (old tables do not exist) or on a database
-- where the original migration already created the old names.
--
-- If a new table was created by the updated migration and is still empty, it
-- is dropped so the old table (with any real rows) keeps its data.

do $$
declare
  new_table text;
  row_count integer;
begin
  -- Queue first: it has the foreign key to the exceptions table.
  if to_regclass('public.bookkeeping_alert_queue') is not null then
    new_table := 'public.admin_bookkeeping_alert_queue';

    if to_regclass(new_table) is null then
      alter table public.bookkeeping_alert_queue
        rename to admin_bookkeeping_alert_queue;
    else
      execute format('select count(*) from %s', new_table) into row_count;
      if row_count = 0 then
        drop table public.admin_bookkeeping_alert_queue;
        alter table public.bookkeeping_alert_queue
          rename to admin_bookkeeping_alert_queue;
      else
        raise notice 'Skipped rename: public.admin_bookkeeping_alert_queue already has data';
      end if;
    end if;
  end if;

  if to_regclass('public.bookkeeping_exceptions') is not null then
    new_table := 'public.admin_bookkeeping_exceptions';

    if to_regclass(new_table) is null then
      alter table public.bookkeeping_exceptions
        rename to admin_bookkeeping_exceptions;
    else
      execute format('select count(*) from %s', new_table) into row_count;
      if row_count = 0 then
        drop table public.admin_bookkeeping_exceptions;
        alter table public.bookkeeping_exceptions
          rename to admin_bookkeeping_exceptions;
      else
        raise notice 'Skipped rename: public.admin_bookkeeping_exceptions already has data';
      end if;
    end if;
  end if;

  if to_regclass('public.bookkeeping_alert_recipients') is not null then
    new_table := 'public.admin_bookkeeping_recipients';

    if to_regclass(new_table) is null then
      alter table public.bookkeeping_alert_recipients
        rename to admin_bookkeeping_recipients;
    else
      execute format('select count(*) from %s', new_table) into row_count;
      if row_count = 0 then
        drop table public.admin_bookkeeping_recipients;
        alter table public.bookkeeping_alert_recipients
          rename to admin_bookkeeping_recipients;
      else
        raise notice 'Skipped rename: public.admin_bookkeeping_recipients already has data';
      end if;
    end if;
  end if;

  -- Keep index names aligned with the renamed tables.
  if to_regclass('public.bookkeeping_exceptions_dedupe_idx') is not null
     and to_regclass('public.admin_bookkeeping_exceptions_dedupe_idx') is null then
    alter index public.bookkeeping_exceptions_dedupe_idx
      rename to admin_bookkeeping_exceptions_dedupe_idx;
  end if;

  if to_regclass('public.bookkeeping_exceptions_status_created_idx') is not null
     and to_regclass('public.admin_bookkeeping_exceptions_status_created_idx') is null then
    alter index public.bookkeeping_exceptions_status_created_idx
      rename to admin_bookkeeping_exceptions_status_created_idx;
  end if;

  if to_regclass('public.bookkeeping_alert_queue_status_created_idx') is not null
     and to_regclass('public.admin_bookkeeping_alert_queue_status_created_idx') is null then
    alter index public.bookkeeping_alert_queue_status_created_idx
      rename to admin_bookkeeping_alert_queue_status_created_idx;
  end if;
end $$;

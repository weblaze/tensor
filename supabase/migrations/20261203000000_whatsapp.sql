-- WhatsApp Cloud API replaces Telegram.
-- A person's WhatsApp id is their number in international form without "+" (what Meta calls wa_id).
alter table people add column if not exists whatsapp_id text;
create unique index if not exists people_whatsapp_id_key on people (whatsapp_id) where whatsapp_id is not null;
-- When they last wrote to Tensor: WhatsApp only lets Tensor message them for 24 hours after that.
alter table people add column if not exists whatsapp_last_in timestamptz;
-- WhatsApp message ids, used to skip webhook retries.
alter table updates add column if not exists whatsapp_message_id text;
create index if not exists updates_whatsapp_message_idx on updates (person_id, whatsapp_message_id) where whatsapp_message_id is not null;
alter table notifications alter column channel set default 'whatsapp';

-- Telegram is gone. The sample-data reset functions still wrote Telegram links (and the old staff
-- names); demo data now lives only in the app's local fixture mode, so they go too.
drop function if exists reseed_demo();
drop function if exists reseed_demo_unguarded();
drop function if exists reseed_demo_base();
alter table people drop column if exists telegram_chat_id;
alter table updates drop column if exists telegram_message_id;

create or replace function reset_to_production() returns void
language plpgsql
security invoker
set search_path = public
as $$
begin
  truncate notifications, decisions, updates, materials, tasks, login_attempts restart identity;
  update people set current_project_id = null;
  delete from projects;

  delete from people where role = 'doctor' and is_demo;
  update people set
    phone = case when is_demo then null else phone end,
    is_demo = false,
    whatsapp_id = null,
    whatsapp_last_in = null,
    link_code = upper(substr(encode(extensions.gen_random_bytes(4), 'hex'), 1, 6));

  insert into app_settings (key, value) values
    ('demo_mode', '{"enabled": false}'),
    ('autopilot', '{"enabled": false, "min_confidence": 0.9}')
  on conflict (key) do update set value = excluded.value;
end;
$$;
revoke all on function reset_to_production() from public, anon, authenticated;

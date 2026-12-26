begin;
-- A separate budget per valid invitation limits directory probing, independent of test uses.
create table pilot.lookup_budget (
  invite_hash text primary key,
  window_start timestamptz not null,
  attempts integer not null
);
alter table pilot.lookup_budget enable row level security;
revoke all on pilot.lookup_budget from public, anon, authenticated;
grant select, insert, update, delete on pilot.lookup_budget to service_role;

create function public.pilot_room_preflight(invite_hash text)
returns text language plpgsql set search_path to '' as $$
declare
  n integer;
  minute_start timestamptz := date_trunc('minute', clock_timestamp());
begin
  if not exists (select 1 from pilot.invites
    where hash = invite_hash and expires_at > clock_timestamp()
      and (purpose = 'zoom' or remaining > 0)) then
    return 'invite_invalid';
  end if;
  delete from pilot.lookup_budget where window_start < minute_start - interval '1 hour';
  insert into pilot.lookup_budget as budget values (invite_hash, minute_start, 1)
    on conflict on constraint lookup_budget_pkey do update set
      attempts = case when budget.window_start < minute_start then 1
                      else least(budget.attempts + 1, 61) end,
      window_start = greatest(budget.window_start, minute_start)
    returning attempts into n;
  return case when n > 60 then 'limited' else 'valid' end;
end $$;

CREATE FUNCTION public.pilot_room_entry_v3(invite_hash text, username_input text, receipt_id uuid, member_part text, member_region text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  invite_purpose text;
  invite_audience text;
  stage text;
  link text;
  instrument_code text;
  part_code text;
begin
  if username_input is null or username_input !~ '^[a-z0-9._]{1,30}$' then
    return jsonb_build_object('stage','invalid');
  end if;
  if member_region is null then raise exception 'Invalid member context'; end if;
  select purpose,audience into invite_purpose,invite_audience
    from pilot.invites where hash=invite_hash and expires_at>clock_timestamp() and purpose='zoom';
  if not found then
    update pilot.invites set remaining=remaining-1
      where hash=invite_hash and expires_at>clock_timestamp() and remaining>0 and purpose<>'zoom'
      returning purpose,audience into invite_purpose,invite_audience;
  end if;
  if not found then return jsonb_build_object('stage','invite_invalid'); end if;
  stage := case
    when member_part is null then 'missing'
    when invite_audience='clarinet' and member_part not like 'クラリネット%' then 'wrong_part'
    when invite_audience like 'part:%' and (member_part='' or member_part<>substring(invite_audience from 6)) then 'wrong_part'
    when invite_audience like 'region:%' and (member_region='' or member_region<>substring(invite_audience from 8)) then 'wrong_region'
    when invite_audience not in ('all','clarinet') and invite_audience not like 'part:%'
      and invite_audience not like 'region:%' then 'invalid'
    when invite_audience is null then 'invalid'
    else 'reached'
  end;
  if stage='reached' and invite_purpose='zoom' then
    select join_url into link from pilot.zoom_room where id;
    select case when count(*) = 1 then min(mapping.code) end,
           case when count(*) = 1 then min(parts.code) end
      into instrument_code, part_code
    from (select member_part as main_part) as roster
    left join (values
      ('フルート', 'flute'),
      ('ピッコロ', 'piccolo'),
      ('オーボエ', 'oboe'),
      ('ファゴット', 'bassoon'),
      ('クラリネット', 'clarinet'),
      ('バスクラリネット', 'bass_clarinet'),
      ('ソプラノサックス', 'soprano_sax'),
      ('アルトサックス', 'alto_sax'),
      ('テナーサックス', 'tenor_sax'),
      ('バリトンサックス', 'baritone_sax'),
      ('サックス', 'sax'),
      ('トランペット', 'trumpet'),
      ('ホルン', 'horn'),
      ('トロンボーン', 'trombone'),
      ('ユーフォニアム', 'euphonium'),
      ('チューバ', 'tuba'),
      ('コントラバス', 'contrabass'),
      ('パーカッション', 'percussion')
    ) as mapping(label, code) on mapping.label = btrim(roster.main_part)
    left join (values
      ('フルート・ピッコロ', 'flute'),
      ('クラリネット（B♭・Es・アルト・バス・コントラバス）', 'clarinet'),
      ('トランペット・コルネット', 'trumpet'),
      ('サックス（S/A/T/B）', 'sax')
    ) as parts(label, code) on parts.label = btrim(roster.main_part)
    where nullif(link, '') is not null;
  end if;
  insert into pilot.receipts(receipt,stage) values(receipt_id,stage);
  return jsonb_strip_nulls(jsonb_build_object('stage',stage,'join_url',link,
    'instrument_code',instrument_code,'part_code',part_code));
end $function$;
revoke all on function public.pilot_room_preflight(text) from public, anon, authenticated;
revoke all on function public.pilot_room_entry_v3(text,text,uuid,text,text) from public, anon, authenticated;
grant execute on function public.pilot_room_preflight(text) to service_role;
grant execute on function public.pilot_room_entry_v3(text,text,uuid,text,text) to service_role;
notify pgrst, 'reload schema';
commit;

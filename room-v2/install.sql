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

CREATE FUNCTION public.pilot_room_entry_v3(invite_hash text, username_input text, receipt_id uuid, member_part text, member_region text, member_prefecture text)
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
  if member_region is null or member_prefecture is null then raise exception 'Invalid member context'; end if;
  select purpose,audience into invite_purpose,invite_audience
    from pilot.invites where hash=invite_hash and expires_at>clock_timestamp() and purpose='zoom';
  if not found then
    update pilot.invites set remaining=remaining-1
      where hash=invite_hash and expires_at>clock_timestamp() and remaining>0 and purpose<>'zoom'
      returning purpose,audience into invite_purpose,invite_audience;
  end if;
  if not found then return jsonb_build_object('stage','invite_invalid'); end if;
  -- Existing region keys retain the area selected in the original administrator UI.
  invite_audience := case invite_audience
    when 'region:hokkaido' then 'region:area:北海道'
    when 'region:tohoku' then 'region:area:東北'
    when 'region:kanto' then 'region:area:関東'
    when 'region:chubu' then 'region:area:中部'
    when 'region:kinki' then 'region:area:近畿'
    when 'region:chugoku' then 'region:area:中国'
    when 'region:shikoku' then 'region:area:四国'
    when 'region:kyushu_okinawa' then 'region:area:九州・沖縄'
    else invite_audience end;
  stage := case
    when member_part is null then 'missing'
    when invite_audience='clarinet' and member_part not like 'クラリネット%' then 'wrong_part'
    when invite_audience like 'part:%' and (member_part='' or member_part<>substring(invite_audience from 6)) then 'wrong_part'
    when invite_audience like 'region:pref:%' then
      case when member_prefecture <> '' and invite_audience = 'region:pref:' || member_prefecture
        then 'reached' else 'wrong_region' end
    when invite_audience = 'region:area:東海' then
      case when member_region = '東海' or member_prefecture in ('静岡','愛知','岐阜','三重')
        then 'reached' else 'wrong_region' end
    when invite_audience like 'region:%' then
      case when member_region <> '' and invite_audience = 'region:area:' || member_region
        then 'reached' else 'wrong_region' end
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
revoke all on function public.pilot_room_entry_v3(text,text,uuid,text,text,text) from public, anon, authenticated;
grant execute on function public.pilot_room_preflight(text) to service_role;
grant execute on function public.pilot_room_entry_v3(text,text,uuid,text,text,text) to service_role;
notify pgrst, 'reload schema';
commit;

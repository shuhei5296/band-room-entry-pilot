begin;
CREATE OR REPLACE FUNCTION public.pilot_issue_invite(operator_hash text, invite_hash text, audience_input text, hours_input integer)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  if not exists (select 1 from pilot.operator where hash=operator_hash) then return false; end if;
  if hours_input is null or hours_input not in (1,6,24) or audience_input is null
     or audience_input not in (
       'all','clarinet',
       'part:オーボエ','part:カラーガード','part:クラリネット（B♭・Es・アルト・バス・コントラバス）','part:コントラバス・ベース','part:サックス（S/A/T/B）','part:その他','part:チューバ','part:トランペット・コルネット','part:トロンボーン','part:パーカッション','part:ピアノ','part:ファゴット','part:フルート・ピッコロ','part:ホルン','part:ユーフォニアム','part:観客・応援','part:指揮',
       'region:hokkaido','region:tohoku','region:kanto','region:chubu','region:kinki','region:chugoku','region:shikoku','region:kyushu_okinawa',
       'region:area:北海道','region:area:東北','region:area:関東','region:area:中部','region:area:東海','region:area:近畿','region:area:中国','region:area:四国','region:area:九州・沖縄',
       'region:pref:北海道','region:pref:青森','region:pref:岩手','region:pref:宮城','region:pref:秋田','region:pref:山形','region:pref:福島','region:pref:茨城','region:pref:栃木','region:pref:群馬','region:pref:埼玉','region:pref:千葉','region:pref:東京','region:pref:神奈川','region:pref:新潟','region:pref:富山','region:pref:石川','region:pref:福井','region:pref:山梨','region:pref:長野','region:pref:岐阜','region:pref:静岡','region:pref:愛知','region:pref:三重','region:pref:滋賀','region:pref:京都','region:pref:大阪','region:pref:兵庫','region:pref:奈良','region:pref:和歌山','region:pref:鳥取','region:pref:島根','region:pref:岡山','region:pref:広島','region:pref:山口','region:pref:徳島','region:pref:香川','region:pref:愛媛','region:pref:高知','region:pref:福岡','region:pref:佐賀','region:pref:長崎','region:pref:熊本','region:pref:大分','region:pref:宮崎','region:pref:鹿児島','region:pref:沖縄'
     ) then return false; end if;
  insert into pilot.invites(hash,expires_at,remaining,purpose,audience)
    values(invite_hash,now()+make_interval(hours=>hours_input),5,'zoom',audience_input);
  return true;
end $function$;
revoke all on function public.pilot_issue_invite(text,text,text,integer) from public, anon, authenticated;
grant execute on function public.pilot_issue_invite(text,text,text,integer) to service_role;
commit;

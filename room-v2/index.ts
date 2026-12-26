const rosterUrl = 'https://api.github.com/repos/shuhei5296/threads-band-roster-sync/contents/roster/members.csv?ref=main';
const unavailable = '現在、名簿を確認できません。時間をおいて再度お試しください';
const usernamePattern = /^[a-z0-9._]{1,30}$/;
const normalize = (value: string) => value.replace(/[Ａ-Ｚａ-ｚ０-９＠．＿]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .trim().replace(/^@/, '').replace(/[A-Z]/g, ch => ch.toLowerCase());
const areas = new Set(['北海道','東北','関東','中部','東海','近畿','中国','四国','九州・沖縄']);
const prefectures = new Set(['北海道','青森','岩手','宮城','秋田','山形','福島','茨城','栃木','群馬','埼玉','千葉','東京','神奈川','新潟','富山','石川','福井','山梨','長野','岐阜','静岡','愛知','三重','滋賀','京都','大阪','兵庫','奈良','和歌山','鳥取','島根','岡山','広島','山口','徳島','香川','愛媛','高知','福岡','佐賀','長崎','熊本','大分','宮崎','鹿児島','沖縄']);

// Strict CSV state machine. A closing quote must be followed by a delimiter or EOF.
function parseRoster(csv: string, username: string) {
  const seen = new Set<string>();
  let member: {part: string; prefecture: string; area: string} | undefined;
  let field = '', row: string[] = [], state = 'start', header = false;
  function finishRow() {
    row.push(field);
    if (row.length !== 7) throw Error();
    if (!header) {
      if (row.join(',') !== 'username,main_part,status,needs_confirmation,region,region_normalized,region_area') throw Error();
      header = true;
    } else {
      const id = normalize(row[0]);
      if (!usernamePattern.test(id) || seen.has(id) || !row[1].trim() || row[0].includes('@')) throw Error();
      seen.add(id);
      const [prefecture, area] = row.slice(5);
      if ((prefecture && !prefectures.has(prefecture)) || (area && !areas.has(area)) ||
          (!row[4] && (prefecture || area)) || (prefecture && !area)) throw Error();
      if (id === username) member = {part: row[1], prefecture, area};
    }
    field = '';
    row = [];
    state = 'start';
  }
  for (let i = 0; i < csv.length; i++) {
    const ch = csv[i];
    if (ch === '\0') throw Error();
    if (state === 'quoted') {
      if (ch !== '"') field += ch;
      else if (csv[i + 1] === '"') { field += '"'; i++; }
      else state = 'closed';
    } else if (ch === ',' || ch === '\r' || ch === '\n') {
      if (ch === ',') { row.push(field); field = ''; state = 'start'; }
      else {
        if (ch === '\r' && csv[i + 1] === '\n') i++;
        finishRow();
      }
    } else if (ch === '"' && state === 'start') state = 'quoted';
    else {
      if (ch === '"' || state === 'closed') throw Error();
      field += ch;
      state = 'plain';
    }
  }
  if (state === 'quoted') throw Error();
  if (state !== 'start' || row.length) finishRow();
  if (!header || !seen.size) throw Error();
  return member;
}

async function lookup(username: string) {
  const token = Deno.env.get('GITHUB_ROSTER_TOKEN');
  if (!token) throw Error();
  const response = await fetch(rosterUrl, {
    headers: {Accept: 'application/vnd.github.raw+json', Authorization: 'Bearer ' + token},
    redirect: 'error', signal: AbortSignal.timeout(5000),
  });
  if (response.status !== 200 || !response.body) throw Error();
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', {fatal: true});
  let csv = '', size = 0;
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 1048576) { await reader.cancel(); throw Error(); }
    csv += decoder.decode(value, {stream:true});
  }
  return parseRoster(csv + decoder.decode(), username);
}

const origin = 'https://shuhei5296.github.io';
Deno.serve(async (req) => {
  const requestOrigin = req.headers.get('origin');
  const headers = new Headers({'Content-Type':'application/json','Cache-Control':'no-store','Vary':'Origin'});
  if (requestOrigin === origin) headers.set('Access-Control-Allow-Origin', origin);
  const send = (status: number, body: unknown) => new Response(JSON.stringify(body), {status, headers});
  if (requestOrigin && requestOrigin !== origin) return send(403,{error:'接続先を確認してください'});
  if(req.method==='OPTIONS' && requestOrigin===origin) {
    headers.set('Access-Control-Allow-Methods','POST');
    headers.set('Access-Control-Allow-Headers','Content-Type');
    return new Response(null,{status:204,headers});
  }
  if(req.method!=='POST' || !req.headers.get('content-type')?.startsWith('application/json')) return send(405,{error:'操作できません'});
  const reader = req.body?.getReader();
  if(!reader) return send(400,{error:'入力を確認してください'});
  let data = '';
  let bytes = 0;
  const decoder = new TextDecoder();
  try {
    for(;;) {
      const {done,value}=await reader.read();
      if(done) break;
      bytes+=value.byteLength;
      if(bytes>1024) { await reader.cancel(); return send(413,{error:'入力が長すぎます'}); }
      data+=decoder.decode(value,{stream:true});
    }
    const body=JSON.parse(data+decoder.decode());
    const invite = typeof body.invite==='string' ? body.invite.normalize('NFKC').toLowerCase().replace(/[\s-]+/g,'') : '';
    if(!/^(?:[a-f0-9]{16}|[a-f0-9]{36})$/.test(invite)) return send(400,{error:'招待キーの文字数か形式が違います。入力欄を空にして、新しいキーを入力してください。'});
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(invite))), b=>b.toString(16).padStart(2,'0')).join('');
    const username = typeof body.username==='string' ? normalize(body.username) : '';
    if (!usernamePattern.test(username)) return send(400,{error:'Threadsユーザー名の入力形式を確認してください'});
    const reference=crypto.randomUUID();
    const secret=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    const api=Deno.env.get('SUPABASE_URL');
    if(!secret || !api) return send(503,{error:'検証先に接続できません'});
    const rpc = async (name: string, params: object) => {
      const response = await fetch(api+'/rest/v1/rpc/'+name, {
        method:'POST', headers:{apikey:secret,Authorization:'Bearer '+secret,'Content-Type':'application/json'},
        body:JSON.stringify(params), redirect:'error', signal:AbortSignal.timeout(5000)
      });
      if (!response.ok) throw Error();
      return response.json();
    };
    const invalidInvite = () => send(403,{error:'この招待キーは見つからないか、有効期限・利用回数を超えています。'});
    let valid;
    try { valid = await rpc('pilot_room_preflight',{invite_hash:hash}); }
    catch { return send(503,{error:'検証先に接続できません'}); }
    if (valid === 'invite_invalid') return invalidInvite();
    if (valid === 'limited') return send(429,{error:'確認が集中しています。時間をおいて再度お試しください'});
    if (valid !== 'valid') return send(503,{error:'検証先に接続できません'});
    let member;
    try { member = await lookup(username); }
    catch { return send(503,{error:unavailable}); }
    let result;
    try {
      result = await rpc('pilot_room_entry_v3',{
        invite_hash:hash, username_input:username, receipt_id:reference,
        member_part:member?.part ?? null, member_region:member?.area ?? '', member_prefecture:member?.prefecture ?? ''
      });
    } catch { return send(503,{error:'検証先に接続できません'}); }
    const {stage,join_url,instrument_code,part_code}=result;
    if(stage==='invite_invalid') return invalidInvite();
    if(stage==='reached' && typeof join_url==='string') {
      const code = typeof part_code==='string' ? {part_code}
        : typeof instrument_code==='string' ? {instrument_code} : {};
      return send(200,{stage,reference,join_url,...code});
    }
    return send(200,{stage,reference});
  } catch { return send(400,{error:'入力を確認してください'}); }
});

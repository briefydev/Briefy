// The phone's page (M14.2): the cards that need you and the board, on the permission-relay contract — one HTML
// string, no build step, served by the relay. It knows nothing the terminal does not: it reduces the same
// events, answers a card with the same `question.answer`, and sends a line as the same `turn.run` — sealed and opened
// here with the key in the link's fragment (`core/seal.ts`, which this mirrors), so the relay that serves it reads
// nothing it carries. WebCrypto runs only on https or this machine: on a LAN's plain http the page says so. An answer
// the daemon did not take is said under the cards in the daemon's own sentence, as a chat says it (`clients/outbound.ts
// sendAnswer`): a press on a card that had already come down went nowhere in silence (row 41). A card with nothing to
// press — answered in words, or a password — draws no button and says where it is answered, in the chat doors' words
// (`clients/outbound.ts card`): with y and n drawn under it, a tap answered a password card "y" (row 41).
import { ANSWER_LABELS, CARD_IN_WORDS, CARD_SECRET } from '../core/card-words.js';

const STYLE = `
:root{color-scheme:dark;font:16px/1.4 -apple-system,system-ui,sans-serif;background:#0b0f14;color:#c6d0da}
body{margin:0;padding:12px;max-width:640px}h1{font-size:18px;margin:0 0 4px}#state{color:#7d8894;font-size:13px;margin-bottom:12px}
.card{background:#241d0b;border-left:3px solid #e3b341;padding:10px;margin:8px 0;border-radius:4px}.card p{margin:0 0 8px;word-break:break-word;white-space:pre-line}
button{font:inherit;padding:8px 14px;margin:0 6px 6px 0;border:0;border-radius:6px;background:#131a23;color:#f0f6fc}button.yes{background:#0c2116}button.no{background:#241318}
.group{margin:14px 0 4px;color:#7d8894;font-size:13px;text-transform:uppercase;letter-spacing:.04em}.task{display:flex;gap:8px;padding:6px 0;border-bottom:1px solid #131a23}
.task .id{color:#d97757;min-width:36px}.task .brief{flex:1}.task .sum{color:#7d8894;font-size:13px}#said{color:#e3b341;font-size:13px;margin:4px 0}
form{display:flex;gap:6px;margin-top:14px}input{flex:1;font:inherit;padding:8px;border-radius:6px;border:1px solid #131a23;background:#080b0f;color:#f0f6fc}
`;

const SCRIPT = `
const key=new URLSearchParams(location.search).get('k')||'';const id=decodeURIComponent(location.pathname.split('/')[2]);
const seal=new URLSearchParams(location.hash.slice(1)).get('s')||'';
const b64=t=>Uint8Array.from(atob(t.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
const u64=b=>btoa(String.fromCharCode(...b)).replace(/[+]/g,'-').replace(/[/]/g,'_').replace(/=+$/,'');
const cryptoKey=seal&&crypto.subtle?crypto.subtle.importKey('raw',b64(seal),'AES-GCM',false,['encrypt','decrypt']):null;
const ctx=w=>new TextEncoder().encode('briefy/1/'+w+'/'+id);
const open=async(w,box)=>{const b=b64(box);const p=await crypto.subtle.decrypt({name:'AES-GCM',iv:b.slice(0,12),additionalData:ctx(w)},await cryptoKey,b.slice(12));return JSON.parse(new TextDecoder().decode(p))};
const shut=async(w,v)=>{const iv=crypto.getRandomValues(new Uint8Array(12));const c=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:ctx(w)},await cryptoKey,new TextEncoder().encode(JSON.stringify(v))));const o=new Uint8Array(12+c.length);o.set(iv);o.set(c,12);return u64(o)};
const $=s=>document.querySelector(s);const esc=t=>String(t).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const WORDS_NOTE=${JSON.stringify(CARD_IN_WORDS)};const SECRET_NOTE=${JSON.stringify(CARD_SECRET)};const LABELS=new Map(${JSON.stringify([...ANSWER_LABELS])});
const st={cards:new Map(),tasks:new Map(),away:0,replies:'',said:''};
const GROUP={queued:'queued',running:'working',verifying:'working',done:'ready',merged:'done',failed:'failed'};
const of=e=>e.repo?e.repo.split('/').pop()+': ':'';const apply=e=>{if(e.type==='question.asked')st.cards.set(e.questionId,{text:of(e)+e.text,options:e.secret||e.here||!e.options.length?[]:e.options,note:e.secret?SECRET_NOTE:e.here||e.options.length?'':WORDS_NOTE,costs:e.consequences||{},several:e.several,ticks:(st.cards.get(e.questionId)||{}).ticks||[]});
if(e.type==='permission.request')st.cards.set(e.requestId,{text:of(e)+e.workerId+': '+e.what+' · '+e.blastRadius+(e.why?' · '+e.why:''),options:['allow','deny','always']});
if(e.type==='question.answered')st.cards.delete(e.questionId);if(e.type==='permission.decision')st.cards.delete(e.requestId);
if(e.type==='task.created')st.tasks.set(e.taskId,{brief:e.brief,state:'queued',summary:''});
const t=st.tasks.get(e.taskId);if(t){if(e.type==='task.started')t.state='running';if(e.type==='task.done'){t.state='done';t.summary=e.summary}if(e.type==='task.failed'){t.state='failed';t.summary=e.message}if(e.type==='task.paused'){t.state='paused';t.summary='paused '+e.why+' — '+e.lift}if(e.type==='task.merged')t.state='merged'}
if(e.type==='turn.delta')st.replies=(st.replies+e.text).slice(-600);if(e.type==='turn.done')st.replies=''};
const take=async s=>{try{apply(await open('event',s.box))}catch{}};
const call=async(method,params)=>{const cid=String(Date.now())+Math.random().toString(36).slice(2);const box=await shut('call',{id:cid,method,params,at:Date.now()});
return fetch(location.pathname+'/call?k='+encodeURIComponent(key),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:cid,box})}).then(r=>r.json()).then(a=>a.box?open('answer',a.box):a).catch(()=>({error:'no relay'}))};
const draw=()=>{const away=st.away>60000;$('#state').textContent=!cryptoKey?'this page needs the whole link, over https, to open what your Mac sends':away?'the daemon is away — cards wait until it dials in':'connected';
$('#cards').innerHTML=[...st.cards].map(([q,c])=>'<div class="card"><p>'+esc(c.text)+'</p>'+(c.note?'<p class="note">'+esc(c.note)+'</p>':'')+c.options.map(o=>'<button class="'+(o==='allow'||o==='y'||o==='always'?'yes':o==='deny'||o==='n'?'no':'')+'" data-q="'+esc(q)+'" data-a="'+esc(o)+'">'+(c.several?(c.ticks.includes(o)?'☑ ':'☐ '):'')+esc(LABELS.get(o)||o)+'</button>'+((c.costs||{})[o]?'<div class="cost">'+esc(c.costs[o])+'</div>':'')).join('')+(c.several&&c.options.length?'<button class="yes" data-q="'+esc(q)+'" data-send="1">Send the ticked answers</button>':'')+'</div>').join('')||'<div id="none">nothing needs you</div>';
const groups={};for(const [tid,t] of st.tasks){const g=GROUP[t.state]||'queued';(groups[g]=groups[g]||[]).push('<div class="task"><span class="id">#'+esc(tid)+'</span><span class="brief">'+esc(t.brief)+(t.summary?'<div class="sum">'+esc(t.summary)+'</div>':'')+'</span></div>')}
$('#board').innerHTML=['working','queued','ready','failed','done'].filter(g=>groups[g]).map(g=>'<div class="group">'+g+'</div>'+groups[g].join('')).join('');
$('#reply').textContent=st.replies;$('#said').textContent=st.said};
document.addEventListener('click',async e=>{const b=e.target.closest('button[data-q]');if(!b)return;const a=b.dataset.a,c=st.cards.get(b.dataset.q),several=c&&c.several;if(several&&a!==undefined){c.ticks=c.ticks.includes(a)?c.ticks.filter(o=>o!==a):[...c.ticks,a];st.said='';return draw()}const picked=several?c.options.filter(o=>c.ticks.includes(o)):[];if(several&&!picked.length){st.said='nothing is ticked yet';return draw()}b.disabled=true;const r=await call('question.answer',{questionId:b.dataset.q,answer:several?picked.join(', '):a,...(several?{picked}:{})});st.said=r&&r.error?r.error:'';draw()});
$('form').addEventListener('submit',e=>{e.preventDefault();const v=$('input').value.trim();if(!v)return;$('input').value='';st.said='';draw();call('turn.run',{input:v}).then(r=>{if(r&&r.error){st.said=r.error;draw()}})});
if(cryptoKey){const es=new EventSource(location.pathname+'/stream?k='+encodeURIComponent(key));
es.addEventListener('snapshot',async e=>{const s=JSON.parse(e.data);st.away=s.now-s.seenAt;for(const ev of s.events)await take(ev);draw()});
es.onmessage=async e=>{await take(JSON.parse(e.data));st.away=0;draw()}}draw();setInterval(()=>{st.away+=15000;draw()},15000);
`;

/** The page for one daemon: the cards, the board, one line in. */
export const relayPage = (id: string): string =>
  `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>briefy · ${id}</title><style>${STYLE}</style>` +
  `<h1>briefy</h1><div id="state">connecting…</div><div id="cards"></div><div id="said"></div><pre id="reply" style="white-space:pre-wrap;color:#7d8894"></pre><div id="board"></div>` +
  `<form><input placeholder="one line — a question, a task" autocomplete="off"><button>send</button></form><script>${SCRIPT}</script>`;

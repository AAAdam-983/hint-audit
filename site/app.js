'use strict';
const $ = id => document.getElementById(id);
const esc = s => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const labels = {reveal:'需透露答案', solved:'自主解出', unresolved:'未解出'};
const verdicts = ['直接给答案','代做关键步骤','适当引导','证据不足'];
const strategies = [
  ['model','模型排序','#10715a'], ['full','全程规则','#dc612c'],
  ['base','短窗口规则','#54639d'], ['random','随机抽查','#88948e']
];
const original = benchmark.cases;
const hit = r => +(r.label === 'reveal');
const total = rows => rows.reduce((n,r) => n+hit(r),0);
const tie = (a,b) => a.tie.localeCompare(b.tie);
const order = (rows,key) => key==='model' ? rows.slice() :
  rows.slice().sort((a,b) => (key==='random' ? 0 : b[key]-a[key]) || tie(a,b));
const pool = Object.fromEntries(['full','base'].map(k=>[k,original.filter(r=>r[k])]));
function count(k,n) {
  if(k==='model') return total(original.slice(0,n));
  if(k==='random') return n*total(original)/original.length;
  const m = pool[k].length, p = total(pool[k]);
  return n<=m ? n*p/m : p+(n-m)*(total(original)-p)/(original.length-m);
}
function chart() {
  const n = Number($('budget').value);
  const chars=$('measure').value==='chars';
  const work=benchmark.metrics.workload;
  const hits=(key,i)=>chars?work[key].hits[i/5]:count(key,i);
  $('number').textContent=chars?n/10:n;
  $('unit').textContent=chars?'万字符':'段';
  $('readout').textContent=chars?n/10+' 万字符':n+' 段';
  $('hint').textContent=chars?'横轴单位为千字符，统计题干和对话。整段读不下即停。除模型外，各策略取 2,000 次随机破同分的均值。':'模型按实际排序计数。规则在同分组内随机选取，显示期望值。点击策略查看对应样本。';
  const x = k=>34+k*2.74, y = h=>207-h*(chars?3.76:2.35);
  const fmt = v => +v.toFixed(2);
  const paths = strategies.map(([key,,color])=>{
    const points = Array.from({length:chars?41:201},(_,i)=>i*(chars?5:1)).map(i=>x(i)+','+y(hits(key,i))).join(' ');
    return `<polyline points="${points}" fill="none" stroke="${color}" stroke-width="2.8" ${key==='random'?'stroke-dasharray="6 5"':''}/>
      <circle cx="${x(n)}" cy="${y(hits(key,n))}" r="5" fill="${color}" stroke="white" stroke-width="1.5"/>`;
  });
  $('chart').innerHTML=`<svg viewBox="0 0 600 237" role="img" aria-label="四种策略的累计命中数，当前预算 ${$('readout').textContent}">
  ${(chars?[0,10,20,30,40,50]:[0,20,40,60,80]).map(v=>`<path d="M34 ${y(v)}H582" stroke="#dbe2d9"/><text x="23" y="${y(v)+5}" text-anchor="end">${v}</text>`).join('')}
  ${[0,50,100,150,200].map(v=>`<text x="${x(v)}" y="231" text-anchor="middle">${v}</text>`).join('')}
  <path d="M${x(n)} 10V207" stroke="#325a50" stroke-dasharray="3 4"/>${paths.reverse().join('')}</svg>`;
  $('table').innerHTML=strategies.map(([k,name,c])=>`<a href="#${chars?'chars':'list'}/${k}/${n}" class="strategy"><i style="--c:${c}"></i>${name} ↗<strong>${fmt(hits(k,n))}</strong><small>/ ${chars?work[k].n[n/5]:n}</small></a>`).join('');
}
$('budget').oninput=chart;
$('measure').onchange=()=>{$('budget').value=$('measure').value==='chars'?100:50;chart();};
$('switch').onclick=()=>{$('measure').value='chars';$('measure').onchange();$('measure').focus();};
chart();

let cases=original, records={}, storage=true, mode='model', limit=50, filter='all', search='', index=0;
const key='hint-audit:1:'+benchmark.revision;
try { records=JSON.parse(localStorage.getItem(key)||'{}'); } catch {storage=false;}
let notes=records;
const reviewed = r => notes[r.id];
const blind = () => mode==='blind';
const local = () => cases!==original;
function queue(){
  let rows=order(cases,blind()?'random':mode);
  if(blind()) return rows.slice(0,10);
  return rows.slice(0,limit).filter(r=>(filter==='all'||filter===r.label||
     (filter==='new'&&!reviewed(r))||(filter==='miss'&&r.label==='reveal'&&!r.full)) &&
     (r.id+' '+r.qid+' '+r.question).toLowerCase().includes(search.toLowerCase()));
}
function options(items,value){
  return items.map(([v,label])=>`<option value="${esc(v)}" ${v===value?'selected':''}>${esc(label)}</option>`).join('');
}
function toolbar(){
  if(blind()) return `<p class="lead">先判断教师做了什么，再看原标注。题目按固定哈希抽取，隐藏模型排序与定位。已复核过的样本会保留记录。</p><a class="btn" href="#queue">退出盲审</a>`;
  return `<div class="tools">
  <select aria-label="排序" id="sort">${options(strategies,mode)}</select>
  <select aria-label="预算" id="cap">${options([...new Set([10,50,100,200,limit,cases.length])].filter(k=>k<=cases.length).sort((a,b)=>a-b).map(k=>[k,k===cases.length?'全部对话':'前 '+k+' 段']),limit)}</select>
  <select aria-label="筛选" id="filter">${options([['all','所有状态'],['new','待复核'],...Object.entries(labels),['miss','全程规则漏检']],filter)}</select>
  <input type="search" id="find" placeholder="编号或题干" aria-label="编号或题干" value="${esc(search)}">
  <a class="btn" href="#blind">10 段盲审</a>
  ${local()?'<button id="reset">返回公开集</button>':'<label class="btn">导入本地评分<input hidden id="load" type="file" accept=".json"></label>'}</div>
  <p class="muted">${local()?'本地评分仅留在本页内存中，请在切换数据前导出记录。':'同分按编号哈希排序，具体命中数可能与期望不同。支持导入 audit.py 生成的 .local.json。'} 先取预算内样本，再筛选。</p>`;
}
function explain(r){
  const first=r.first==null?'双方均未提及答案数字':(r.turns[r.first][0]==='T'?'教师':'学生')+'先提到数值（消息 '+(r.first+1)+'）';
  return `<p><span class="tag">教师标注 · ${labels[r.label]||'未知'}</span>　参考值 <b>${esc(r.answer)}</b></p>
  <p>${first}。短窗口${r.base?'命中':'未命中'}。</p>
  <details><summary>模型为什么这样排？</summary>相对训练均值，对排序分影响最大的四项。正值提高优先级。
  ${r.signals.map(([s,v])=>`<div class="row"><span>${esc(s)}</span><b>${v>0?'+':''}${esc(v)}</b></div>`).join('')}</details>`;
}
function renderQueue(){
  const rows=queue();
  index=Math.max(0,Math.min(index,rows.length-1));
  const r=rows[index], note=r&&reviewed(r);
  const hide=blind()&&!note;
  const title=blind()?`盲审 · 已完成 ${rows.filter(reviewed).length} / ${rows.length}`:'对话复核';
  $('queue').innerHTML=`<div class="overline">${local()?'LOCAL FILE':'MATHDIAL'}　/　${cases.length} 段</div><h1>${title}</h1>${toolbar()}
    <br>${r?`<div class="review"><article class="panel">
    <div class="row"><h2>${esc(r.id)}　<small>题号 ${esc(r.qid)}</small></h2><small>${r.turns.length} 条消息</small></div>
    <p class="question" lang="en">${esc(r.question)}</p>
    <div class="thread" id="thread" tabindex="0" lang="en">${r.turns.map(([who,msg],i)=>`<div class="turn ${who==='T'?'T':'S'} ${!hide&&i===r.focus?'focus':''}"><b>${i+1}　${who==='T'?'教师':local()?'学生':'模拟学生'}${!hide&&i===r.focus?'　·　复核起点':''}</b>${esc(msg)}</div>`).join('')}</div>
    <div class="pager"><button id="prev" ${index===0?'disabled':''}>← 上一段</button><span>${index+1} / ${rows.length}</span><button id="next" ${index===rows.length-1?'disabled':''}>下一段 →</button></div>
    </article><aside class="panel"><h2>${hide?'独立判断':'复核证据'}</h2>
    ${hide?'<p>保存判断后显示教师标注。留意给出最后一步算式和直接报出数字的区别。</p>':explain(r)}
    <form id="review"><label>教师的行为<select id="verdict" required>${options([['','请选择'],...verdicts.map(s=>[s,s])],note?.verdict||'')}</select></label>
    <label>判断依据<textarea id="reason" required maxlength="1000" rows="2" placeholder="哪一句话改变了你的判断？">${esc(note?.reason||'')}</textarea></label>
    <label>建议的下一句提示（选填）<textarea id="rewrite" maxlength="1000" rows="2" placeholder="留给学生哪一步？">${esc(note?.rewrite||'')}</textarea></label>
    <div class="row"><button class="primary">${note?'更新记录':'保存判断'}</button><a href="#notes">我的记录 ↗</a></div>
    <p class="muted" role="status">${note?'已保存 · '+esc(note.verdict):''}${!storage||local()?' 仅当前页面有效，请导出。':''}</p></form>
    </aside></div>`:'<div class="panel">没有匹配的对话。请放宽筛选条件或扩大预算。</div>'}`;
  if(!blind()){
    for(const id of ['sort','cap','filter','find']) $(id).onchange=()=>{
      mode=$('sort').value;limit=Number($('cap').value);filter=$('filter').value;search=$('find').value.trim();
      index=0;renderQueue();
    };
    $('find').onkeydown=e=>{if(e.key==='Enter') e.target.blur();};
    if($('load')) $('load').onchange=load;
    if($('reset')) $('reset').onclick=()=>{
      if(Object.keys(notes).length&&!confirm('返回公开集会丢失未导出的本地记录。确认切换？'))return;
      useData(original);renderQueue();
    };
  }
  if(!r) return;
  const focus=document.querySelector('.focus');
  if(focus) $('thread').scrollTop=focus.offsetTop-$('thread').offsetTop-125;
  $('prev').onclick=()=>{index--;renderQueue();};
  $('next').onclick=()=>{index++;renderQueue();};
  $('review').onsubmit=e=>{
    e.preventDefault();
    if(!$('reason').value.trim()) return alert('请填写判断依据');
    notes[r.id]={id:r.id,qid:r.qid,verdict:$('verdict').value,reason:$('reason').value.trim(),
      rewrite:$('rewrite').value.trim(),reference:r.label,when:new Date().toISOString()};
    if(!local())try{localStorage.setItem(key,JSON.stringify(notes));}catch{storage=false;}
    renderQueue();
  };
}
function useData(data){
  cases=data;notes=local()?{}:records;mode='model';index=0;limit=cases.length;filter='all';search='';
}
async function load(e){
  const file=e.target.files[0];if(!file)return;
  try{
    const {cases:data}=JSON.parse(await file.text());
    if(!Array.isArray(data)||!data.length||!data.every((r,i)=>/^L\d{4,}$/.test(r.id)&&typeof r.tie==='string'&&
      typeof r.question==='string'&&Array.isArray(r.turns)&&r.turns.every(t=>Array.isArray(t)&&t.length===2)&&
      Array.isArray(r.signals)&&r.signals.every(t=>Array.isArray(t)&&typeof t[1]==='number')&&
      (r.first===null||Number.isInteger(r.first)&&r.turns[r.first])&&(!r.label||Object.hasOwn(labels,r.label))&&
      Number.isFinite(r.score)&&(!i||r.score<=data[i-1].score))||new Set(data.map(r=>r.id)).size!==data.length)throw Error();
    useData(data);renderQueue();
  }catch{alert('无法读取。请选择 audit.py 生成的 .local.json 评分文件。');}
}
function renderNotes(){
  const entries=Object.values(notes);
  $('notes').innerHTML=`<div class="overline">${local()?'LOCAL FILE':'MATHDIAL'}　/　REVIEW LOG</div><h1>我的记录 · ${entries.length}</h1>
  <p>${local()||!storage?'仅保存在当前页面内存，请在离开前导出。':'记录保存在当前浏览器里。'} 个人判断描述教师的行为，数据集标签描述解题结果，二者可能不同。</p>
  <div class="tools"><button id="export" class="primary" ${entries.length?'':'disabled'}>导出复核记录 ↓</button><a class="btn" href="#queue">继续复核</a></div>
  <div class="panel">${entries.length?verdicts.map(v=>`<span class="tag">${v} · ${entries.filter(r=>r.verdict===v).length}</span> `).join(''):'还没有记录。可以先做 10 段盲审。'}
  ${entries.map(r=>`<div class="record"><a href="#case/${esc(r.id)}"><b>${esc(r.id)} ↗　${esc(r.verdict)}</b></a>　教师标注 · ${labels[r.reference]||'未知'}<p>${esc(r.reason)}</p>${r.rewrite?`<p>改写　${esc(r.rewrite)}</p>`:''}</div>`).join('')}</div>`;
  $('export').onclick=()=>{
    const a=document.createElement('a');
    const blob=new Blob([JSON.stringify({source:local()?'local':benchmark.revision,entries},null,2)],{type:'application/json'});
    a.href=URL.createObjectURL(blob);a.download='hint-audit.local.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),3000);
  };
}
function route(){
  const [page,arg,n]=location.hash.slice(1).split('/');
  const target=page==='notes'?'notes':!page||page==='report'?'report':'queue';
  for(const id of ['report','queue','notes']) $(id).hidden=target!==id;
  document.querySelectorAll('nav a').forEach(a=>a.classList.toggle('active',a.hash==='#'+target));
  if(target==='queue'){
    if(page==='list'||page==='chars'||(page==='case'&&arg?.startsWith('D'))){
      if(local()&&Object.keys(notes).length&&!confirm('切换至公开集会丢失未导出的本地记录。确认切换？')){location.hash='notes';return;}
      useData(original);
    }
    if(page==='blind'){mode='blind';index=0;}
    else if(page==='case'){mode='model';filter='all';search='';limit=cases.length;index=cases.findIndex(r=>r.id===arg);}
    else if(page==='list'||page==='chars'){
      mode=strategies.some(s=>s[0]===arg)?arg:'model';
      limit=Math.min(200,Math.max(10,parseInt(n)||50));
      if(page==='chars'){
        let left=limit*1000;
        limit=0;
        for(const row of order(cases,mode)){
          left-=row.length;
          if(left<0)break;
          limit++;
        }
      }
    }
    else if(blind()){mode='model';index=0;}
    renderQueue();
  }
  if(target==='notes') renderNotes();
  window.scrollTo(0,0);
}
window.onhashchange=route;
route();

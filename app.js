const $=s=>document.querySelector(s);
let DATA=null, allExpanded=false, page="overview", wantBr=null;
const BASES=new Set(["development","uat","production","main","master","develop","dev","staging"]);
let BL="production"; // the base branch the repos are measured against (from the scan)
// "Merged to <env>": pending work that already reached that environment branch
function envFilter(){const m=$("#mergeSel").value;return (page==="branches"||page==="services")&&m.startsWith("on:")?m.slice(3):""}
const onEnv=(i,env)=>!env||(i.on||[]).includes(env);
function envOption(env){
  const sel=$("#mergeSel");
  if(!sel.querySelector('option[value="on:'+CSS.escape(env)+'"]'))sel.insertBefore(new Option("Merged to "+env,"on:"+env),sel.querySelector('option[value="merged"]'));
}
// repos as seen through the author picker: other people's commits are hidden everywhere
function repoView(){
  const af=$("#authorSel").value,all=DATA.repos||[];
  const env=envFilter();
  return !af&&!env?all:all.map(r=>({...r,items:r.items.filter(i=>(!af||i.author===af)&&onEnv(i,env)),merged_recent:(r.merged_recent||[]).filter(i=>!af||!i.author||i.author===af)}));
}
// ---- central UI state: one object, one storage key ("wt-state"), one load + one save path.
// The old scattered keys (wt-ui/wt-open/wt-grp) are migrated once on first load.
const S={page:"overview",x:false,m:"",q:"",a:null,b:"",u:true,d:false,open:[],grp:[],selectedRepo:""};
let openKeys=new Set(),grpOpen=new Set(),pendSel=true;
function loadState(){
  let s=null;try{s=JSON.parse(localStorage.getItem("wt-state"))}catch(e){}
  if(!s){ // one-time migration from the old keys
    try{const o=JSON.parse(localStorage.getItem("wt-ui"));
      if(o)Object.assign(S,{page:o.g,x:o.x,m:o.m,q:o.q,a:o.a,b:o.b,u:o.u,d:o.d});}catch(e){}
    try{S.open=JSON.parse(localStorage.getItem("wt-open"))||[]}catch(e){}
    try{S.grp=JSON.parse(localStorage.getItem("wt-grp"))||[]}catch(e){}
    try{["wt-ui","wt-open","wt-grp"].forEach(k=>localStorage.removeItem(k))}catch(e){}
  }else Object.assign(S,s);
  // card keys are now "branch:<name>"/"service:<name>" (heading text alone could collide
  // between a branch and a service of the same name); drop older unprefixed entries once
  openKeys=new Set((S.open||[]).filter(k=>typeof k==="string"&&(k.startsWith("branch:")||k.startsWith("service:"))));grpOpen=new Set(S.grp||[]);
  if(PAGES&&PAGES[S.page])page=S.page;
  allExpanded=!!S.x;$("#expandAll").setAttribute("aria-pressed",String(allExpanded));
  if(S.m&&S.m.startsWith("on:"))envOption(S.m.slice(3)); // options come from the scan, not loaded yet
  if(S.m)$("#mergeSel").value=S.m;
  $("#q").value=S.q||"";
  $("#unmergedOnly").setAttribute("aria-pressed",S.u?"true":"false");
  $("#dirtyOnly").setAttribute("aria-pressed",S.d?"true":"false");
}
function saveState(){
  S.page=page;S.x=allExpanded;
  S.m=$("#mergeSel").value;S.q=$("#q").value;if($("#authorSel").options.length>1)S.a=$("#authorSel").value; // not before the first render filled it
  S.b=$("#brSel").value;
  S.u=$("#unmergedOnly").getAttribute("aria-pressed")==="true";S.d=$("#dirtyOnly").getAttribute("aria-pressed")==="true";
  const rs=$("#repoSel");if(rs&&rs.options.length)S.selectedRepo=rs.value; // remember the open repo across reloads
  S.open=Array.from(openKeys).slice(-300);S.grp=Array.from(grpOpen).slice(-300);
  try{localStorage.setItem("wt-state",JSON.stringify(S))}catch(e){}
}
function esc(s){return String(s).replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]))}
function hilite(s,q){if(!q)return esc(s);const i=s.toLowerCase().indexOf(q.toLowerCase());
  if(i<0)return esc(s);return esc(s.slice(0,i))+"<mark>"+esc(s.slice(i,i+q.length))+"</mark>"+esc(s.slice(i+q.length))}
function normBranch(b){return String(b).replace(/^remotes\/origin\//,"").replace(/^heads\//,"").replace(/^origin\//,"")}
function textOf(r){return (r.name+" "+r.branch+" "+r.items.map(i=>(i.author||"")+" "+i.subject+" "+(i.summary||"")+" "+i.date).join(" ")).toLowerCase()}
// search-engine-ish: every word of the query must appear somewhere (order-free)
function matches(hay,q){if(!q)return true;const h=String(hay).toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every(w=>h.indexOf(w)>=0)}
// full searchable text of a branch card: name + services + work items + its analysis
function branchText(e){
  const bs=(DATA.branch_summaries||{})[e.name]||{};
  const ps=Array.from(e.services).map(s=>((DATA.pair_summaries||{})[s+"::"+e.name]||{}).summary||"").join(" ");
  return [e.name,Array.from(e.services).join(" "),e.subjects.map(x=>x.s).join(" "),bs.summary,ps].join(" ");
}
// full searchable text of a service card: everything in textOf + its pair analyses
function repoText(r){
  const ps=Object.keys(DATA.pair_summaries||{}).filter(k=>k.indexOf(r.name+"::")===0)
    .map(k=>(DATA.pair_summaries[k]||{}).summary||"").join(" ");
  return textOf(r)+" "+ps;
}
function lastDate(r){return r.items.reduce((m,i)=>i.date>m?i.date:m,"")}
// A commit can sit on several branches (cherry-picks/merges). Shared rule used by every view:
// branch views count it under EACH branch it appears on; service views group it under its
// FIRST non-base branch (canonical). The UI labels both, so counts never look contradictory.
function branchesOf(i){
  if(i._b)return i._b; // asked for thousands of times per render
  const out=[];
  for(const b of (i.branches||[])){const nb=normBranch(b);if(!nb||BASES.has(nb)||out.includes(nb))continue;out.push(nb);}
  return i._b=out;
}
// branch -> [[item, envs of its repo]], built once per render
let brIndex=null;
function pairsOf(b,af){
  if(!brIndex){
    brIndex=new Map();
    for(const r of (DATA.repos||[]))for(const i of r.items)for(const n of branchesOf(i)){if(!brIndex.has(n))brIndex.set(n,[]);brIndex.get(n).push([i,r.envs]);}
  }
  const l=brIndex.get(b)||[];
  return af?l.filter(([i])=>i.author===af):l;
}
// a card's rows are built when it is first opened: closed cards cost one line each
let bodies=new Map();
function lazy(html){const k=String(bodies.size);bodies.set(k,html);return k;}
function fillCard(d){
  const box=d.querySelector(".items[data-body]");if(!box)return;
  const html=bodies.get(box.dataset.body);box.removeAttribute("data-body");
  if(html)box.innerHTML=html();
}
function branchAgg(af){
  const map=new Map(),env=envFilter();
  for(const r of (DATA.repos||[])){
    for(const i of r.items){
      if((af&&i.author!==af)||!onEnv(i,env))continue;
      for(const nb of branchesOf(i)){
          let e=map.get(nb);
        if(!e){e={name:nb,services:new Set(),count:0,last:"",subjects:[]};map.set(nb,e);}
        e.services.add(r.name);e.count++;
        if(i.date>e.last)e.last=i.date;
        const s=(i.summary||i.subject||"").trim();
        if(s&&!e.subjects.some(x=>x.s===s))e.subjects.push({s:s,sha:i.sha,date:i.date});
      }
    }
  }
  return Array.from(map.values()).sort((a,b)=>b.last.localeCompare(a.last)||b.count-a.count||a.name.localeCompare(b.name));
}
// only: {branch} or {service} to copy just that one; else uses the branch-filter select
function digestText(only){
  const af=$("#authorSel").value;
  const bf=only&&only.branch?only.branch:(only?null:$("#brSel").value);
  const ql=!only?$("#q").value.trim().toLowerCase():"";
  const repos=DATA.repos||[];
  // service -> branch -> its items. Grouped on EVERY branch a commit appears on (not just its
  // first), matching the branch cards — so a service named in "Services:" always has commit rows.
  const perSvc=new Map();
  for(const r of repos)for(const i of r.items){
    if((af&&i.author!==af)||!onEnv(i,envFilter()))continue;
    for(const k of branchesOf(i)){
      if(!perSvc.has(r.name))perSvc.set(r.name,new Map());
      const m=perSvc.get(r.name);
      if(!m.has(k))m.set(k,[]);
      m.get(k).push(i);
    }
  }
  const L=["Work snapshot — generated "+(DATA.generated_at||"?")+(af?" — author "+af:""),
    "Counting rule: a branch total counts commits on every branch they appear on; the per-service lists show each commit under every branch it appears on.",
    "Branches with the same name are cut per service — a shared name is not proof of shared history.",""];
  let any=false;
  for(const e of branchAgg(af)){
    if(bf&&e.name!==bf)continue;
    const svcs=Array.from(e.services).sort().filter(s=>!only||!only.service||s===only.service);
    const bs=(DATA.branch_summaries||{})[e.name]||{};
    if(!matches(branchText(e),ql))continue;
    let has=false;
    const rows=[];
    rows.push("🌿 "+e.name+"  ("+e.count+" commits, last "+(e.last||"?")+")");
    rows.push("• Services: "+svcs.join(", "));
    if(bs.summary)rows.push("• Summary: "+bs.summary);
    for(const s of svcs){
      const arr=(perSvc.get(s)||new Map()).get(e.name);
      if(!arr)continue;
      const ps=(DATA.pair_summaries||{})[s+"::"+e.name]||{};
      rows.push("  ◦ "+s+(ps.summary?" — "+ps.summary:""));
      const seen=new Set(); let n=0;
      for(const i of arr){
        const t=(i.subject||"").trim();
        if(!t||seen.has(t))continue; seen.add(t);
        rows.push("      - "+t+" ("+i.date+")");
        if(++n>=25){rows.push("      - …and "+(arr.length-seen.size)+" more");break;}
      }
      has=true;
    }
    if(only&&only.service&&!has)continue;
    L.push(...rows,"");
    any=true;
  }
  if(!any)L.push("(no matching work)");
  return L.join("\n");
}
function copyText(txt,btn){
  const old=btn.textContent, done=ok=>{btn.textContent=ok?"Copied ✓":"Failed";setTimeout(()=>btn.textContent=old,2500);};
  navigator.clipboard.writeText(txt).then(()=>done(true)).catch(()=>{
    try{const ta=document.createElement("textarea");ta.value=txt;document.body.appendChild(ta);ta.select();
      done(document.execCommand("copy"));ta.remove();}catch(e){done(false);}
  });
}
function renderOverview(){
  const repos=repoView();
  // cross-service integration: which branches are pending / merged where
  const per=new Map();
  for(const r of repos){
    for(const i of r.items)for(const b of (i.branches||[])){
      const nb=normBranch(b);if(!nb||BASES.has(nb))continue;
      let e=per.get(nb);if(!e){e={pend:new Set(),merged:new Set()};per.set(nb,e);}
      e.pend.add(r.name);
    }
    for(const b of (r.merged_branches||[])){
      let e=per.get(b);if(!e){e={pend:new Set(),merged:new Set()};per.set(b,e);}
      e.merged.add(r.name);
    }
  }
  const rows=Array.from(per.entries()).map(([b,e])=>({b,e,n:e.pend.size+e.merged.size}))
    .sort((a,b)=>b.n-a.n||a.b.localeCompare(b.b)).slice(0,12);
  $("#ovIntegration").innerHTML=rows.length?`<div class="ovcard"><div class="ovhead">Cross-service branch integration<span class="hint">grouped by branch name across services — a shared name is not proof of shared history; click one to view it</span></div>`+
    rows.map(({b,e})=>`<div class="ovrow"><span class="nm" data-br="${esc(b)}" title="${esc(b)} — view this branch">${esc(b)}</span>
      <span class="sv">${Array.from(e.pend).sort().map(s=>`<span class="chip dirty" title="pending in ${esc(s)}">${esc(s)}</span>`).join("")}${Array.from(e.merged).sort().map(s=>`<span class="chip mergedchip" title="merged in ${esc(s)}">${esc(s)}</span>`).join("")}</span>
      ${e.pend.size&&e.merged.size?'<span class="chip noprod">partial</span>':""}${e.pend.size||repos.some(r=>(r.behind||{})[b])?'<span>'+landed(pairsOf(b,$("#authorSel").value),b)+'</span>':""}</div>`).join("")+"</div>":"";
  // recent activity: latest unmerged commits + commits already on production
  const acts=[];
  for(const r of repos){
    for(const i of (r.items||[]).slice(0,3))acts.push({d:i.date,t:i.subject||i.summary||"",s:r.name,m:0});
    for(const i of (r.merged_recent||[]).slice(0,2))acts.push({d:i.date,t:i.subject||"",s:r.name,m:1});
  }
  acts.sort((a,b)=>(b.d||"").localeCompare(a.d||""));
  const seenAct=new Set();
  const uniq=acts.filter(a=>{const k=a.s+"|"+a.d+"|"+a.t;if(seenAct.has(k))return false;seenAct.add(k);return true;});
  $("#ovActivity").innerHTML=uniq.length?`<div class="ovcard"><div class="ovhead">Recent activity<span class="hint">latest commits across services</span></div>`+
    uniq.slice(0,12).map(a=>`<div class="ovrow"><span class="dt">${esc(a.d||"?")}</span><span class="chip svcchip">${esc(a.s)}</span><span style="flex:1">${esc(a.t)}</span>${a.m?'<span class="chip mergedchip">on '+BL+'</span>':""}</div>`).join("")+"</div>":"";
  // repository health: anything the scan flagged
  const unhealthy=repos.map(r=>{
    const f=[];if(r.dirty)f.push(r.dirty_unknown?"local changes unknown":r.dirty_count+" uncommitted");if(r.stash)f.push(r.stash+" stashes");
    if(r.error)f.push("scan error");if(r.stale)f.push("stale");if(!r.has_production)f.push("no base branch");
    return {r,f};
  }).filter(x=>x.f.length).sort((a,b)=>b.f.length-a.f.length||a.r.name.localeCompare(b.r.name)).slice(0,10);
  $("#ovHealth").innerHTML=unhealthy.length?`<div class="ovcard"><div class="ovhead">Repository health<span class="hint">repos the scan flagged — click to open in Services</span></div>`+
    unhealthy.map(x=>`<div class="ovrow"><span class="nm" data-svc="${esc(x.r.name)}" title="open in Services">${esc(x.r.name)}</span><span class="sv">${x.f.map(t=>`<span class="chip dirty">${esc(t)}</span>`).join("")}</span></div>`).join("")+"</div>":"";
}
function render(){
  (DATA&&DATA.long_lived||[]).forEach(b=>BASES.add(b));
  if(!DATA)return;
  brIndex=null;bodies=new Map();
  BL=DATA.base_label||"production";
  for(const r of (DATA.repos||[])){
    if(!r.bases&&r.base){r.bases=[r.base];r.envs=[...(r.envs||[]).filter(e=>e!==r.base),r.base];} // scanned by an older version
    for(const e of (r.envs||[]))if(r.bases.length>1||!r.bases.includes(e))envOption(e); // nothing pending is on an only base
  }
  $("#mergeSel").querySelector('[value="pending"]').textContent="Pending "+BL;
  $("#mergeSel").querySelector('[value="merged"]').textContent="Merged to "+BL;
  const all=DATA.repos||[];
  if(!all.length&&!window._firstRun){window._firstRun=1;setPage("settings");return;} // first run: ask for folders
  // author picker (like GitHub's): every author in the scan with a commit count;
  // first visit defaults to me (the git user), after that the choice is remembered
  const cnt=new Map();for(const r of all)for(const i of r.items){const a=i.author||"unknown";cnt.set(a,(cnt.get(a)||0)+1);}
  const authors=[...cnt.keys()].sort((a,b)=>cnt.get(b)-cnt.get(a)||a.localeCompare(b));
  const sel=$("#authorSel"),prev=sel.value;
  sel.innerHTML='<option value="">All authors ('+[...cnt.values()].reduce((a,b)=>a+b,0)+')</option>'+authors.map(a=>`<option value="${esc(a)}">${esc(a)} (${cnt.get(a)})</option>`).join("");
  if(authors.includes(prev))sel.value=prev;
  else if(pendSel&&S.a&&authors.includes(S.a))sel.value=S.a;
  else if(pendSel&&S.a===null&&authors.includes(DATA.author))sel.value=DATA.author;
  const af=sel.value;
  const repos=repoView();
  const withWork=repos.filter(r=>r.items.length);
  const dirty=repos.filter(r=>r.dirty); // stashes are not uncommitted work
  $("#meta").innerHTML=`Generated <b>${esc(DATA.generated_at||"?")}</b> · ${(DATA.repos||[]).length?'':'<b>No repositories yet — choose a root folder in Settings.</b> · '}${DATA.author?'you are <b>'+esc(DATA.author)+'</b> · ':''}${(DATA.repos||[]).length} repos · base branch <b>${esc(BL)}</b> · auto-refreshes every 60s`;
  const cutoff=new Date(Date.now()-7*864e5).toISOString().slice(0,10);
  const merged7=repos.reduce((a,r)=>a+(r.merged_recent||[]).filter(i=>(i.date||"").slice(0,10)>=cutoff).length,0);
  $("#tiles").innerHTML=[
    ["Tracked services",repos.length,"","clear","Reset all filters"],
    ["With unmerged work",withWork.length,withWork.length?"warm":"","pending","Show pending work"],
    ["Unmerged commits",withWork.reduce((a,r)=>a+r.items.length,0),"","pending","Show pending work"],
    ["With uncommitted changes",dirty.length,dirty.length?"hot":"","dirty","Show repos with uncommitted changes"],
    ["Merged (7 days)",merged7,"","merged","Show recently merged work"],
  ].map(([l,n,c,act,tip])=>`<div class="tile ${c}" data-act="${act}" title="${tip}"><div class="n">${n}</div><div class="l">${l}</div></div>`).join("");
  // attention-required strip: problems worth seeing, derived from the scan itself
  const attn=[];
  const dRepos=repos.filter(r=>r.dirty);
  if(dRepos.length)attn.push(`<span class="chip dirty" data-attn="dirty" title="${esc(dRepos.map(r=>r.name).join(', '))}">${dRepos.length} repos with uncommitted changes</span>`);
  // every failure field counts, not just error: a failed fetch or ref
  // enumeration must show up here too
  const eRepos=repos.filter(r=>r.error||r.fetch_error||r.refs_error||(r.failed_branches||[]).length);
  if(eRepos.length)attn.push(`<span class="chip noprod none" title="${esc(eRepos.map(r=>r.name+" ("+(r.error||r.fetch_error||r.refs_error||("branches: "+(r.failed_branches||[]).join(", ")))+")").join(', '))}">⚠ ${eRepos.length} scan problems</span>`);
  const old14=new Date(Date.now()-14*864e5).toISOString().slice(0,10);
  const aging=repos.filter(r=>r.items.length&&((r.items.reduce((m,i)=>(!m||i.date<m)?i.date:m,"")||"9")<old14));
  if(aging.length)attn.push(`<span class="chip dirty none" title="${esc(aging.map(r=>r.name).join(', '))}">${aging.length} repos with pending work older than 14 days</span>`);
  const mBr=new Set();for(const r of repos)for(const b of (r.merged_branches||[]))mBr.add(b);
  const pendNow=new Set(branchAgg("").map(e=>e.name));
  const partial=Array.from(mBr).filter(b=>pendNow.has(b));
  if(partial.length)attn.push(`<span class="chip none" title="${esc(partial.join(', '))}">${partial.length} branches merged in some services but not others</span>`);
  const atBox=$("#attn");atBox.hidden=!attn.length;atBox.innerHTML=attn.join("");
  const agg=branchAgg(af);
  const bsel=$("#brSel"),bprev=bsel.value;
  const allBr=agg.map(e=>e.name);
  bsel.innerHTML='<option value="">All branches</option>'+allBr.map(b=>`<option value="${esc(b)}">${esc(b)}</option>`).join("");
  if(allBr.indexOf(bprev)>=0)bsel.value=bprev;
  else if(pendSel&&S.b&&allBr.indexOf(S.b)>=0)bsel.value=S.b;
  if(authors.length)pendSel=false;
  if(wantBr&&allBr.indexOf(wantBr)>=0){bsel.value=wantBr;wantBr=null;}
  const bf=bsel.value;
  const mv=$("#mergeSel").value;
  const showPending=mv!=="merged", showMerged=mv==="merged"||mv==="all", env=envFilter();
  const q=$("#q").value.trim();
  const ql=q.toLowerCase();
  const unmergedOnly=$("#unmergedOnly").getAttribute("aria-pressed")==="true";
  const dirtyOnly=$("#dirtyOnly").getAttribute("aria-pressed")==="true";
  const branches=agg.filter(e=>(!bf||e.name===bf)&&matches(branchText(e),q));
  let mergedBrHtml="";
  if(showMerged){
    // services that still have unmerged work on each branch
    const pendSvcs={};
    for(const e of branches)pendSvcs[e.name]=Array.from(e.services).sort();
    const seen=new Set(),mb=[];
    for(const r of repos)for(const b of (r.merged_branches||[]))if(!seen.has(b)){seen.add(b);mb.push(b);}
    if(mb.length)mergedBrHtml=`<details class="svc brcard" open><summary>
      <h2>Merged to ${BL}</h2><span class="count">${mb.length} branches</span>
      <span class="chip mergedchip">done / shipped</span></summary><div class="items">
      <div class="more">A branch marked ⏳ is merged in some services but still has unmerged work in others (same-named branches are cut per service). Hover to see which; click to view them.</div>
      <div class="bsvcs">${mb.map(b=>pendSvcs[b]
        ?`<span class="chip dirty jumpbr" data-br="${esc(b)}" style="cursor:pointer" title="still unmerged in: ${esc(pendSvcs[b].join(', '))}">⏳ ${esc(b)} (${pendSvcs[b].length})</span>`
        :`<span class="chip mergedchip">✓ ${esc(b)}</span>${landed([],b)}`).join(" ")}</div>
    </div></details>`;
  }
  if(page==="branches")$("#branches").innerHTML=(showPending?branches.map(e=>branchCard(e,q)).join(""):"")+mergedBrHtml;
  $("#brhead").textContent=mv==="merged"?"Merged to "+BL:(mv==="all"?"Branches (pending + merged)":env?"Merged to "+env+", not yet on "+BL+" ("+branches.length+")":`Branches pending ${BL} (${branches.length})`);
  const mergedText=r=>(r.name+" "+(r.merged_recent||[]).map(i=>i.subject+" "+i.date).join(" ")).toLowerCase();
  const lastOf=r=>mv==="merged"?((r.merged_recent||[])[0]||{}).date||"":(lastDate(r)||((r.merged_recent||[])[0]||{}).date||"");
  if(page==="services")$("#list").innerHTML=repos
    .filter(r=>mv==="merged"
      ?(r.merged_recent||[]).length
      :((!unmergedOnly&&!env)||r.items.length))
    .filter(r=>mv==="merged"?matches(mergedText(r),q):matches(repoText(r),q))
    .filter(r=>mv==="merged"?true:(!dirtyOnly||r.dirty))
    .filter(r=>mv==="merged"?true:(!af||r.items.some(i=>i.author===af)))
    .filter(r=>mv==="merged"||!bf||r.items.some(i=>i.branches.map(normBranch).filter(b=>b&&!BASES.has(b))[0]===bf))
    .sort((a,b)=>lastOf(b).localeCompare(lastOf(a))||(b.items.length-a.items.length)||a.name.localeCompare(b.name))
    .map(r=>card(r,q,showMerged,bf)).join("");
  const byBranch=page==="branches";
  if(page==="overview")renderOverview();
  const shown=byBranch?Array.from($("#branches").children).length:Array.from($("#list").children).length;
  $("#empty").hidden=!["branches","services"].includes(page)||shown>0;
  if(allExpanded)document.querySelectorAll(".svc").forEach(d=>{d.open=true;fillCard(d);});
  else for(const d of document.querySelectorAll("details.svc")){
    const h=d.querySelector("summary h2");
    if(h&&openKeys.has((d.classList.contains("brcard")?"branch:":"service:")+h.textContent)){d.open=true;fillCard(d);}
  }
  // data-driven pages re-render here so a refresh (or the first load) updates the page
  // the user is actually on — not just Overview/branches/services
  if(page==="activity")renderActivity();
  else if(page==="insights")renderInsights();
  else if(page==="repo")renderRepoList();
  saveState();
}
// already on the base branch, but this environment never got it: no pending commit shows that
const isBehind=(r,br,env)=>((r.behind||{})[br]||[]).includes(env);
// which environment and base branches has this work reached? (pending = missing from at least one base branch)
// branch given: chips that are not complete open the merge dialog (repo narrows it to one service)
function landed(pairs,branch,repo){ // [[item, envs of its repo]]
  const chip=(cls,text,title,env)=>branch?'<button type="button" class="chip mergeTo '+cls+'" data-br="'+esc(branch)+'" data-env="'+esc(env)+'" data-repo="'+esc(repo||"")+'" title="'+esc(title)+' — click to merge">'+esc(text)+"</button>"
    :'<span class="chip '+cls+'" title="'+esc(title)+'">'+esc(text)+"</span>";
  const tot={}, got={};
  for(const [i,envs] of pairs)for(const env of envs||[]){tot[env]=(tot[env]||0)+1;if((i.on||[]).includes(env))got[env]=(got[env]||0)+1;}
  const late={};
  if(branch)for(const r of (DATA.repos||[]))if(!repo||r.name===repo)for(const env of (r.behind||{})[branch]||[])late[env]=(late[env]||0)+1;
  return Object.keys({...tot,...late}).map(env=>{const n=got[env]||0,all=tot[env]||0,l=late[env];
    if(l){const s=l+(n<all?" more":"")+" service"+(l>1?"s":"");
      return chip("dirty",n<all?(n?env+" "+n+"/"+all:"not on "+env)+" + "+s:"not on "+env+": "+s,(all?n+" of "+all+" pending commits are on "+env+"; ":"")+s+" have this branch on "+BL+" but not on "+env,env);}
    const [cls,text]=n===all?["mergedchip",env+" ✓"]:n?["dirty",env+" "+n+"/"+all]:["stash","not on "+env];
    const title=n+" of "+all+" commits are on "+env;
    return n===all?'<span class="chip '+cls+'" title="'+esc(title)+'">'+esc(text)+"</span>":chip(cls,text,title,env);}).join(" ");
}
function branchCard(e,q){
  const svcs=Array.from(e.services).sort();
  const subs=e.subjects;
  const moreN=subs.length>5?subs.length-5:0;
  const bs=((DATA.branch_summaries||{})[e.name]||{});
  // freshness contract: the backend stores fp (sha-set hash) + covered shas,
  // not a date — a summary is stale when the branch's current sha set differs
  const cur=new Set();
  for(const [i] of pairsOf(e.name))if(i.mine)cur.add(i.sha);
  const covB=new Set(bs.shas||[]), newN=[...cur].filter(s=>!covB.has(s)).length, stale=bs.summary&&newN>0;
  const summary=bs.summary?`<div class="brsummary"><span class="ai">✦ AI</span>${esc(bs.summary)}${stale?' <span class="chip dirty" title="The summary was written before these commits existed">summary outdated — '+newN+' new commit'+(newN>1?"s":"")+', re-analyze</span>':""}</div>`
    :`<div class="more">No overall summary yet — click "Analyze" to generate one.</div>`;
  const body=()=>`${summary}
    <div class="bsvcs">${svcs.map(s=>`<span class="chip">${esc(s)}</span>`).join(" ")}
      <button class="analyzeBtn" data-branch="${esc(e.name)}">Analyze</button>
      <button class="miniBtn copyItem" data-branch="${esc(e.name)}" title="Copy this branch's summary">Copy</button></div>
    <div class="grouprows">${subs.map((s,idx)=>`<div class="it${idx>=5?" fold":""}"><span class="d">${esc(s.date)}</span><span class="t">${hilite(s.s,q)}</span></div>`).join("")}</div>
    ${moreN>0?`<button class="moreBtn" data-left="${moreN}" data-step="10">Load more (+${Math.min(moreN,10)})</button>`:""}`;
  return `<details class="svc brcard"><summary>
    <div class="top"><h2>${hilite(e.name,q)}</h2>
      <span class="count ${e.count>60?"hot":""}">${e.count} commit${e.count===1?"":"s"}</span>
      <span class="br" title="${esc(svcs.join(", "))}">${svcs.length} service${svcs.length>1?"s":""} · ${esc(e.last||"?")}</span></div>
    <div class="envs">${landed(pairsOf(e.name,$("#authorSel").value),e.name)}</div>
  </summary><div class="items" data-body="${lazy(body)}"></div></details>`;
}
function card(r,q,showMerged,bf){
  const chips=[];
  if(r.stale)chips.push('<span class="chip dirty">stale — not seen in last scan</span>');
  if(!r.has_production)chips.push('<span class="chip noprod">no base branch</span>');
  if(r.dirty)chips.push(`<span class="chip dirty" title="${r.dirty_unknown?"status query failed — unknown":"uncommitted files in the primary checkout"}">${r.dirty_unknown?"local changes unknown":r.dirty_count+" uncommitted"}</span>`);
  if(r.stash)chips.push(`<span class="chip stash">${r.stash} stashes</span>`);
  if(showMerged&&(r.merged_recent||[]).length)chips.push(`<span class="chip mergedchip">${r.merged_recent.length} on ${BL}</span>`);
  const af=$("#authorSel").value;
  const buildBody=()=>{
  let mergedHtml=showMerged&&((r.merged_recent||[]).length)?`<div class="brgroup">merged to ${BL}<span class="chip">${r.merged_recent.length}</span></div>
    <div class="grouprows">${(r.merged_recent||[]).map((i,idx)=>
    `<div class="it${idx>=10?" fold":""}"><span class="d">${esc(i.date)}</span><span class="t">${hilite(i.subject,q)} <span class="chip mergedchip">on ${BL}</span><span class="s">${esc(i.sha)}</span></span></div>`).join("")}</div>
    ${r.merged_recent.length>10?`<button class="moreBtn" data-left="${r.merged_recent.length-10}" data-step="10">Load more (+${Math.min(r.merged_recent.length-10,10)} older)</button>`:""}`:"";
  const localChip=i=>i.branches.some(b=>/^origin\//.test(b))?"":' <span class="chip">local only</span>';
  const row=(i,folded)=>{
    const brs=i.branches.map(b=>normBranch(b));
    const shownB=brs.slice(0,3).map(b=>`<span class="${BASES.has(b)?"base":""}">${esc(b)}</span>`).join("");
    const more=brs.length>3?`<span>+${brs.length-3}</span>`:"";
    return `<div class="it${folded?" fold":""}"><span class="d">${esc(i.date)}</span><span class="t">${
      i.summary?hilite(i.summary,q)+" <span class='s'>"+hilite(i.subject,q)+"</span>"
              :hilite(i.subject,q)}${localChip(i)}<span class="s">${esc(i.sha)}</span></span><span class="b">${shownB}${more}</span></div>`;
  };
  // group this service's unmerged work under the branch it belongs to
  const byBr=new Map();
  for(const i of r.items){
    const k=branchesOf(i)[0]||"mixed / other branches";
    if(bf&&k!==bf)continue;
    if(!byBr.has(k))byBr.set(k,[]);
    byBr.get(k).push(i);
  }
  const FOLD=10; // branches listed collapsed with their analysis; click reveals 10 commits + Load more
  let items=Array.from(byBr.entries())
    .sort((a,b)=>(b[1][0].date||"").localeCompare(a[1][0].date||"")||b[1].length-a[1].length)
    .map(([k,arr])=>{
      const ps=(DATA.pair_summaries||{})[r.name+"::"+k];
      const canPair=k!=="mixed / other branches";
      // pair freshness: covered shas vs the group's current shas (no dates)
      const curPs=new Set(arr.map(i=>i.sha)), covPs=new Set((ps&&ps.shas)||[]);
      const stalePs=ps&&arr.some(i=>i.mine&&!covPs.has(i.sha));
      const head=ps&&canPair
        ?`<div class="brsummary"><span class="ai">✦ AI</span>${esc(ps.summary)}${stalePs?' <span class="chip dirty">outdated</span>':""}</div>`
        :(canPair?`<button class="analyzeBtn pairBtn" data-repo="${esc(r.name)}" data-branch="${esc(k)}">Analyze this branch in this service</button>`:"");
      const gok=grpOpen.has(r.name+"::"+k);
      return `<div class="brgrp"><div class="brgroup tog" data-gk="${esc(r.name)}::${esc(k)}">${esc(k)}<span class="chip">${arr.length}</span> ${landed((DATA.repos.find(x=>x.name===r.name)||r).items.filter(i=>(!af||i.author===af)&&(branchesOf(i)[0]||"mixed / other branches")===k).map(i=>[i,r.envs]),canPair?k:"",r.name)}<span class="twist">${gok?"▾":"▸"}</span></div>${
        head}<div class="grpbody"${gok?"":" hidden"}><div class="grouprows">${
        arr.map((i,idx)=>row(i,idx>=FOLD)).join("")}</div>${
        arr.length>FOLD?`<button class="moreBtn" data-left="${arr.length-FOLD}" data-step="${FOLD}">Load more (+${Math.min(arr.length-FOLD,FOLD)})</button>`:""}</div></div>`;
    }).join("");
  if(r.truncated)items+=`<div class="more">List capped — more commits exist than shown.</div>`;
  if(r.error)items=`<div class="err">Scan error: ${esc(r.error)}</div>`;
  return `<div class="acts"><button class="miniBtn copyItem" data-svc="${esc(r.name)}">Copy this service's summary</button></div>`+
    ((mergedHtml+items)||'<div class="more">Nothing here.</div>');
  };
  return `<details class="svc"><summary>
    <div class="top"><h2>${hilite(r.name,q)}</h2>
      <span class="count ${r.items.length>60?"hot":""}">${r.items.length} unmerged</span>
      <span class="br">${esc(r.branch||"(detached)")}${r.items.length?" · "+esc(lastDate(r)):""}</span></div>
    ${chips.length?'<div class="envs">'+chips.join("")+"</div>":""}
  </summary><div class="items" data-body="${lazy(buildBody)}"></div></details>`;
}
for(const id of ["unmergedOnly","dirtyOnly"])$("#"+id).addEventListener("click",e=>{
  const b=e.currentTarget;b.setAttribute("aria-pressed",b.getAttribute("aria-pressed")=="true"?"false":"true");render()});
const PAGES={overview:["Engineering overview","Cross-service development activity"],
  branches:["Branches & integration","Same-named branches tracked across services"],
  services:["Services & repositories","Per-service pending, merged and local work"],
  activity:["Activity timeline","Commits and merges by day, from git history"],
  history:["Scan history","Full scans recorded by the tracker"],
  insights:["AI insights","What the analysis agent summarized, and what is outdated"],
  repo:["Repository detail","One repo: branches, merges, recent commits, local state"],
  settings:["Settings","Agent, tracked repos and extra folders"]};
const PGID={overview:"pgOverview",branches:"pgBranch",services:"pgService",activity:"pgActivity",history:"pgHistory",insights:"pgInsights",repo:"pgRepo",settings:"pgSettings"};
function setPage(p){
  if(!PAGES[p])p="overview";
  page=p;
  for(const k in PAGES){
    const b=document.querySelector('.nav[data-page="'+k+'"]');
    if(b)b.setAttribute("aria-pressed",String(k===p));
    const pg=$("#"+PGID[k]);if(pg)pg.hidden=k!==p;
  }
  $("#barwrap").hidden=!["branches","services"].includes(p);
  $("#pageTitle").textContent=PAGES[p][0];
  if(p==="history")renderHistory(); // data-independent; activity/insights/repo re-render via render()
  render();
}
document.querySelectorAll(".nav[data-page]").forEach(b=>b.addEventListener("click",()=>setPage(b.dataset.page)));
$("#copyBtn").addEventListener("click",()=>{if(DATA)copyText(digestText(null),$("#copyBtn"));});
let qT=0;$("#q").addEventListener("input",()=>{clearTimeout(qT);qT=setTimeout(render,150)});
function clearFilters(){
  $("#q").value="";$("#mergeSel").value="pending";$("#authorSel").value="";$("#brSel").value="";
  $("#unmergedOnly").setAttribute("aria-pressed","true");$("#dirtyOnly").setAttribute("aria-pressed","false");
  render();
}
$("#clearBtn").addEventListener("click",clearFilters);
$("#tiles").addEventListener("click",e=>{
  const t=e.target.closest(".tile");if(!t)return;
  const a=t.dataset.act;
  if(a==="clear"){clearFilters();return;}
  if(a==="merged")$("#mergeSel").value="merged";
  else{
    if(/^(merged|on:)/.test($("#mergeSel").value))$("#mergeSel").value="pending";
    $("#unmergedOnly").setAttribute("aria-pressed","true");
    if(a==="dirty")$("#dirtyOnly").setAttribute("aria-pressed","true");
  }
  render();
});
$("#attn").addEventListener("click",e=>{
  const c=e.target.closest("[data-attn]");if(!c)return;
  if(c.dataset.attn==="dirty"){
    if(/^(merged|on:)/.test($("#mergeSel").value))$("#mergeSel").value="pending";
    $("#dirtyOnly").setAttribute("aria-pressed","true");render();
  }
});
$("#authorSel").addEventListener("change",render);
$("#brSel").addEventListener("change",render);
$("#mergeSel").addEventListener("change",render);
$("#expandAll").addEventListener("click",e=>{allExpanded=!allExpanded;
  e.currentTarget.setAttribute("aria-pressed",allExpanded?"true":"false");
  document.querySelectorAll(".svc").forEach(d=>d.open=allExpanded)});
// remember which cards are open across data refreshes and reloads
document.addEventListener("toggle",e=>{if(e.target.open&&e.target.matches(".svc"))fillCard(e.target);},true);
document.addEventListener("keydown",e=>{ // "/" jumps to the filter
  if(e.key!=="/"||e.ctrlKey||e.metaKey||e.altKey||$("#barwrap").hidden||document.querySelector("dialog[open]")||e.target.closest("input,textarea,select"))return;
  e.preventDefault();$("#q").focus();
});
document.addEventListener("toggle",e=>{
  const d=e.target;if(!d.classList||!d.classList.contains("svc"))return;
  const h=d.querySelector("summary h2");if(!h)return;
  const key=(d.classList.contains("brcard")?"branch:":"service:")+h.textContent;
  if(d.open)openKeys.add(key);else openKeys.delete(key);
  saveState();
},true);
async function post(url,body,ms=10000){
  const ctl=new AbortController();const to=setTimeout(()=>ctl.abort(),ms);
  try{
    const r=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json","X-Wt-Token":(document.querySelector('meta[name="wt-token"]')||{}).content||""},body:JSON.stringify(body||{}),signal:ctl.signal});
    let j;try{j=await r.json()}catch(e2){return{ok:false,error:"server returned HTTP "+r.status}}
    if(!r.ok)j={ok:false,error:(j&&j.error)||("HTTP "+r.status)}; // non-2xx is always a failure, even if the body claims ok
    return j;
  }catch(e){
    return {ok:false,error:e.name==="AbortError"?"request timed out — the tracker server may be busy":"tracker server not running — open via the Work Tracker server for this action (viewing works without it)"};
  }finally{clearTimeout(to);}
}
function cfgMsg(t){$("#cfgMsg").textContent=t}
function pageJump(e){
  // jumps override leftover filter state so the target is actually visible
  if(/^(merged|on:)/.test($("#mergeSel").value))$("#mergeSel").value="all";
  const b=e.target.closest("[data-br]");
  if(b){wantBr=b.dataset.br;setPage("branches");return;}
  const s=e.target.closest("[data-svc]");
  if(s){$("#q").value=s.dataset.svc;$("#brSel").value="";$("#unmergedOnly").setAttribute("aria-pressed","false");setPage("services");}
}
$("#pgOverview").addEventListener("click",pageJump);
$("#pgActivity").addEventListener("click",pageJump);
$("#pgInsights").addEventListener("click",pageJump);
$("#pgRepo").addEventListener("click",pageJump);
$("#repoSel").addEventListener("change",()=>{renderRepo();saveState();});
// AI insights: pure aggregation of the analyses already in the snapshot — no new claims
function renderInsights(){
  if(!DATA)return;
  const bs=DATA.branch_summaries||{}, ps=DATA.pair_summaries||{};
  const agg=branchAgg("");
  // only my branches get summaries, so only those count towards coverage
  const mineB=new Set((DATA.repos||[]).flatMap(r=>(r.items||[]).filter(i=>i.mine).flatMap(branchesOf)));
  const analyzed=[...mineB].filter(b=>bs[b]).length;
  const outdated=[];
  // freshness contract: summaries carry fp+shas (sha sets), not dates —
  // a pair is outdated when its current sha set differs from the covered one
  for(const k of Object.keys(ps)){
    const v=ps[k]||{};if(!v.summary)continue;
    const ix=k.indexOf("::");if(ix<0)continue;
    const svc=k.slice(0,ix), br=k.slice(ix+2);
    const r=(DATA.repos||[]).find(x=>x.name===svc);if(!r)continue;
    const cur=new Set();
    for(const i of (r.items||[]))if(i.mine&&branchesOf(i)[0]===br)cur.add(i.sha); // same grouping as the server
    const covered=new Set(v.shas||[]);
    if(cur.size&&[...cur].some(s=>!covered.has(s)))
      outdated.push({svc,br,last:(v.ts||"").slice(0,10),newest:""});
  }
  const recent=Object.entries(bs).sort((a,b)=>(b[1].ts||"").localeCompare(a[1].ts||"")).slice(0,10);
  $("#insList").innerHTML=
    `<div class="ovcard"><div class="ovhead">Analysis coverage<span class="hint">what the agent has summarized so far</span></div>
      <div class="ovrow"><span class="sv">${analyzed}/${mineB.size} of your branches have a summary · ${Object.keys(ps).length} service–branch pairs · ${outdated.length} outdated</span></div></div>`+
    (recent.length?`<div class="ovcard"><div class="ovhead">Recent branch insights</div>`+
      recent.map(([b,v])=>`<div class="ovrow"><span class="nm" data-br="${esc(b)}" title="view branch">${esc(b)}</span>
        <span class="sv">${esc(v.summary||"")} <span class="chip">${esc((v.ts||"").slice(0,10))}</span></span></div>`).join("")+"</div>":"")+
    (outdated.length?`<div class="ovcard"><div class="ovhead">Outdated analyses<span class="hint">new commits landed after the summary was written — re-analyze from the Branches or Services page</span></div>`+
      outdated.slice(0,15).map(o=>`<div class="ovrow"><span class="nm" data-svc="${esc(o.svc)}" title="view service">${esc(o.svc)}</span>
        <span class="sv">${esc(o.br)} · new commits since summary ${esc(o.last)}</span></div>`).join("")+"</div>":"");
}
function renderRepoList(){
  if(!DATA)return;
  const sel=$("#repoSel"),repos=DATA.repos||[];
  const cur=sel.value||S.selectedRepo||""; // keep the user's repo across re-renders/reloads
  sel.innerHTML=repos.map(r=>`<option value="${esc(r.name)}">${esc(r.name)}</option>`).join("");
  if(repos.some(r=>r.name===cur))sel.value=cur;
  renderRepo();
}
function renderRepo(){
  if(!DATA)return;
  const r=repoView().find(x=>x.name===$("#repoSel").value);
  const el=$("#repoDetail");
  if(!r){el.innerHTML='<div class="empty">No data for this repository.</div>';return;}
  const brCount=new Map();
  for(const i of r.items)for(const b of branchesOf(i))brCount.set(b,(brCount.get(b)||0)+1);
  const brs=Array.from(brCount.entries()).sort((a,b)=>b[1]-a[1]);
  el.innerHTML=
    `<div class="ovcard"><div class="ovhead">${esc(r.name)}<span class="hint">on ${esc(r.branch||"(detached)")}${r.dirty?" · "+r.dirty_count+" local change"+(r.dirty_count>1?"s":""):""}${r.stash?" · "+r.stash+" stash":""}</span></div>
      <div class="ovrow"><span class="sv">${r.items.length} unmerged commit${r.items.length===1?"":"s"} · last ${esc(lastDate(r)||"?")}${r.truncated?" · list capped":""}${r.error?` · <span class="chip dirty">scan error</span>`:""}${r.stale?` · <span class="chip">stale record</span>`:""}</span></div>
      ${(r.checkouts||[]).length>1?`<div class="ovrow"><span class="sv">${r.checkouts.map(c=>`<span class="chip">${esc(c)}</span>`).join(" ")}</span></div>`:""}</div>`+
    (brs.length?`<div class="ovcard"><div class="ovhead">Branches with unmerged work<span class="hint">click one to view it across services</span></div>`+
      brs.map(([b,n])=>`<div class="ovrow"><span class="nm" data-br="${esc(b)}" title="view branch">${esc(b)}</span>
        <span class="sv"><span class="chip">${n} commit${n>1?"s":""}</span></span></div>`).join("")+"</div>":"")+
    ((r.merged_branches||[]).length?`<div class="ovcard"><div class="ovhead">Merged to ${BL}<span class="hint">same-named branches — name-based, not proof of shared history</span></div>
      <div class="ovrow"><span class="sv">${r.merged_branches.map(b=>`<span class="chip mergedchip">${esc(b)}</span>`).join(" ")}</span></div></div>`:"")+
    (r.items.length?`<div class="ovcard"><div class="ovhead">Recent unmerged commits</div>`+
      r.items.slice(0,15).map(i=>{const b0=branchesOf(i)[0];return `<div class="ovrow">
        <span class="dt">${esc((i.date||"").slice(0,16))}</span>
        <span class="sv">${esc(i.subject||"")}${b0?` <span class="chip">${esc(b0)}</span>`:""}</span></div>`;}).join("")+
      (r.items.length>15?`<div class="more">+${r.items.length-15} more — see the Services page</div>`:"")+"</div>":"")+
    ((r.merged_recent||[]).length?`<div class="ovcard"><div class="ovhead">Recent ${BL} commits<span class="hint">already on ${BL} — not merge events</span></div>`+
      r.merged_recent.slice(0,8).map(m=>`<div class="ovrow">
        <span class="dt">${esc((m.date||"").slice(0,16))}</span>
        <span class="sv">${esc(m.subject||"")}</span></div>`).join("")+"</div>":"");
}
// activity timeline: derived ONLY from git data already in the snapshot (item dates
// + merged_recent) — nothing is invented, per the review's no-fabricated-history rule.
function renderActivity(){
  if(!DATA)return;
  const evs=[];
  for(const r of repoView()){
    for(const i of (r.items||[]))evs.push({d:i.date,t:"commit",repo:r.name,s:i.subject});
    // backend query is `log origin/production --no-merges`: these are non-merge
    // commits already ON production, not merge events — label them accordingly
    for(const m of (r.merged_recent||[]))evs.push({d:m.date,t:"prod",repo:r.name,s:m.subject});
  }
  evs.sort((a,b)=>(b.d||"").localeCompare(a.d||""));
  const byDay=new Map();
  for(const e of evs){const day=(e.d||"?").slice(0,10);
    if(!byDay.has(day))byDay.set(day,[]);byDay.get(day).push(e);}
  const days=Array.from(byDay.entries()).slice(0,30); // newest 30 active days
  $("#actList").innerHTML=days.length?days.map(([day,list])=>
    `<div class="ovcard"><div class="ovhead">${esc(day)}<span class="hint">${list.length} event${list.length>1?"s":""}</span></div>`+
    list.slice(0,12).map(e=>`<div class="ovrow">
      <span class="dt">${esc((e.d||"").slice(11,16))}</span>
      <span class="nm" data-svc="${esc(e.repo)}" title="view ${esc(e.repo)}">${esc(e.repo)}</span>
      <span class="sv">${e.t==="prod"?'<span class="chip mergedchip">on '+BL+'</span>':'<span class="chip">commit</span>'} <span style="flex:1;min-width:0">${esc(e.s||"")}</span></span>
    </div>`).join("")+
    (list.length>12?`<div class="more">+${list.length-12} more that day</div>`:"")+"</div>").join("")
    :'<div class="empty">No dated activity in the snapshot.</div>';
}
async function renderHistory(){
  const el=$("#histList");
  el.innerHTML='<div class="more">Loading…</div>';
  try{
    const r=await fetch("/api/scans",{cache:"no-store"});
    if(!r.ok)throw new Error("HTTP "+r.status);
    const j=await r.json();
    const scans=(j.scans||[]).slice().reverse(); // newest first
    el.innerHTML=scans.length?`<div class="ovcard"><div class="ovhead">Full scans<span class="hint">all authors — newest first</span></div>`+
      scans.map(s=>`<div class="ovrow">
        <span class="dt">${esc(s.ts||"")}</span>
        <span class="sv">${s.repos} repos · ${s.commits} unmerged commits (all authors) · ${s.secs}s${s.errors?` · <span class="chip dirty">${s.errors} error${s.errors>1?"s":""}</span>`:""}${s.kept_stale?` · ${s.kept_stale} kept stale`:""}</span>
      </div>`).join("")+"</div>"
      :'<div class="empty">No scans recorded yet — the next scan (or a git hook) will add one.</div>';
  }catch(e){el.innerHTML='<div class="empty">Scan history unavailable — open via the Work Tracker server.</div>';}
}
// ---- root folder: browse with the in-page folder list ----
let brParent=null,cfgRoot="",savedRoot="",savedFilter="",savedBase="";
function showRoot(){$("#cfgRootShown").textContent=cfgRoot||"(not set)";}
async function loadRemotes(){
  if(!cfgRoot)return;
  try{
    const r=await (await fetch("/api/remotes?path="+encodeURIComponent(cfgRoot),{cache:"no-store"})).json();
    $("#remoteOpts").innerHTML=(r.remotes||[]).map(x=>'<option value="'+esc(x)+'">').join("");
  }catch(e){}
}
async function brLoad(p){
  const box=$("#brList");
  try{
    const r=await fetch("/api/ls?path="+encodeURIComponent(p||""),{cache:"no-store"});
    if(!r.ok)throw new Error("HTTP "+r.status);
    const j=await r.json();
    brParent=j.parent;$("#brPath").value=j.path||"";$("#brPath").dataset.cur=j.path||"";
    const n=j.dirs.filter(d=>d.repo).length;
    $("#brInfo").textContent=!j.path?"Pick a drive.":j.repo?"This folder is itself a git repo.":n+" git repo"+(n===1?"":"s")+" directly inside this folder.";
    box.innerHTML=(j.error?'<span style="color:var(--muted)">'+esc(j.error)+'</span>':"")+
      (j.dirs.length?j.dirs.map(d=>'<div><a href="#" class="brGo" data-p="'+esc(d.path)+'">'+esc(d.name)+'</a>'+(d.repo?' <span style="color:var(--muted);font-size:.75rem">git repo</span>':"")+'</div>').join(""):'<span style="color:var(--muted)">No subfolders.</span>');
  }catch(e){box.innerHTML='<span style="color:var(--muted)">Needs the tracker server.</span>';}
}
$("#cfgBrowse").addEventListener("toggle",e=>{if(e.target.open&&!$("#brList").children.length)brLoad(cfgRoot||"");});
$("#brList").addEventListener("click",e=>{const a=e.target.closest(".brGo");if(!a)return;e.preventDefault();brLoad(a.dataset.p);});
$("#brUp").addEventListener("click",()=>{if(brParent!==null)brLoad(brParent);});
$("#brPath").addEventListener("keydown",e=>{if(e.key==="Enter")brLoad(e.target.value.trim());});
$("#brUse").addEventListener("click",()=>{
  const c=$("#brPath").dataset.cur||"";
  if(!c){cfgMsg("Open a folder first.");return;}
  cfgRoot=c;showRoot();loadRemotes();
  cfgMsg("Root folder set — click Save settings to start tracking it.");
});
// ---- background activity modal ----
const actDlg=$("#actDlg");let actTimer=0;
async function renderAct(){
  try{
    const a=await (await fetch("/api/activity",{cache:"no-store"})).json(),p=a.progress||{},busy=p.state&&p.state!=="idle";
    const li=(t,arr)=>"<h4>"+t+" ("+arr.length+")</h4>"+(arr.length?"<ul>"+arr.map(x=>"<li>"+esc(x)+"</li>").join("")+"</ul>":'<div style="color:var(--muted)">none</div>');
    $("#actBody").innerHTML=
      "<div><b>Now:</b> "+(busy?esc(p.state)+(p.current?" — "+esc(p.current):"")+(p.detail?" — "+esc(p.detail):"")+(p.total?" ("+p.done+"/"+p.total+")":""):"idle")+"</div>"
      +(p.total?'<progress max="'+p.total+'" value="'+p.done+'" style="width:100%"></progress>':"")
      +"<div><b>Hook worker:</b> "+(a.worker?"running":"not running (starts on the next commit, merge or push)")+" · <b>Dashboard analysis:</b> "+(a.analysis?"running":"idle")+"</div>"
      +li("Scanning now",a.scanning||[])+li("Waiting in line (starts ~"+a.debounce+"s after the last commit)",a.waiting||[])
      +"<h4>Recent worker log</h4><pre>"+esc((a.log||[]).join("\n")||"nothing yet")+"</pre>";
  }catch(e){$("#actBody").textContent="Activity unavailable.";}
}
function openAct(){actDlg.showModal();renderAct();clearInterval(actTimer);actTimer=setInterval(renderAct,2000);}
$("#progChip").addEventListener("click",openAct);
$("#progChip").addEventListener("keydown",e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();openAct();}});
actDlg.addEventListener("close",()=>clearInterval(actTimer));
$("#actClose").addEventListener("click",()=>actDlg.close());
// ---- merge a feature branch into an environment / base branch; services run side by side ----
const mgDlg=$("#mergeDlg");let mgCtx=null,mgTimer=0,mgSig="",mgListSig="",mgSel="",mgPin=false,mgSeq=0,mgJobs=[],mgJob={state:"idle"};
const mgDraft={}, mgIsOpen=j=>["queued","working","review","pushing"].includes(j.state), mgBusy=()=>mgJobs.some(mgIsOpen);
const mgChip=j=>'<span class="chip '+(j.state==="done"?"mergedchip":j.state==="review"||j.state==="failed"?"dirty":"")+'">'+({queued:"waiting",working:"merging…",review:"needs your review",pushing:"pushing…",done:"pushed ✓",failed:"stopped"})[j.state]+'</span>';
function mgRows(){ // services where this branch still has commits the target lacks
  const {br,env,repo}=mgCtx;
  return ((DATA&&DATA.repos)||[]).filter(r=>!repo||r.name===repo).map(r=>({r,t:env})).filter(({r,t})=>
    (r.envs||[]).includes(t)&&(r.items.some(i=>branchesOf(i).includes(br)&&!(i.on||[]).includes(t))||isBehind(r,br,t)));
}
function mgList(){
  $("#mgTitle").textContent=mgCtx?"Merge "+mgCtx.br+(mgCtx.env?" into "+mgCtx.env:""):"Merges";
  const rows=mgCtx?mgRows().map(x=>({...x,j:mgJobs.filter(j=>j.repo===x.r.name&&j.source===mgCtx.br&&j.target===x.t).pop()})):[];
  const fresh=rows.filter(({j})=>!j||j.state==="failed").length;
  $("#mgList").innerHTML=!mgCtx?"":(rows.map(({r,t,j})=>'<div class="ovrow"><b>'+esc(r.name)+'</b><span class="chip">→ '+esc(t)+'</span>'+(j?mgChip(j):"")+
    (j&&mgIsOpen(j)?"":'<button class="miniBtn mgStart'+(j&&j.state==="done"?"":" mgFresh")+'" data-repo="'+esc(r.name)+'" data-target="'+esc(t)+'">'+(!j?"Merge into "+esc(t):j.state==="done"?"Merge again":"Try again")+'</button>')+'</div>').join("")
    ||'<div class="more">Nothing left to merge here.</div>')+(fresh>1?'<button class="miniBtn mgAll">Merge all '+fresh+' services</button>':"");
  $("#mgJobs").innerHTML=mgJobs.length?'<h4>All merges</h4>'+mgJobs.map(j=>'<div class="ovrow'+(j.id===mgSel?" sel":"")+'"><b>'+esc(j.repo)+'</b><span>'+esc(j.source)+' → '+esc(j.target)+'</span>'+mgChip(j)+
    '<span class="more">'+esc(j.state==="done"?j.commit||"":mgIsOpen(j)&&j.state!=="review"?j.detail||"":"")+'</span><button class="miniBtn mgOpen" data-id="'+esc(j.id)+'">'+(j.state==="review"?"Review":"Show")+'</button></div>').join(""):"";
}
// laid out like VS Code's inline conflicts: actions on top, current green, incoming blue
function mgHunk(h,f,i){
  const badge=h.by==="ai"?(h.sure?'<span class="chip mergedchip">AI proposal</span>':'<span class="chip dirty">AI is not sure</span>')
    :h.by==="saved"?'<span class="chip mergedchip">approved before</span>':h.by==="you"?'<span class="chip mergedchip">edited by you</span>':'<span class="chip dirty">needs you</span>';
  const picks=[["ours","Accept Current"],["theirs","Accept Incoming"],["both","Accept Both"]].concat(h.ai!=null?[["ai","Accept AI proposal"]]:[],[["none","Remove both"]]);
  const code=(cls,t)=>t?'<pre class="'+cls+'">'+esc(t.replace(/\n$/,""))+'</pre>':"";
  return '<div class="mgHunk"><div class="mgBar">'+picks.map(([k,t])=>'<button class="mgPick" data-k="'+k+'">'+t+'</button>').join('<i>|</i>')+'<span class="more">line '+h.line+'</span></div>'+
    code("ctx",h.before)+
    '<div class="mgLbl cur">Current change — '+esc(mgJob.target)+'</div>'+(code("cur",h.ours)||'<pre class="cur"><i>(nothing)</i></pre>')+
    '<div class="mgLbl inc">Incoming change — '+esc(mgJob.source)+'</div>'+(code("inc",h.theirs)||'<pre class="inc"><i>(nothing)</i></pre>')+
    '<div class="mgLbl res">Result '+badge+' '+(h.warnings||[]).map(w=>'<span class="chip dirty">⚠ '+esc(w)+'</span>').join(" ")+' <span>'+esc(h.why||"")+'</span></div>'+
    '<textarea aria-label="Resolved text" spellcheck="false" wrap="off" data-f="'+f+'" data-h="'+i+'"'+(h.text===null?' data-todo="1" placeholder="Not resolved yet: accept a side above or type the result"':"")+' rows="'+Math.min(24,Math.max(2,(h.text||"").split("\n").length))+'">\n'+esc(h.text||"")+'</textarea>'+
    code("ctx",h.after)+'</div>';
}
function mgDiff(d){ // one collapsible block per file, added lines green and removed ones red
  return String(d||"").split(/^(?=diff --git )/m).filter(Boolean).map(f=>'<details><summary>'+esc((f.match(/^diff --git a\/(.+?) b\//)||[,"changes"])[1])+'</summary><pre>'+
    f.split("\n").map(l=>/^\+(?!\+\+ )/.test(l)?'<span class="add">'+esc(l)+'</span>':/^-(?!-- )/.test(l)?'<span class="del">'+esc(l)+'</span>':/^@@/.test(l)?'<span class="hd">'+esc(l)+'</span>':'<span>'+esc(l)+'</span>').join("")+'</pre></details>').join("");
}
function mgTexts(){
  const texts=mgJob.files.map(f=>f.hunks.map(()=>null));
  mgDlg.querySelectorAll("textarea").forEach(t=>{if(!t.dataset.todo)texts[t.dataset.f][t.dataset.h]=t.value;});
  return texts;
}
function mgShow(){
  const j=mgJob,el=$("#mgJob"),name=esc((j.repo||"")+": "+(j.source||"")+" → "+(j.target||""));
  if(["queued","working","pushing"].includes(j.state))el.innerHTML='<div><b>'+name+'</b> — '+esc(j.detail||j.state)+'…</div>'+(j.state!=="pushing"?'<button class="miniBtn mgCancel">Cancel</button>':"");
  else if(j.state==="failed")el.innerHTML='<div class="err" style="white-space:pre-wrap;overflow-wrap:anywhere"><b>'+name+'</b> — '+esc(j.error||"failed")+'</div>';
  else if(j.state==="done")el.innerHTML='<div><span class="chip mergedchip">pushed ✓</span> <b>'+name+'</b> — commit '+esc(j.commit||"")+' is on origin/'+esc(j.target)+'</div>'+((j.hooked||[]).length?'<div>Your commit hooks also changed: '+esc(j.hooked.join(", "))+'</div>':"");
  else if(j.state==="review")el.innerHTML='<div><b>'+name+'</b> — nothing is pushed until you approve.</div>'+
    (j.note?'<div class="err">'+esc(j.note)+'</div>':"")+
    (j.files.length?j.files.map((f,n)=>'<h4>'+esc(f.path)+' <button class="miniBtn mgEdit" data-f="'+n+'" title="Opens this file with its open conflicts marked">Open in editor</button> <button class="miniBtn mgResolve" data-f="'+n+'" title="After saving in the editor: use that version here">Resolve from editor</button></h4>'+(f.problem?'<div class="err">'+esc(f.problem)+'</div>':"")+f.hunks.map((h,i)=>mgHunk(h,n,i)).join("")).join(""):j.fix?'<h4>A commit hook blocked this merge. The AI made this fix and the hooks now pass:</h4>'+mgDiff(j.fix).replaceAll("<details>","<details open>"):'<div>No conflicts.</div>')+
    '<h4>'+(j.fix?"The whole merge":"Everything git merged by itself")+'</h4><pre>'+esc(j.stat||"nothing")+'</pre>'+mgDiff(j.diff)+''+
    '<div id="mgErr" class="err" role="alert"></div><div><button id="mgApprove" class="miniBtn primary">Approve and push to origin/'+esc(j.target)+'</button> <button class="miniBtn mgCancel">Reject</button></div>';
  else el.innerHTML="";
  const d=mgDraft[j.id];
  if(j.state==="review"&&d&&d.rev===j.rev)el.querySelectorAll("textarea").forEach(t=>{const x=(d.texts[t.dataset.f]||[])[t.dataset.h];if(x!=null){t.value=x;delete t.dataset.todo;}});
}
async function mgPoll(){
  const seq=++mgSeq,get=u=>fetch(u,{cache:"no-store"}).then(r=>r.json());
  try{
    const l=await get("/api/merge");if(seq!==mgSeq)return;
    mgJobs=l.jobs||[];
    const need=mgJobs.filter(j=>j.state==="review").length,run=mgJobs.filter(mgIsOpen).length-need,nav=$("#mgNav");
    nav.style.display=need+run?"":"none";
    nav.textContent="Merges: "+[need?need+" to review":"",run?run+" in progress":""].filter(Boolean).join(", ");
    if(!mgDlg.open)return;
    // stay on the chosen merge; once it is pushed, move on to the next one that needs a review
    const cur=mgJobs.find(j=>j.id===mgSel);
    const s=cur&&(mgPin||cur.state!=="done")?cur:mgJobs.find(j=>j.state==="review")||cur||mgJobs.find(mgIsOpen)||mgJobs[mgJobs.length-1];
    mgSel=s?s.id:"";
    const lsig=JSON.stringify([mgJobs,mgSel]);
    if(lsig!==mgListSig){mgListSig=lsig;mgList();}
    const sig=s?[s.id,s.state,s.detail,s.rev].join("|"):"";
    if(sig===mgSig)return; // leave the review alone while it is being edited
    const full=s?await get("/api/merge?id="+s.id):{state:"idle"};
    if(seq!==mgSeq)return;
    if(mgJob.state==="review")mgDraft[mgJob.id]={rev:mgJob.rev,texts:mgTexts()}; // typed text survives a look at another merge
    mgSig=sig;mgJob=full;mgShow();
  }catch(e){}
}
function mgLoop(){ // keeps the sidebar count alive after the dialog is closed
  clearTimeout(mgTimer);
  mgPoll().finally(()=>{clearTimeout(mgTimer);if(mgDlg.open||mgBusy())mgTimer=setTimeout(mgLoop,mgDlg.open?1500:5000);});
}
function openMerge(ctx){
  mgCtx=ctx;mgSig=mgListSig="";$("#mgStartErr").textContent="";mgList();if(!mgDlg.open)mgDlg.showModal();
  mgLoop();
}
$("#mgNav").addEventListener("click",()=>openMerge(null));
$("#mgClose").addEventListener("click",()=>mgDlg.close());
mgDlg.addEventListener("input",e=>{if(e.target.matches("textarea"))delete e.target.dataset.todo;});
mgDlg.addEventListener("click",async e=>{
  const b=e.target.closest("button");if(!b)return;
  if(b.matches(".mgStart,.mgAll")){
    const todo=(b.matches(".mgAll")?[...mgDlg.querySelectorAll(".mgFresh")]:[b]).map(x=>({repo:x.dataset.repo,source:mgCtx.br,target:x.dataset.target})),errs=[];
    mgDlg.querySelectorAll(".mgStart,.mgAll").forEach(x=>{x.disabled=true;});
    for(const t of todo){const r=await post("/api/merge",t);if(!r.ok)errs.push(r.error||t.repo+": could not start");}
    $("#mgStartErr").textContent=errs.join(" · ");
    if(mgJob.state!=="review"){mgSel="";mgPin=false;}
    mgListSig="";mgLoop();
  }else if(b.matches(".mgOpen")){mgSel=b.dataset.id;mgPin=true;mgLoop();}
  else if(b.matches(".mgPick")){
    const t=b.closest(".mgHunk").querySelector("textarea"),h=mgJob.files[t.dataset.f].hunks[t.dataset.h],k=b.dataset.k;
    t.value=k==="both"?h.ours+h.theirs:k==="none"?"":h[k];delete t.dataset.todo;
  }else if(b.matches(".mgCancel")){b.disabled=true;mgPin=false;await post("/api/merge/cancel",{id:mgJob.id});mgLoop();}
  else if(b.matches(".mgEdit,.mgResolve")){
    const r=await post(b.matches(".mgEdit")?"/api/merge/open":"/api/merge/resolve",{id:mgJob.id,file:+b.dataset.f,texts:mgTexts()});
    $("#mgErr").textContent=r.ok?"":r.error||"could not do that";
    if(!r.ok)$("#mgErr").scrollIntoView({block:"nearest"});else mgLoop(); // redraws only when the editor's version was taken over
  }
  else if(b.id==="mgApprove"){
    b.disabled=true;
    const r=await post("/api/merge/approve",{id:mgJob.id,texts:mgTexts()});
    if(!r.ok){b.disabled=false;$("#mgErr").textContent=r.error||"could not approve";return;}
    mgPin=false;mgLoop();
  }
});
document.addEventListener("click",e=>{
  const b=e.target.closest(".mergeTo");if(!b)return;
  e.preventDefault();e.stopPropagation(); // the chip sits inside a card's clickable header
  openMerge({br:b.dataset.br,env:b.dataset.env,repo:b.dataset.repo});
},true);
if(location.protocol!=="file:")mgPoll().then(()=>{if(mgBusy())openMerge(null);}); // a review survives a reload
// ---- delete branches that are on every base branch ----
const prDlg=$("#pruneDlg");let prArmed=false,prBusy=false;
const prPicked=()=>[...prDlg.querySelectorAll(".prRow:not([hidden]) .prOne:checked")];
function prSync(){ // any change asks for the second click again
  prArmed=false;const n=prPicked().length,b=$("#prGo");
  b.disabled=!n||prBusy;b.textContent=prBusy?"Deleting…":n?"Delete "+n+" branch"+(n>1?"es":""):"Nothing selected";
  prDlg.querySelectorAll(".prRow").forEach(r=>{const o=[...r.querySelectorAll(".prOne")],k=o.filter(x=>x.checked).length,a=r.querySelector(".prAll");a.checked=k===o.length;a.indeterminate=k>0&&k<o.length;});
}
function prFilter(){
  const q=$("#prQ").value.trim();
  prDlg.querySelectorAll(".prRow").forEach(r=>{r.hidden=!matches(r.dataset.text,q);});prSync();
}
async function prLoad(){
  $("#prList").innerHTML='<div class="more">Looking for merged branches…</div>';$("#prGo").disabled=true;
  let d;try{d=await fetch("/api/prune",{cache:"no-store"}).then(r=>r.json());}catch(e){$("#prList").innerHTML='<div class="err">The tracker server did not answer.</div>';return;}
  const by=new Map(),pend={};
  for(const r of (DATA&&DATA.repos)||[])for(const i of r.items)for(const b of branchesOf(i))(pend[b]=pend[b]||new Set()).add(r.name);
  for(const r of d.repos||[])for(const b of r.branches){if(!by.has(b.branch))by.set(b.branch,[]);by.get(b.branch).push({r,b});}
  $("#prList").innerHTML=(d.repos||[]).filter(r=>r.error).map(r=>'<div class="err">'+esc(r.repo+": "+r.error)+'</div>').join("")+
    ([...by].map(([name,l])=>{
      const late=[...new Set(l.flatMap(x=>x.b.late))],still=[...(pend[name]||[])].filter(s=>!l.some(x=>x.r.repo===s)),empty=l.some(x=>x.b.empty);
      const warn=(late.length?'<span class="chip dirty" title="'+esc(l.filter(x=>x.b.late.length).map(x=>x.r.repo+": "+x.b.late.join(", ")).join("; "))+'">not merged into '+esc(late.join(", "))+'</span>':"")+
        (still.length?'<span class="chip dirty" title="'+esc(still.join(", "))+'">still pending in '+still.length+' other service'+(still.length>1?"s":"")+'</span>':"")+
        (empty?'<span class="chip dirty" title="'+esc(l.filter(x=>x.b.empty).map(x=>x.r.repo).join(", "))+': no merge commit found, so it was either just created from a base branch or fast-forwarded into it">maybe brand new</span>':"");
      return '<div class="ovrow prRow"'+(warn?"":' data-safe="1"')+' data-text="'+esc(name+" "+l.map(x=>x.r.repo+" "+x.b.who).join(" "))+'"><label><input type="checkbox" class="prAll"> <b>'+esc(name)+'</b></label>'+warn+'<div class="prSvcs">'+
        l.map(({r,b})=>'<label title="'+esc("On "+r.bases.join(" and ")+". Last commit "+b.date+" by "+b.who)+'"><input type="checkbox" class="prOne" data-repo="'+esc(r.repo)+'" data-branch="'+esc(name)+'" data-sha="'+esc(b.sha)+'" data-local="'+esc(b.local)+'"> '+esc(r.repo)+' <span class="more">'+esc(b.date+" "+b.who+(b.sha?"":", only on this computer"))+'</span></label>').join("")+'</div></div>';
    }).join("")||'<div class="more">No merged branches to clean up.</div>');
  prFilter();
}
$("#pruneBtn").addEventListener("click",()=>{$("#prWhat").textContent="These branches are fully contained in "+BL+", so deleting them loses no commit. They are deleted from origin for everyone, and from this computer. Environment and base branches are never listed.";$("#prMsg").textContent="";if(!prDlg.open)prDlg.showModal();if(!prBusy)prLoad();});
$("#prClose").addEventListener("click",()=>prDlg.close());
$("#prQ").addEventListener("input",prFilter);
$("#prSafe").addEventListener("click",()=>{prDlg.querySelectorAll('.prRow[data-safe]:not([hidden]) .prOne').forEach(x=>{x.checked=true;});prSync();});
$("#prList").addEventListener("change",e=>{if(e.target.matches(".prAll"))e.target.closest(".prRow").querySelectorAll(".prOne").forEach(x=>{x.checked=e.target.checked;});prSync();});
$("#prGo").addEventListener("click",async()=>{
  const items=prPicked().map(x=>({repo:x.dataset.repo,branch:x.dataset.branch,sha:x.dataset.sha,local:x.dataset.local}));
  if(!prArmed){prArmed=true;$("#prGo").textContent="Click again to delete "+items.length+" in "+new Set(items.map(i=>i.repo)).size+" service(s)";return;}
  prBusy=true;prSync();
  const r=await post("/api/prune",{items},900000),bad=(r.results||[]).filter(x=>x.error);
  prBusy=false;
  $("#prMsg").textContent=r.ok?[(r.results.length-bad.length)+" deleted."].concat(bad.map(x=>x.repo+" / "+x.branch+": "+x.error)).join("\n"):r.error;
  prLoad();
});
// ---- workspaces ----
async function loadWorkspaces(){
  try{
    const r=await (await fetch("/api/workspaces",{cache:"no-store"})).json();
    $("#wsList").innerHTML=(r.list||[]).map(n=>'<div style="display:flex;gap:8px;align-items:center"><b>'+esc(n)+'</b>'+(n===r.current?'<span style="color:var(--muted)">(this window)</span>':'<button class="miniBtn wsOpen" data-n="'+esc(n)+'">Open</button>')+'</div>').join("")||'<span style="color:var(--muted)">No other workspaces yet.</span>';
  }catch(e){}
}
async function openWs(n){
  cfgMsg("Opening workspace…");
  const r=await post("/api/workspace",{name:n});
  cfgMsg(r.ok&&r.error?r.error:r.ok?"Opened “"+n+"” in a new window"+(r.shortcut?" — a Desktop shortcut was added.":"."):"Could not open: "+(r.error||"?"));
  loadWorkspaces();
}
$("#wsList").addEventListener("click",e=>{const b=e.target.closest(".wsOpen");if(b)openWs(b.dataset.n);});
$("#wsNew").addEventListener("click",()=>{const n=$("#wsName").value.trim();if(!n){cfgMsg("Type a workspace name first.");return;}$("#wsName").value="";openWs(n);});
$("#cfgHooks").addEventListener("click",async()=>{
  cfgMsg("Installing git hooks…");
  const r=await post("/api/hooks",{});
  cfgMsg(r.ok?"Hooks installed in "+r.repos+" repo"+(r.repos===1?"":"s")+" ("+r.files+" new hook file"+(r.files===1?"":"s")+") — commits, merges and pushes now refresh the tracker.":"Could not install hooks: "+(r.error||"?"));
});
const showApi=()=>{const a=$("#cfgAgent").value;$("#apiBox").hidden=a!=="api";$("#apiBox").style.display=a!=="api"?"none":"flex";$("#cfgTest").hidden=a==="none";};
$("#cfgAgent").addEventListener("change",showApi);
$("#cfgTest").addEventListener("click",async()=>{
  const s=await post("/api/config",{agent:$("#cfgAgent").value,api_url:$("#cfgApiUrl").value.trim(),api_model:$("#cfgApiModel").value.trim(),api_key:$("#cfgApiKey").value,root:cfgRoot});
  if(!s.ok){cfgMsg("Save failed: "+(s.error||"?"));return;}
  cfgMsg("Testing…");
  const r=await post("/api/test-agent",{});
  cfgMsg(r.ok?"The AI answered: "+r.reply:"AI test failed: "+r.error);
  loadConfig();
});
$("#cfgSave").addEventListener("click",async()=>{
  const filt=$("#cfgRemote").value.trim();
  const res=await post("/api/config",{agent:$("#cfgAgent").value,api_url:$("#cfgApiUrl").value.trim(),api_model:$("#cfgApiModel").value.trim(),api_key:$("#cfgApiKey").value,remote_filter:filt,base_branch:$("#cfgBase").value.trim(),merge_ai:$("#cfgMergeAi").checked,merge_base_auto:$("#cfgBaseAuto").checked,merge_review:$("#cfgMergeReview").value,merge_parallel:+$("#cfgMergeParallel").value,source:$("#cfgSource").value,root:cfgRoot});
  if(!res.ok){cfgMsg("Save failed: "+(res.error||"?"));return;}
  const base=$("#cfgBase").value.trim();
  const changed=cfgRoot!==savedRoot||filt!==savedFilter||base!==savedBase;savedRoot=cfgRoot;savedFilter=filt;savedBase=base;
  if(changed)$("#analyzeAll").click(); // new root / remote / base branches => scan it now
  else cfgMsg("Saved. New commits and scans will use these settings.");
});
let analyzePending=false;
$("#analyzeAll").addEventListener("click",async()=>{
  $("#analyzeAll").disabled=true;cfgMsg("Analysis started — this runs in the background, the page refreshes as summaries land…");
  const res=await post("/api/analyze",{});
  if(!res.ok){$("#analyzeAll").disabled=false;cfgMsg("Could not start: "+(res.error||"?"));return;}
  analyzePending=true; // re-enabled when /api/progress reports idle — the endpoint is the source of truth
  cfgMsg("Analysis started in the background.");
});
document.addEventListener("click",e=>{
  const j=e.target.closest(".jumpbr");if(!j)return;
  $("#mergeSel").value="pending";$("#q").value=j.dataset.br;
  window.scrollTo({top:0,behavior:"smooth"});render();
});
document.addEventListener("click",e=>{
  const h=e.target.closest(".brgroup.tog");if(!h)return;
  const body=h.nextElementSibling&&h.nextElementSibling.classList.contains("grpbody")?h.nextElementSibling:h.parentElement.querySelector(".grpbody");
  if(!body)return;
  body.hidden=!body.hidden;
  h.querySelector(".twist").textContent=body.hidden?"▸":"▾";
  if(h.dataset.gk){
    if(body.hidden)grpOpen.delete(h.dataset.gk);else grpOpen.add(h.dataset.gk);
    saveState();
  }
});
document.addEventListener("click",e=>{
  const b=e.target.closest(".moreBtn");if(!b)return;
  e.stopPropagation();
  const rows=[...(b.previousElementSibling||document).querySelectorAll(".fold")];
  const take=rows.slice(0,+b.dataset.step);
  take.forEach(el=>el.classList.remove("fold"));
  if(rows.length>take.length)b.textContent="Load more (+"+(rows.length-take.length)+")";
  else b.remove();
});
document.addEventListener("click",e=>{
  const b=e.target.closest(".copyItem");if(!b)return;
  e.preventDefault();e.stopPropagation();
  if(!DATA)return;
  const only={};if(b.dataset.branch)only.branch=b.dataset.branch;if(b.dataset.svc)only.service=b.dataset.svc;
  copyText(digestText(only),b);
});
document.addEventListener("click",async e=>{
  const b=e.target.closest(".analyzeBtn");if(!b)return;
  e.preventDefault();e.stopPropagation();
  b.disabled=true;b.textContent="…";
  const body={branch:b.dataset.branch};if(b.dataset.repo)body.repo=b.dataset.repo;
  const res=await post("/api/analyze",body);
  if(!res.ok&&res.error!=="analysis already running"){b.disabled=false;b.textContent="failed: "+(res.error||"server unreachable");return;}
  analyzePending=true; // the progress poll re-enables this button when the agent goes idle — same signal as "Analyze now", not a fixed timer
  b.textContent=res.ok?"started — refresh soon":"already running — wait for it";
});
async function loadConfig(){
  try{
    const cr=await fetch("/api/config",{cache:"no-store"});
    if(!cr.ok)throw new Error("HTTP "+cr.status);
    const c=await cr.json();
    const sel=$("#cfgAgent");
    sel.innerHTML=(c.agents||["none"]).map(a=>`<option value="${esc(a)}">${esc(a)}</option>`).join("");
    sel.value=c.agent||"none";
    const found=(c.agents||[]).filter(a=>a!=="none"&&a!=="api");
    $("#agentsFound").textContent=found.length?"AI tools found on this computer: "+found.join(", "):"No AI command-line tool found; you can still use an HTTP API.";
    showApi();$("#cfgApiUrl").value=c.api_url||"";$("#cfgApiModel").value=c.api_model||"";
    $("#cfgApiKey").value="";$("#cfgApiKey").placeholder=c.has_key?"saved (leave blank to keep)":"not needed for local models";
    $("#cfgRemote").value=c.remote_filter||"";$("#cfgBase").value=c.base_branch&&c.base_branch!=="auto"?c.base_branch:"";savedBase=$("#cfgBase").value;
    $("#cfgSource").value=c.source==="local"?"local":"remote";
    $("#cfgMergeAi").checked=!!c.merge_ai;$("#cfgBaseAuto").checked=!!c.merge_base_auto;$("#cfgMergeReview").value=c.merge_review||"always";$("#cfgMergeParallel").value=c.merge_parallel||3;
    cfgRoot=savedRoot=c.root||"";savedFilter=c.remote_filter||"";showRoot();loadRemotes();
    $("#wsCur").textContent=c.workspace||"Default";
    document.title="Work Tracker"+(c.workspace?" — "+c.workspace:"");
    loadWorkspaces();
  }catch(e){ // no server (file://): offer the known agents anyway
    const sel=$("#cfgAgent");
    if(sel&&!sel.options.length)sel.innerHTML=["none"].map(a=>`<option>${a}</option>`).join("");
  }
}
loadConfig();
loadState();
setPage(page);
let lastMtime=0;
let loading=false,gotSnapshot=false;
function validSnapshot(j){ // minimum structure the renderers consume — reject bad shapes before touching DATA
  return !!j&&Array.isArray(j.repos)&&j.repos.every(r=>r&&typeof r.name==="string"&&Array.isArray(r.items)&&r.items.every(i=>i&&typeof i==="object"&&Array.isArray(i.branches)));
}
async function load(){
  if(loading)return; // one load at a time: no out-of-order responses, and pollMeta can't race the initial load
  loading=true;
  const ac=new AbortController(),to=setTimeout(()=>ac.abort(),10000); // a hung fetch must not wedge the guard forever
  try{
    if(location.protocol!=="file:"){ // served: fetch fresh JSON
      const y=window.scrollY; // auto-refresh must not jump the page
      const meta=async()=>{const mr=await fetch("/api/meta",{cache:"no-store",signal:ac.signal});if(!mr.ok)throw new Error("HTTP "+mr.status);return (await mr.json()).mtime;};
      try{
        // bracket the snapshot with meta reads: acknowledge a mtime only when the file did not
        // change underneath us, so lastMtime always matches the loaded snapshot — a scan landing
        // mid-fetch just retries on the next poll instead of freezing on a stale snapshot
        const m0=await meta();
        const res=await fetch("work_status.json?t="+Date.now(),{cache:"no-store",signal:ac.signal});
        if(!res.ok)throw new Error("HTTP "+res.status);
        const j=await res.json();
        const m1=await meta();
        if(m0===m1&&validSnapshot(j)){DATA=j;gotSnapshot=true;lastMtime=m1;render();window.scrollTo(0,y);return;}
        // changed mid-fetch or invalid JSON: nothing acknowledged — fall through to keep-last-good / bundle
      }catch(e){/* a fetch in the chain failed */}
      if(gotSnapshot)return; // keep the last good snapshot — lastMtime was not advanced, so the next poll retries
      if(window.DATA){DATA=window.DATA;render();return;} // bundled fallback only if no valid snapshot ever loaded
    }
    // file:// (no fetch allowed): load work_status.js via a cache-busting <script>
    const s=document.createElement("script");
    s.src="work_status.js?t="+Date.now();
    s.onload=()=>{if(window.DATA){DATA=window.DATA;gotSnapshot=true;render();}else noData();};
    s.onerror=noData;
    document.body.appendChild(s);
  }finally{clearTimeout(to);loading=false;}
}
function noData(){$("#meta").textContent="No scan data yet — open Settings, choose a root folder, then press Save settings."}
load();
if(location.protocol!=="file:"){
  // version in the sidebar; one button that checks, then offers the newer release
  const ub=$("#updBtn");let upd={},ready=false;
  // release notes: shown once per version, before the update or (if not seen then) after it
  const relDlg=$("#relDlg"),relMd=s=>esc(s.replace(/\r/g,"")).replace(/^#+ (.+)$/gm,"<b>$1</b>").replace(/\*\*(.+?)\*\*/g,"<b>$1</b>").replace(/\x60([^\x60]+)\x60/g,"<code>$1</code>")
    .replace(/(?:^[-*] .*(?:\n|$))+/gm,l=>"<ul>"+l.trim().split("\n").map(x=>"<li>"+x.slice(2)+"</li>").join("")+"</ul>");
  const showRel=()=>{
    if(relDlg.open)return;
    $("#relTitle").textContent=upd.newer?"Work Tracker "+upd.latest+" is available":"What's new in "+upd.latest;
    $("#relNotes").innerHTML=relMd(upd.notes||"No release notes.");
    $("#relGo").style.display=upd.newer?"":"none";$("#relGo").textContent=upd.can_install?"Update now":"Open the download page";
    $("#relClose").textContent=upd.newer?"Later":"Close";
    relDlg.showModal();
  };
  $("#relClose").addEventListener("click",()=>relDlg.close());
  $("#relGo").addEventListener("click",()=>{relDlg.close();ub.onclick();});
  relDlg.addEventListener("close",()=>post("/api/release-seen",{version:upd.latest})); // Esc counts too
  setInterval(()=>{if(!ready&&!ub.disabled&&!relDlg.open)checkUpdate();},6*3600*1000); // the app may stay open for days
  const checkUpdate=async manual=>{
    if(manual){ub.disabled=true;ub.textContent="Checking…";}
    upd=await fetch("/api/update"+(manual?"?manual=1":""),{cache:"no-store"}).then(r=>r.json()).catch(()=>({}));
    if(upd.current)$("#ver").textContent="· v"+upd.current;
    ub.disabled=false;
    ub.textContent=upd.newer?"Update to "+upd.latest:!manual?"Check for updates":upd.latest?"Up to date ✓":"Check failed — retry";
    if(upd.newer?manual||upd.seen!==upd.latest:upd.latest&&upd.latest==="v"+upd.current&&upd.seen!==upd.latest)showRel();
  };
  const restart=async()=>{
    ub.disabled=true;ub.textContent="Restarting…";
    const r=await post("/api/restart",{});
    if(!r.ok){ub.textContent=r.error||"Close and reopen to finish";ub.disabled=!r.error;return;}
    for(let i=0;i<60;i++){ // the new version takes over this port, then reload
      await new Promise(done=>setTimeout(done,1000));
      if(i&&await fetch("/api/meta",{cache:"no-store"}).then(x=>x.ok).catch(()=>false))return location.reload();
    }
    ub.textContent="Close and reopen Work Tracker";
  };
  ub.onclick=async()=>{
    if(ready)return restart();
    if(!upd.newer)return checkUpdate(true);
    if(!upd.can_install){window.open(upd.page);return;}
    ub.disabled=true;ub.textContent="Downloading…";
    // not post(): its 10s limit is too short for an exe download
    const r=await fetch("/api/update",{method:"POST",headers:{"X-Wt-Token":(document.querySelector('meta[name="wt-token"]')||{}).content||""},body:"{}"}).then(x=>x.json()).catch(()=>({}));
    ready=!!r.ok;ub.disabled=false;ub.textContent=ready?"Restart now":"Update failed — retry";ub.title=ready?"Restarts into "+upd.latest+" in this window. Closing the app applies it too.":r.error||"";
  };
  checkUpdate();
  // heartbeat: while this tab pings, the server stays up; after the tab closes
  // the pings stop and the server exits by itself (~90s). No bye-on-close:
  // pagehide fires on reload too, which would kill the server mid-refresh.
  setInterval(()=>fetch("/api/alive",{method:"POST",keepalive:true,headers:{"X-Wt-Token":(document.querySelector('meta[name="wt-token"]')||{}).content||""}}).catch(()=>{}),20000);
  // live updates: check the data file's mtime every 15s, reload only when it changed
  // (also doubles as the connection indicator in the sidebar)
  const setLive=ok=>{$("#liveDot").classList.toggle("off",!ok);$("#liveTxt").textContent=ok?"live":"server unreachable";};
  const pollMeta=async()=>{
    if(document.hidden)return;
    try{
      const mr=await fetch("/api/meta",{cache:"no-store"});
      if(!mr.ok)throw new Error("HTTP "+mr.status);
      const m=(await mr.json()).mtime;
      setLive(true);
      if(m&&m!==lastMtime)load(); // lastMtime is confirmed inside load() only after a successful fetch — a failed refresh retries next poll
    }catch(e){setLive(false);}
  };
  pollMeta();
  setInterval(pollMeta,15000);
  // analysis progress chip: what is the agent working on right now
  setInterval(async()=>{
    const c=$("#progChip");
    try{
      const pr=await fetch("/api/progress",{cache:"no-store"});
      if(!pr.ok)throw new Error("HTTP "+pr.status);
      const p=await pr.json();
      if(analyzePending&&(!p.state||p.state==="idle")){analyzePending=false;$("#analyzeAll").disabled=false;document.querySelectorAll(".analyzeBtn[disabled]").forEach(x=>{x.disabled=false;});cfgMsg("Analysis complete.");}
      const fresh=Date.now()-new Date((p.ts||"").replace(" ","T")).getTime()<20*60*1000;
      if(p.state&&p.state!=="idle"&&fresh){
        c.hidden=false;c.classList.remove("off");
        c.textContent=(p.state==="running"?"⚙ analyzing "+p.current:
          p.state==="enriching"?"⚙ summarizing commits in "+p.current:
          "⚙ "+p.state+(p.detail?" — "+p.detail:""))+
          (p.total?"  ("+p.done+"/"+p.total+")":"");
      }else{c.hidden=false;c.classList.remove("off");c.textContent="⚙ Background tasks";}
    }catch(e){c.hidden=false;c.classList.add("off");c.textContent="⚙ progress unavailable";}
  },15000);
}else setInterval(load,300000);

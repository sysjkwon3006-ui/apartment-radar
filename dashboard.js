"use strict";
/*
Apartment Radar dashboard v0.5
- Seoul 25 districts and configured Gyeonggi cities by official LAWD_CD.
- Two independent min/max price and area slider pairs.
- Source review boundary: provisional public filings are NOT independently verified.
- Preliminary scores are computed from observed inputs.
*/
(()=>{
const $=id=>document.getElementById(id);
const S={registry:[],regions:[],meta:{},matches:null,history:null,discovery:null,households:null,discoveryDetails:null,facts:{},units:null,unitsDate:null,primary:[],peers:new Map(),searchRows:[],searchPage:0,detailRequest:0};
const SEARCH_PAGE_SIZE=20;
const ESC=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const meanMed=a=>{const s=a.slice().sort((x,y)=>x-y);if(!s.length)return null;const m=s.length>>1;return s.length%2?s[m]:Math.round((s[m-1]+s[m])*5000)/10000;};
const won=v=>Number.isFinite(v)?v.toLocaleString("ko-KR",{maximumFractionDigits:4})+"억":"검증 필요";
const range=a=>a.length?won(Math.min(...a))+" ~ "+won(Math.max(...a)):"표본 부족";
const regionMapping={"과천":"41290","분당":"41135","판교":"41135","수지":"41465","서초":"11650","강동":"11740","광교":"41117","동탄":"41597","강남":"11680","송파":"11710"};
const unitOK=(area,f)=>Number.isFinite(area)&&area>=f.areaMin&&Math.floor(area)<=f.areaMax;
const approved=c=>ApartmentReview.approvedTypes(c).length>0;
const nameKey=name=>name?.normalize("NFKC").replace(/\s+/g,"");
const apartmentKey=(code,dong,jibun,name)=>JSON.stringify([code,dong,jibun,name]);
const unitKey=row=>JSON.stringify([apartmentKey(row.region_code,row.legal_dong,row.jibun,row.apartment_name),row.area_m2]);
const compactText=value=>String(value??"").normalize("NFKC").replace(/[\p{White_Space}\u001c-\u001f]/gu,"");
function catalogKey(row){
 const code=String(row.region_code??"").trim(),dong=compactText(row.legal_dong);
 const lot=/^(산?)([0-9]+)(?:-([0-9]+))?$/.exec(compactText(row.jibun));
 const name=compactText(row.apartment_name).toLowerCase().replace(/아파트$/,"");
 if(!code||!dong||!lot||!name)return null;
 const [,mountain,main,sub=""]=lot;
 const mainNumber=main.replace(/^0+/,""),subNumber=sub.replace(/^0+/,"");
 if(!mainNumber)return null;
 return apartmentKey(code,dong,mountain+mainNumber+(subNumber?"-"+subNumber:""),name);
}
const hasSize=value=>Number.isInteger(value)&&value>0;
const isSource=value=>typeof value==="string"&&/^https:\/\//i.test(value);
const comparisonEligible=x=>x.size>=500&&x.saleCount>=3;
function filters(){return {province:$("province-filter").value,code:$("district-filter").value,priceMin:+$("price-min").value,priceMax:+$("price-max").value,areaMin:+$("area-min").value,areaMax:+$("area-max").value,sort:$("sort-filter").value};}
function provinceOK(region,province){return province==="all"|| (province==="seoul-south"?region.group==="서울 한강 이남":province==="seoul"?region.code.startsWith("11"):region.code.startsWith("41"));}
function regionOK(code,f){if(f.code!=="all")return code===f.code;const region=S.regions.find(r=>r.code===code);return !!region&&provinceOK(region,f.province);}
function registryCode(c){return c.region_code||regionMapping[c.region]||null;}
function setDistricts(preserve=true){
 const current=$("district-filter").value;
 const province=$("province-filter").value;
 const list=S.regions.filter(x=>provinceOK(x,province));
 const select=$("district-filter");
 select.innerHTML='<option value="all">'+allRegionLabel(province)+'</option>'+
 list.slice().sort((a,b)=>a.name.localeCompare(b.name,"ko")).map(x=>'<option value="'+ESC(x.code)+'">'+ESC(province==="all"?x.name:x.name.replace(/^서울\s*/, "").replace(/^경기\s*/, ""))+'</option>').join("");
 select.value=preserve&&list.some(x=>x.code===current)?current:"all";
}
function syncAreaSlider(source){
 const lo=$("area-min"),hi=$("area-max");
 let a=+lo.value,b=+hi.value;
 if(a>b){if(source==="min"){hi.value=String(a);b=a;}else{lo.value=String(b);a=b;}}
 const areaMin=+lo.min,areaMax=+hi.max;
 $("area-label").textContent=a+" ~ "+b+"㎡ (전용 환산 약 "+(a/3.3058).toFixed(1)+"~"+(b/3.3058).toFixed(1)+"평)";
 $("area-min-output").textContent=a+"㎡";
 $("area-max-output").textContent=b+"㎡";
 const left=100*(a-areaMin)/(areaMax-areaMin),right=100*(areaMax-b)/(areaMax-areaMin);
 const fill=$("area-fill");fill.style.left=left+"%";fill.style.right=right+"%";
 if(source){(source==="min"?lo:hi).style.zIndex="3";(source==="min"?hi:lo).style.zIndex="2";}
}
function allRegionLabel(province){return {all:"서울·경기 남부 전체",seoul:"서울 전체","seoul-south":"서울 한강 이남 전체",gyeonggi:"경기 남부 전체"}[province];}
function currentRegionLabel(f){return f.code==="all"?allRegionLabel(f.province):S.regions.find(x=>x.code===f.code)?.name||f.code;}
function saleT(t){return t.method==="brokered"&&!t.cancelled&&Number.isFinite(t.price_100m);}
function distinctTransactions(rows){
 const seen=new Set();
 return rows.filter(t=>{
  const key=JSON.stringify([t.contract_date||t.date,t.area_m2,t.floor,t.price_100m,t.deposit_100m,t.monthly_rent_10k_krw,t.method,t.cancelled,t.lease_type,t.rent_category]);
  if(seen.has(key))return false;seen.add(key);return true;
 });
}
function leaseT(t){return t.lease_type==="new"&&t.rent_category==="jeonse"&&Number.isFinite(t.deposit_100m);}
function confirmedRegistrySize(c){
 const fact=S.facts[c.id];
 return isSource(fact?.url)&&fact.lot===c.lot_address&&fact.households===c.households&&hasSize(c.households);
}
function historyWindow(){
 const end=new Date(S.history?.generated_at_utc||S.meta.last_pipeline_run||Date.now());
 const start=new Date(end);
 start.setUTCFullYear(end.getUTCFullYear()-1);
 if(start.getUTCMonth()!==end.getUTCMonth())start.setUTCDate(0);
 return {since:start.toISOString().slice(0,10),through:end.toISOString().slice(0,10)};
}
function candidateUnits(){
 const {since,through}=historyWindow();
 if(S.unitsDate===since && S.units)return S.units;
 const byID=new Map();
 for(const g of S.matches?.candidate_groups||[])byID.set(g.complex_id,{group:g,units:new Map(g.units.map(u=>[String(u.registered_area_m2),u]))});
 for(const h of S.history?.units||[]){
  if(!byID.has(h.complex_id))byID.set(h.complex_id,{group:{complex_id:h.complex_id,region:h.region,neighborhood:h.neighborhood},units:new Map()});
  const item=byID.get(h.complex_id);
  const area=h.registered_area_m2??h.reported_area_m2;
  if(!Number.isFinite(area))continue;
  if(!item.units.has(String(area)))item.units.set(String(area),{registered_area_m2:area,sales:[],new_jeonse:[]});
 }
 const results=[];
 for(const [id,obj] of byID){
  const c=S.registry.find(r=>r.id===id);if(!c)continue;
  for(const [key,u] of obj.units){
   const h=S.history?.units?.find(t=>t.complex_id===id&&String(t.registered_area_m2??t.reported_area_m2)===key);
   const rows=h?h.sales.filter(t=>saleT(t)&&t.date>=since&&t.date<=through).map(t=>({...t,contract_date:t.date})): (u.sales||[]).filter(t=>t.match_reason==="exact_lot_area_name"&&saleT(t));
   const rents=h?h.new_jeonse.filter(leaseT).map(t=>({...t,contract_date:t.date})):(u.new_jeonse||[]).filter(t=>t.match_reason==="exact_lot_area_name"&&leaseT(t));
   const sales=distinctTransactions(rows).sort((a,b)=>b.contract_date.localeCompare(a.contract_date)).slice(0,5);
   const leases=distinctTransactions(rents).sort((a,b)=>b.contract_date.localeCompare(a.contract_date)).slice(0,5);
   const median=meanMed(sales.map(t=>t.price_100m));
   results.push({id,complex:c,region:registryCode(c),area:u.registered_area_m2,sales,leases,median,date:sales[0]?.contract_date||"",history:h||null});
  }
 }
 S.unitsDate=since;S.units=results;
 return results;
}
function evaluate(x){
 return FamilyScores.evaluate(x,S.peers.get(x.region)||[],S.history?.months||[],x.conflictingSize?null:S.facts[x.id]);
}
function householdIndex(payload){
 const entries=new Map();
 if(!isSource(payload?.source_url)||!Array.isArray(payload.entries))return entries;
 for(const row of payload.entries){
  if(!Array.isArray(row))continue;
  const [code,dong,jibun,name,count]=row;
  if(![code,dong,jibun,name].every(x=>typeof x==="string"&&x.trim())||!hasSize(count))continue;
  const id=apartmentKey(code,dong,jibun,name);
  entries.set(id,entries.has(id)&&entries.get(id)!==count?null:count);
 }
 return entries;
}
function primaryIndex(){
 const exactNames=new Map();
 const key=(code,lot,name)=>JSON.stringify([code,lot?.trim(),nameKey(name)]);
 for(const c of S.registry){
  for(const name of new Set([c.name,...(c.verified_aliases||[])])){
   const k=key(registryCode(c),c.lot_address,name);
   exactNames.set(k,exactNames.has(k)&&exactNames.get(k)!==c?null:c);
  }
 }
 const historyByType=new Map(candidateUnits().map(x=>[JSON.stringify([x.id,x.area.toFixed(4)]),x]));
 const entries=S.discovery?.entries||[];
 const official=householdIndex(S.households);
 S.peers.clear();
 return entries.map((row,index)=>{
  const address=[row.legal_dong,row.jibun].filter(Boolean).join(" ");
  const identity=apartmentKey(row.region_code,row.legal_dong,row.jibun,row.apartment_name);
  const registered=exactNames.get(key(row.region_code,address,row.apartment_name));
  const officialSize=official.get(catalogKey(row));
  const hasPublicSize=hasSize(row.households)&&isSource(row.household_source);
  const hasRegistrySize=registered&&confirmedRegistrySize(registered);
  const sizes=[officialSize,hasPublicSize?row.households:null,hasRegistrySize?registered.households:null].filter(hasSize);
  const conflictingSize=officialSize===null||new Set(sizes).size>1;
  const size=conflictingSize?null:sizes[0]??null;
  const sizeSource=hasSize(officialSize)?S.households.source_url:hasPublicSize?row.household_source:hasRegistrySize?S.facts[registered.id].url:null;
  const region=S.regions.find(r=>r.code===row.region_code);
  const complex=registered||{name:row.apartment_name,region_code:row.region_code,neighborhood:row.legal_dong,lot_address:address,households:size};
  if(!S.peers.has(row.region_code))S.peers.set(row.region_code,[]);
  S.peers.get(row.region_code).push(row);
  const history=Number.isFinite(row.area_m2)?historyByType.get(JSON.stringify([registered?.id,row.area_m2.toFixed(4)])):null;
  return {id:registered?.id||identity,index,row,complex,region:row.region_code,regionLabel:region?.name||row.region_code,
   area:row.area_m2,median:row.sale_median,date:row.latest_sale_date||"",saleCount:Number.isInteger(row.sale_count_all_in_period)?row.sale_count_all_in_period:0,
   sales:row.sale_sample||[],leases:row.new_jeonse_sample||[],history:history?.history||null,registeredHistory:history,registered,
   size,conflictingSize,sizeSource,sizeAsOf:hasSize(officialSize)?S.households.as_of:null};
 });
}
function canRank(x,sort){
 return comparisonEligible(x)&&(!Object.hasOwn(FamilyScores.labels,sort)||Number.isFinite(x.scores?.[sort].points));
}
function comparePrimary(f){
 const scored=Object.hasOwn(FamilyScores.labels,f.sort);
 return (a,b)=>{
  const date=b.date.localeCompare(a.date),count=b.saleCount-a.saleCount;
  const stable=date||count||a.regionLabel.localeCompare(b.regionLabel,"ko")||a.complex.name.localeCompare(b.complex.name,"ko")||a.area-b.area;
  const rankOrder=Number(canRank(b,f.sort))-Number(canRank(a,f.sort));
  if(rankOrder)return rankOrder;
  const eligibilityOrder=Number(comparisonEligible(b))-Number(comparisonEligible(a));
  if(eligibilityOrder)return eligibilityOrder;
  if(scored)return canRank(a,f.sort)?b.scores[f.sort].points-a.scores[f.sort].points||count||stable:count||stable;
  if(f.sort==="expensive")return b.median-a.median||stable;
  if(f.sort==="cheapest")return a.median-b.median||stable;
  if(f.sort==="recent")return stable;
  return count||stable;
 };
}
function householdLabel(x){
 if(x.conflictingSize)return "세대수 자료 불일치";
 return x.size===null?"세대수 확인 전":x.size.toLocaleString("ko-KR")+"세대";
}
function comparisonHold(x){
 if(x.size===null)return householdLabel(x);
 if(x.size<500)return "500세대 미만";
 if(x.saleCount<3)return "동일 타입 중개매매 3건 미만";
 return null;
}
function scoreRows(x,detail=false){
 if(x.row&&!comparisonEligible(x))return '<p class="subtext">산출 보류 · '+ESC(comparisonHold(x))+'</p>';
 const scores=x.scores??=evaluate(x);
 return '<dl class="family-scores">'+Object.entries(scores).map(([key,s])=>'<div><dt>'+FamilyScores.labels[key]+'</dt><dd><strong>'+(s.points===null?'산출 보류':s.points+'점')+'</strong>'+(detail?'<small>'+ESC(s.reason)+'</small>':'')+'</dd></div>').join("")+'</dl>';
}
function approvedCard(c){
 return '<article class="complex-card location-card"><span class="pill">검증 완료</span><h3>'+ESC(c.name)+'</h3><p>'+ESC(c.address||"")+'</p><div class="meta"><span>'+ESC(c.households)+'세대</span><span>승인일 '+ESC(c.verification.checked_at)+'</span></div><div class="card-foot"><small>건별 독립 확인 완료</small><button class="text-btn" data-reviewed="'+ESC(c.id)+'">위치·상세 보기 →</button></div></article>';
}
function renderVerified(f){
 const list=[];
 for (const c of S.registry) {
  if (!regionOK(registryCode(c),f)) continue;
  const eligible=ApartmentReview.approvedTypes(c).filter(t=>{
   const prices=t.sales.slice(0,5).map(s=>s.price_100m);
   const median=meanMed(prices);
   return unitOK(t.area,f)&&median!==null&&median>=f.priceMin&&median<=f.priceMax;
  });
  if (eligible.length) list.push(c);
 }

 $("top-title").textContent=currentRegionLabel(f)+" · 교차검증 완료 단지";
 $("top-results").innerHTML=list.length?'<div class="cards">'+list.slice(0,5).map(approvedCard).join("")+'</div>':'<div class="empty"><strong>이 조건에서 독립 2차 검증을 완료한 단지가 없습니다.</strong><p><a href="#discovery-section">국토부 1차 실거래 검색으로 돌아가기</a></p></div>';
}
function renderPending(f){
 const q=S.registry.filter(c=>!approved(c)&&regionOK(registryCode(c),f)&&(c.types||[]).some(t=>unitOK(t.area_m2,f)));
 $("pending-count").textContent=q.length+"개";
 $("pending-results").innerHTML=q.length?q.slice(0,18).map(c=>'<article class="complex-card"><span class="pill warning">검증 대기</span><h3>'+ESC(c.name)+'</h3><p>'+ESC(c.address||"주소 확인 필요")+'</p><div class="meta"><span>'+ESC(c.households??"—")+'세대(등록 정보)</span><span>'+ESC((c.types||[]).filter(t=>unitOK(t.area_m2,f)).map(t=>t.area_m2).join(", "))+'㎡</span></div></article>').join(""):'<div class="empty">해당 지역·면적의 등록 단지가 없습니다. 아래 지역 발굴 자료를 확인해줘.</div>';
}
function renderLongHistory(f){
 const primaryTypes=new Set(S.primary.map(x=>x.registeredHistory));
 const rows=candidateUnits().filter(x=>x.history&&x.sales.length&&confirmedRegistrySize(x.complex)&&x.complex.households>=500&&
  !primaryTypes.has(x)&&regionOK(x.region,f)&&unitOK(x.area,f)&&x.median>=f.priceMin&&x.median<=f.priceMax);
 $("history-section").hidden=!rows.length;
 if(!rows.length)return;
 rows.sort((a,b)=>b.sales.length-a.sales.length||b.date.localeCompare(a.date)||a.area-b.area);
 const {since,through}=historyWindow();
 $("history-period").textContent="계약일 "+since+" ~ "+through+" · 최근 중개매매 최대 5건의 중앙값 · 거래 표본 수순";
 $("history-count").textContent=rows.length.toLocaleString("ko-KR")+"개 타입";
 $("history-results").innerHTML='<div class="discovery-table-wrap" tabindex="0" role="region" aria-label="12개월 보충 거래"><table class="discovery-table history-table"><thead><tr><th scope="col">등록 단지명</th><th scope="col">지역·지번</th><th scope="col" class="numeric">전용면적</th><th scope="col" class="numeric">중개매매 중앙값</th><th scope="col" class="numeric">표본</th></tr></thead><tbody>'+
 rows.map(x=>'<tr><th scope="row"><button type="button" class="text-btn" data-candidate="'+ESC(x.id)+'" data-unit="'+ESC(x.area)+'">'+ESC(x.complex.name)+'</button></th>'+
  '<td>'+ESC(S.regions.find(region=>region.code===x.region)?.name||x.region)+'<br>'+ESC(x.complex.lot_address)+'</td><td class="numeric">'+ESC(x.area)+'㎡</td>'+
  '<td class="numeric"><strong>'+won(x.median)+'</strong></td><td class="numeric">'+x.sales.length+'건</td></tr>').join("")+'</tbody></table></div>';
}
function renderSearchPage(){
 const start=S.searchPage*SEARCH_PAGE_SIZE;
 const rows=S.searchRows.slice(start,start+SEARCH_PAGE_SIZE);
 const total=S.searchRows.length;
 const sort=S.applied.sort;
 const scoreLabel=FamilyScores.labels[sort];
 $("discovery-pagination").hidden=total<=SEARCH_PAGE_SIZE;
 $("discovery-prev").disabled=S.searchPage===0;
 $("discovery-next").disabled=start+rows.length>=total;
 $("discovery-page").textContent=(start+1).toLocaleString("ko-KR")+"–"+(start+rows.length).toLocaleString("ko-KR")+" / "+total.toLocaleString("ko-KR")+"개 타입";
 if(!rows.length)return;
 const quotes=rows.map(quoteSummary);
 const showQuotes=quotes.some(quote=>quote.latest);
 $("discovery-results").innerHTML='<div class="discovery-table-wrap" tabindex="0" role="region" aria-label="조건에 맞는 신고 거래"><table class="discovery-table"><thead><tr><th scope="col">순위</th><th scope="col">신고 단지명</th><th scope="col">지역·지번</th><th scope="col" class="numeric">전용면적</th><th scope="col" class="numeric">중개매매 중앙값</th><th scope="col" class="numeric">거래 건수</th><th scope="col">단지 규모</th>'+(showQuotes?'<th scope="col">기록한 최저 호가 · 3개월 등락</th>':'')+(scoreLabel?'<th scope="col">'+scoreLabel+'</th>':'')+'</tr></thead><tbody>'+
 rows.map((x,i)=>{
  const ranked=canRank(x,sort);
  const reason=comparisonHold(x)||"점수 근거 부족";
  const points=comparisonEligible(x)?x.scores?.[sort]?.points:null;
  return '<tr><td>'+(ranked?'<span class="rank-number">'+(start+i+1)+'</span>':'<span aria-label="순위 보류" title="'+ESC(reason)+'">—</span>')+'</td>'+
   '<th scope="row"><button type="button" class="text-btn" data-primary="'+x.index+'">'+ESC(x.row.apartment_name)+'</button></th>'+
   '<td>'+ESC(x.regionLabel)+'<br>'+ESC(x.complex.lot_address)+'</td><td class="numeric">'+ESC(x.area)+'㎡</td>'+
   '<td class="numeric"><strong>'+won(x.median)+'</strong></td><td class="numeric">'+ESC(x.saleCount)+'건</td>'+
   '<td>'+ESC(householdLabel(x))+'</td>'+(showQuotes?'<td>'+askingCell(quotes[i])+'</td>':'')+(scoreLabel?'<td>'+(Number.isFinite(points)?points+'점':'산출 보류')+'</td>':'')+'</tr>';
 }).join("")+'</tbody></table></div>';
}
function nearestAlternatives(rows,f){
 const priceInput=$("price-min"),scale=10000;
 const options=[];
 for(const row of rows){
  const area=Math.floor(row.area);
  if(row.median<Number(priceInput.min)||row.median>Number(priceInput.max)||area<Number($("area-min").min)||area>Number($("area-max").max))continue;
  const priceMin=row.median<f.priceMin?Math.floor(row.median*scale+1e-9)/scale:f.priceMin;
  const priceMax=row.median>f.priceMax?Math.ceil(row.median*scale-1e-9)/scale:f.priceMax;
  const areaMin=Math.min(f.areaMin,area),areaMax=Math.max(f.areaMax,area);
  const priceGap=priceMax-f.priceMax+f.priceMin-priceMin;
  const areaGap=areaMax-f.areaMax+f.areaMin-areaMin;
  options.push({row,priceMin,priceMax,areaMin,areaMax,priceGap,areaGap});
 }
 options.sort((a,b)=>(a.priceGap-b.priceGap)/f.priceMax+(a.areaGap-b.areaGap)/f.areaMax||
  Number(comparisonEligible(b.row))-Number(comparisonEligible(a.row))||b.row.saleCount-a.row.saleCount);
 const priceOnly=options.find(x=>x.areaGap===0);
 const areaOnly=options.find(x=>x.priceGap===0);
 return priceOnly||areaOnly?[priceOnly,areaOnly].filter(Boolean):options.slice(0,1);
}
function renderAlternatives(rows,f){
 const box=$("search-alternatives");
 S.alternatives=S.searchRows.length?[]:nearestAlternatives(rows,f);
 box.hidden=!S.alternatives.length;
 if(box.hidden){box.innerHTML="";return;}
 box.innerHTML='<h3>같은 지역에서 찾은 인접 조건</h3><p class="subtext">범위를 입력한 뒤 ‘후보 검색’을 누르면 다시 검색합니다.</p><ul>'+
  S.alternatives.map(({row,priceMin,priceMax,areaMin,areaMax,priceGap,areaGap},index)=>{
   const changes=[];
   if(priceGap)changes.push("예산 "+priceMin+"~"+priceMax+"억");
   if(areaGap)changes.push("전용 "+areaMin+"~"+areaMax+"㎡");
   return '<li><div><strong>'+ESC(row.row.apartment_name)+'</strong><small>'+ESC(row.regionLabel)+' · 전용 '+ESC(row.area)+'㎡ · '+won(row.median)+'</small></div>'+
    '<button type="button" class="secondary-button" data-search-alternative="'+index+'">'+changes.join(" · ")+' 입력</button></li>';
  }).join("")+'</ul>';
}
function fillSearchRanges(priceMin,priceMax,areaMin,areaMax){
 for(const [type,min,max] of [["price",priceMin,priceMax],["area",areaMin,areaMax]]){
  $(type+"-min").value=min;$(type+"-max").value=max;
 }
 syncAreaSlider();
 markDraft();
}
function renderDiscovery(f){
 const box=$("discovery-results"),note=$("discovery-status"),rank=$("primary-comparison");
 S.searchPage=0;
 if(!S.discovery){
  S.searchRows=[];
  $("top-count").textContent="—";
  $("discovery-count").textContent="자료 없음";
  $("discovery-pagination").hidden=true;
  box.innerHTML='<div class="empty"><strong>전체 실거래 검색 자료를 불러오지 못했습니다.</strong><p>새로고침해 다시 시도해 주세요.</p></div>';
  note.textContent="";
  rank.innerHTML="";
  renderAlternatives([],f);
  return;
 }
 const regional=S.primary.filter(x=>regionOK(x.region,f)&&Number.isFinite(x.median)&&Number.isFinite(x.area));
 S.searchRows=regional.filter(x=>unitOK(x.area,f)&&x.median>=f.priceMin&&x.median<=f.priceMax);
 const eligible=S.searchRows.filter(comparisonEligible);
 const scored=Object.hasOwn(FamilyScores.labels,f.sort);
 if(scored)eligible.forEach(x=>{x.scores??=evaluate(x);});
 S.searchRows.sort(comparePrimary(f));
 const ranked=eligible.filter(x=>canRank(x,f.sort)).length;
 $("top-count").textContent=S.searchRows.length.toLocaleString("ko-KR");
 $("discovery-count").textContent=S.searchRows.length.toLocaleString("ko-KR")+"개 타입";
 rank.textContent="500세대 이상 확인·동일 타입 중개매매 3건 이상 "+eligible.length.toLocaleString("ko-KR")+"개 타입 · 현재 기준 순위 산출 "+ranked.toLocaleString("ko-KR")+"개 타입";
 if(scored&&eligible.length&&!ranked)rank.textContent+=". 선택한 점수의 근거가 부족합니다. 거래 건수·최근 거래일·중앙값 기준으로도 비교할 수 있습니다.";
 if(!S.searchRows.length)box.innerHTML='<div class="empty"><strong>최근 수집 기간에는 조건에 맞는 중개매매가 없습니다.</strong>'+
  ($("history-section").hidden?'':'<p><a href="#history-section">같은 조건의 최근 12개월 보충 후보 보기</a></p>')+'</div>';
 renderAlternatives(regional,f);
 const months=(S.discovery.periods||[]).filter(month=>typeof month==="string"&&/^\d{6}$/.test(month)).sort();
 const formatMonth=month=>month.slice(0,4)+"."+month.slice(4);
 const collected=S.discovery.underlying_molit_run||S.discovery.generated_at_utc||S.meta.last_pipeline_run;
 const period=months.length?" · 계약월 "+formatMonth(months[0])+(months.length>1?" ~ "+formatMonth(months.at(-1)):""):
  collected?" · 자료 기준 "+collected.slice(0,10):"";
 note.textContent="국토교통부 1차 신고 · "+S.discovery.coverage_district_count+"개 지역 조회"+period+
  " · 순위는 세대수·거래 표본과 선택한 기준의 근거를 충족한 타입에 표시합니다.";
 renderSearchPage();
}
function render(f){
 $("filter-summary").textContent="검색한 조건 · "+currentRegionLabel(f)+" · "+f.priceMin+"~"+f.priceMax+"억원 · "+f.areaMin+"~"+f.areaMax+"㎡ · "+$("sort-filter").selectedOptions[0].text;
 renderLongHistory(f);renderDiscovery(f);renderVerified(f);renderPending(f);
 $("detail").hidden=true;
 $("trial-detail").hidden=true;
 $("primary-detail").hidden=true;
 S.detailRequest++;
}
function table(rows,field){
 if(!rows.length)return'<p class="subtext">신고 표본 없음</p>';
 return'<table class="tx-table"><thead><tr><th>계약일</th><th>층</th><th>면적</th><th>금액</th></tr></thead><tbody>'+
 rows.map(x=>'<tr><td>'+ESC(x.contract_date||x.date)+'</td><td>'+ESC(x.floor??"—")+'</td><td>'+ESC(x.area_m2)+'㎡</td><td>'+won(x[field])+'</td></tr>').join("")+'</tbody></table>';
}
function chart(pts){
 if(!pts.length)return'<div class="empty-chart">확보한 신고 거래점이 없습니다.</div>';
 const groups=new Map();
 for(const x of pts){const date=x.contract_date||x.date;const month=date.slice(0,7);const arr=groups.get(month)||[];arr.push(x.price_100m);groups.set(month,arr);}
 const points=[...groups].map(([month,values])=>({month,median:meanMed(values),count:values.length}));
 const vs=points.map(x=>x.median),min=Math.floor(Math.min(...vs)-1),max=Math.ceil(Math.max(...vs)+1),scale=Math.max(max-min,1);
 const endMonth=(S.history?.months||[]).slice().sort().at(-1)||points.map(x=>x.month.replace("-","")).sort().at(-1);
 const nowIdx=Number(endMonth.slice(0,4))*12+Number(endMonth.slice(4))-1;
 const marks=points.map(pt=>{const [y,m]=pt.month.split("-").map(Number);const ago=nowIdx-(y*12+m-1);if(ago<0||ago>23)return"";const cx=43+(23-ago)/23*570,cy=25+(max-pt.median)/scale*158;
 return'<circle cx="'+cx.toFixed(2)+'" cy="'+cy.toFixed(2)+'" r="5.5" fill="#2465ad"><title>'+ESC(pt.month)+": "+ESC(pt.median)+"억 ("+ESC(pt.count)+"건)</title></circle>";}).join("");
 const ticks=[23,17,11,5,0].map(ago=>{
  const month=nowIdx-ago,x=43+(23-ago)/23*570;
  const label=Math.floor(month/12)+"."+String(month%12+1).padStart(2,"0");
  return '<text x="'+x+'" y="201" fill="#526984" text-anchor="middle" font-size="12">'+label+'</text>';
 }).join("");
 return'<svg role="img" aria-label="최근 24개월 중개매매 월별 중앙값 산점도" viewBox="0 0 660 210" width="100%"><line x1="43" y1="183" x2="613" y2="183" stroke="#b9c8da"/><text x="2" y="30" fill="#64748b" font-size="11">'+max+'억</text><text x="2" y="183" fill="#64748b" font-size="11">'+min+'억</text>'+marks+ticks+'</svg>';
}
function locationPanel(c){
 const region=S.regions.find(r=>r.code===registryCode(c));
 const regionAddress=region?.name.replace(/\s*\([^)]*\)/g,"").trim();
 const lot=regionAddress&&c.lot_address?regionAddress+" "+c.lot_address:"";
 const address=lot || c.address;
 if(!address)return '<section class="detail-box"><h3>단지 위치</h3><p>주소 확인 중</p></section>';
 const pin=S.facts[c.id]?.location;
 const located=pin && pin.lot===c.lot_address && Number.isFinite(pin.lat) && Number.isFinite(pin.lng);
 const coords=located ? pin.lat+","+pin.lng : "";
 const naverQuery=[c.neighborhood,c.name].filter(Boolean).join(" ");
 const naverLink="https://fin.land.naver.com/search?q="+encodeURIComponent(naverQuery);
 const bounds=located ? [pin.lng-0.006,pin.lat-0.003,pin.lng+0.006,pin.lat+0.003].join(",") : "";
 const map=located ? '<iframe title="'+ESC(c.name)+' 위치 지도" loading="lazy" src="https://www.openstreetmap.org/export/embed.html?bbox='+bounds+'&amp;layer=mapnik&amp;marker='+coords+'"></iframe>' : "";
 return '<section class="detail-box location-panel"><div class="location-head"><h3>단지 위치</h3>'+
  '<a class="text-btn" target="_blank" rel="noopener noreferrer" href="'+ESC(naverLink)+'">네이버 부동산에서 보기 ↗</a></div>'+
  '<p>'+ESC(address)+'</p>'+map+'</section>';
}
function askingKey(x){
 if(x.registered||!x.row)return JSON.stringify(["registry",x.id,x.area]);
 return unitKey(x.row);
}
function askingChange(change){
 const points=Math.round(change*100)/100||0;
 return (points>0?"+":"")+points.toLocaleString("ko-KR",{minimumFractionDigits:2,maximumFractionDigits:2})+"%";
}
function quoteSummary(x){
 const key=askingKey(x);
 const manual=AskingPrices.summary(AskingPrices.read(key));
 const imported=AskingPrices.summary(AskingPrices.read("richgo:"+key));
 return imported.latest && (!manual.latest||imported.latest.date>manual.latest.date)?imported:manual;
}
function quoteInfo(q){
 return q.group?'<br><small>리치고 전용 '+ESC(q.group)+'㎡ · '+ESC(q.count)+'건 · 최고 '+won(q.max/10000)+'</small>':"";
}
function askingCell({latest,change}){
 if(!latest)return "기록 없음";
 return '<strong>'+won(latest.priceManwon/10000)+'</strong> · '+(change===null?"이력 부족":askingChange(change))+
  '<br><small>'+ESC(latest.date)+'</small>'+quoteInfo(latest);
}
function showAskingPanel(panelId,x,message=""){
 const panel=$(panelId);
 const key=askingKey(x);
 const rows=AskingPrices.read(key);
 const {latest,baseline,change}=quoteSummary(x);
 const date=AskingPrices.today();
 panel.innerHTML='<h3>매매 호가 기록 · 전용 '+ESC(x.area)+'㎡</h3>'+
  '<p>네이버 부동산에서 같은 전용면적의 매매 매물을 확인한 뒤 최저 호가를 기록하세요. 이 브라우저에만 저장합니다.</p>'+
  '<dl><dt>최근 기록 최저 호가</dt><dd>'+(latest?won(latest.priceManwon/10000)+' · '+ESC(latest.date)+quoteInfo(latest):"기록 없음")+'</dd>'+
  '<dt>3개월 호가 등락률</dt><dd>'+(baseline?askingChange(change)+' · '+ESC(baseline.date)+' '+won(baseline.priceManwon/10000)+' 대비':"비교 이력 부족")+'</dd></dl>'+
  '<p>최근 확인일에서 3개월 전과 가장 가까운 기록(±7일)을 비교합니다. 같은 날짜에 저장하면 기존 기록을 수정합니다.</p>'+
  '<form id="'+panelId+'-form" class="asking-form"><div class="filter-field"><label for="'+panelId+'-date">확인일</label>'+
  '<input required id="'+panelId+'-date" type="date" value="'+ESC(date)+'" max="'+ESC(date)+'"></div>'+
  '<div class="filter-field"><label for="'+panelId+'-price">최저 매매 호가 (억원)</label>'+
  '<input required id="'+panelId+'-price" type="number" min="0.0001" step="0.0001" inputmode="decimal" placeholder="예: 12.5"></div>'+
  '<button type="submit" class="secondary-button">호가 저장</button></form>'+
  '<p id="'+panelId+'-status" class="asking-status" role="status" tabindex="-1">'+ESC(message)+'</p>'+
  (rows.length?'<details><summary>직접 입력한 내역</summary><ul>'+rows.slice(0,10).map(row=>
    '<li>'+ESC(row.date)+' · '+won(row.priceManwon/10000)+'</li>').join("")+'</ul></details>':"");
 $(panelId+"-form").addEventListener("submit",event=>{
  event.preventDefault();
  const value=Number($(panelId+"-price").value);
  const error=AskingPrices.save(key,$(panelId+"-date").value,Math.round(value*10000));
  if(error){
   $(panelId+"-status").textContent=error;
   return;
  }
  showAskingPanel(panelId,x,"호가를 이 브라우저에 저장했습니다.");
  if(S.searchRows.length)renderSearchPage();
  $(panelId+"-status").focus();
 });
}
function getDiscoveryDetails(){
 S.discoveryDetails??=fetchJSON("./data/discovery/latest.json",true,"default").then(data=>{
  if(!Array.isArray(data?.entries)||S.discovery.underlying_molit_run&&data.underlying_molit_run!==S.discovery.underlying_molit_run)return new Map();
  return new Map(data.entries.map(row=>[unitKey(row),row]));
 });
 return S.discoveryDetails;
}
async function primaryDetail(index){
 const x=S.primary[index];
 if(!x)return;
 const request=++S.detailRequest;
 const source=isSource(x.sizeSource)?x.sizeSource:"";
 const latest=x.date?' · 최신 '+ESC(x.date):"";
 const supportingData=x.registeredHistory?'<button type="button" class="text-btn" data-candidate="'+ESC(x.registeredHistory.id)+'" data-unit="'+ESC(x.registeredHistory.area)+'">등록 단지의 참고 거래 상세 보기 →</button>':"";
 $("trial-detail").hidden=true;
 $("primary-detail-title").textContent=x.complex.name+" · 전용 "+x.area+"㎡";
 const saleTrend=distinctTransactions(x.history?.sales?.filter(saleT)||[]);
 const historical=x.history&&S.history?.months?.length===24
  ?'<p class="subtext">24개월 수집 원장에서 월별 중앙값을 표시합니다. 거래가 없는 달은 비워 둡니다.</p>'+chart(saleTrend)
  :'<p class="subtext">이 타입의 24개월 거래 이력이 아직 확보되지 않았습니다.</p>';
 $("primary-detail-body").innerHTML=locationPanel(x.complex)+
  '<section id="primary-asking" class="detail-box asking-panel"></section>'+
  '<div class="trial-alert">국토부 1차 신고자료 · 독립 서비스의 계약일·층·금액 대조 전입니다.</div>'+
  '<div class="detail-grid"><section class="detail-box"><h3>중개매매 요약</h3><dl>'+
  '<dt>최근 최대 5건 중앙값</dt><dd>'+won(x.median)+'</dd>'+
  '<dt>거래 건수</dt><dd>'+ESC(x.saleCount)+'건'+latest+'</dd>'+
  '<dt>단지 규모</dt><dd>'+ESC(householdLabel(x))+(source?' · <a href="'+ESC(source)+'" target="_blank" rel="noopener noreferrer">세대수 출처 ↗</a>':'')+(x.sizeAsOf?' · '+ESC(x.sizeAsOf):'')+'</dd></dl>'+supportingData+'</section>'+
  '<section class="detail-box"><h3>세 가지 점수의 근거</h3>'+scoreRows(x,true)+'</section>'+
  '<section class="detail-box detail-wide"><h3>24개월 중개매매 추세</h3>'+historical+'</section></div>'+
  '<div id="primary-transactions" class="detail-grid" aria-live="polite"><p class="subtext">계약별 신고 이력을 불러오는 중…</p></div>';
 showAskingPanel("primary-asking",x);
 $("primary-detail").hidden=false;
 $("primary-detail").scrollIntoView({behavior:"smooth",block:"start"});
 const detail=(await getDiscoveryDetails()).get(unitKey(x.row));
 if(request!==S.detailRequest)return;
 const transactions=$("primary-transactions");
 if(!transactions)return;
 const sales=detail?.sale_sample||x.sales,leases=detail?.new_jeonse_sample||x.leases;
 if(!detail&&!sales.length&&!leases.length){
  transactions.innerHTML='<p class="subtext">이 거래 집계에 해당하는 계약별 신고 자료를 불러오지 못했습니다.</p>';
  return;
 }
 transactions.innerHTML='<section class="detail-box"><h3>최근 중개매매 신고</h3>'+table(sales,"price_100m")+'</section>'+
  '<section class="detail-box"><h3>최근 신규 전세 신고</h3>'+table(leases,"deposit_100m")+'</section>';
}
function trialDetail(id,area){
 const x=candidateUnits().find(x=>x.id===id&&String(x.area)===String(area));if(!x)return;
 S.detailRequest++;
 $("primary-detail").hidden=true;
 const sales=x.sales,leases=x.leases;const hist=distinctTransactions(x.history?.sales?.filter(saleT).map(y=>({...y,contract_date:y.date}))||sales);
 const ratio=sales.length&&leases.length?100*meanMed(leases.map(y=>y.deposit_100m))/x.median:null;
 const primary=S.primary.find(unit=>unit.registeredHistory===x);
 const scoring=primary||{...x,scores:FamilyScores.evaluate(x,[],S.history?.months||[],S.facts[id])};
 $("trial-detail-title").textContent=x.complex.name+" · 전용 "+x.area+"㎡";
 $("trial-detail-body").innerHTML=locationPanel(x.complex)+'<section id="trial-asking" class="detail-box asking-panel"></section><div class="trial-alert"><strong>국토부 1차 신고자료 — 독립 2차 검증 전</strong><p>유사 단지와 혼동하지 않도록 지번·면적·신고명을 확인한 후 사용하세요. 거래지연·정정 가능성이 있어요. 동일 날짜·층·면적·금액과 계약조건의 중복 신고는 1개 표본으로 표시합니다.</p></div>'+
 '<div class="detail-grid"><div class="detail-box"><h3>등록 단지정보 (2차 확인 대기)</h3><dl><dt>주소</dt><dd>'+ESC(x.complex.address||"—")+'</dd><dt>지번</dt><dd>'+ESC(x.complex.lot_address||"—")+'</dd><dt>세대수</dt><dd>'+ESC(x.complex.households??"—")+'</dd><dt>준공연도</dt><dd>'+ESC(x.complex.built_year??"—")+'</dd></dl></div>'+
 '<div class="detail-box"><h3>최근 실거래 표본</h3><dl><dt>중개 매매 3~5건</dt><dd>'+range(sales.map(y=>y.price_100m))+'</dd><dt>신규 전세</dt><dd>'+range(leases.map(y=>y.deposit_100m))+'</dd><dt>참고 전세가율</dt><dd>'+(ratio===null?"산출 보류":ratio.toFixed(1)+"%")+'</dd><dt>관심·적정·추격가격</dt><dd>2차 교차검증 전 미산정</dd></dl></div>'+
 '<div class="detail-box"><h3>매매 계약일·층·가격</h3>'+table(sales,"price_100m")+'</div>'+
 '<div class="detail-box"><h3>신규 전세 계약일·층·가격</h3>'+table(leases,"deposit_100m")+'</div>'+
 '<div class="detail-box"><h3>24개월 공공 신고 추세</h3>'+chart(hist)+'<p class="subtext">'+(x.history?"24개월 수집 원장 기반, 독립 대조 전.":"최근 3개월 신고만 확보. 24개월 복원 전.")+" 월별 중앙값은 자료가 있는 달만 표시했어.</p></div>"+
 '<div class="detail-box"><h3>세 가지 점수의 근거</h3>'+scoreRows(scoring,true)+'<p><a href="https://rt.molit.go.kr/">국토부 실거래가 공개시스템</a></p>'+(S.facts[id]?'<p><a href="'+ESC(S.facts[id].url)+'">KB부동산 단지 정보</a> · '+ESC(S.facts[id].checked)+' 확인 · '+ESC(S.facts[id].households)+'세대</p>':'')+'</div></div>';
 showAskingPanel("trial-asking",primary||x);
 $("trial-detail").hidden=false;$("trial-detail").scrollIntoView({behavior:"smooth",block:"start"});
}
function applyPreset(key){
 const preset={"10-15-84":[10,15,80,90],"15-20-84":[15,20,80,90],"20-30-84":[20,30,80,90],"20-30-large":[20,30,100,135]}[key];
 if(!preset)return;
 fillSearchRanges(...preset);
}
function reset(){
 $("province-filter").value="all";setDistricts(false);
 $("sort-filter").value="value";
 fillSearchRanges($("price-min").min,$("price-max").max,$("area-min").min,$("area-max").max);
}
function searchFeedback(message,error=false){
 const status=$("search-feedback");
 status.textContent=message;
 status.className=error?"search-feedback search-error":"search-feedback";
}
function markDraft(){
 const draft=filters();
 const changed=S.applied&&Object.keys(draft).some(key=>draft[key]!==S.applied[key]);
 searchFeedback(changed?"입력한 조건을 보려면 ‘후보 검색’을 눌러 주세요.":"");
}
function submitSearch(event){
 event.preventDefault();
 if(!S.ready)return;
 const f=filters(),low=$("price-min"),high=$("price-max");
 for(const field of [low,high]){
  const value=Number(field.value);
  if(!field.value||!Number.isFinite(value)||value<Number(field.min)||value>Number(field.max)){
   searchFeedback("최소·최대 예산에 각각 0.5~100 사이의 숫자를 입력해 주세요.",true);
   field.focus();
   return;
  }
 }
 if(f.priceMin>f.priceMax){
  searchFeedback("최대 예산은 최소 예산 이상이어야 합니다.",true);
  high.focus();
  return;
 }
 S.applied=f;
 searchFeedback("");
 render(f);
 $("discovery-title").focus();
}
function setup(){
 $("search-panel").addEventListener("submit",submitSearch);
 $("province-filter").addEventListener("change",()=>{setDistricts(false);markDraft();});
 $("district-filter").addEventListener("change",markDraft);
 $("sort-filter").addEventListener("change",markDraft);
 for(const side of ["min","max"]){
  $("price-"+side).addEventListener("input",markDraft);
  $("area-"+side).addEventListener("input",()=>{syncAreaSlider(side);markDraft();});
 }
 $("reset-btn").addEventListener("click",reset);
 $("close-detail").addEventListener("click",()=>$("detail").hidden=true);
 $("primary-close").addEventListener("click",()=>{S.detailRequest++;$("primary-detail").hidden=true;});
 const message=$("quote-message");
 $("quote-copy").addEventListener("click",async()=>{
  const start=S.searchPage*SEARCH_PAGE_SIZE;
  const list=S.searchRows.slice(start,start+5).map(x=>[x.regionLabel,x.row.legal_dong,x.row.jibun,x.row.apartment_name,x.area]);
  if(!list.length){message.textContent="먼저 후보를 검색하세요.";return;}
  const prompt='리치고 무료 MCP https://m.richgo.ai/api/mcp 의 search_apartments와 get_apartment_overview로 다음 후보의 매매 호가를 확인하고 단지별 중복 없이 JSON 배열 파일로 줘. 각 원소는 {name,address:주소의 jibun 전체 문자열,pyeongs:[{private_area_m2,sale_listings}]} 형태로 모든 평형을 원본대로 포함해 줘. '+JSON.stringify(list);
  try{await navigator.clipboard.writeText(prompt);message.textContent="복사했습니다. Codex에 붙여넣어 주세요.";}
  catch{message.textContent=prompt;}
 });
 $("quote-file").addEventListener("change",async e=>{
  const file=e.target.files[0];
  if(!file)return;
  e.target.value="";
  if(!S.primary?.length){message.textContent="후보 자료가 준비된 뒤 다시 열어 주세요.";return;}
  try{
   if(file.size>500000)throw Error();
   const items=JSON.parse(await file.text());
   if(!Array.isArray(items)||items.length>20)throw Error();
   let count=0,failed=0;
   for(const x of S.primary){
    const q=AskingPrices.match(x,items);
    if(!q)continue;
    if(AskingPrices.save("richgo:"+askingKey(x),q.date,q.min,q.extra))failed++;
    else count++;
   }
   message.textContent=count+"개 타입 저장 · 저장 실패 "+failed+"개. 주소·단지명·평형이 불명확하거나 매물이 없는 타입은 제외합니다. 같은 출처와 평형의 이력만 비교합니다.";
   if(S.searchRows.length)renderSearchPage();
  }catch{message.textContent="호가 JSON 파일을 확인하세요. 최대 20개 단지, 500KB까지 가능합니다.";}
 });
 $("discovery-prev").addEventListener("click",()=>{if(S.searchPage>0){S.searchPage--;renderSearchPage();}});
 $("discovery-next").addEventListener("click",()=>{if((S.searchPage+1)*SEARCH_PAGE_SIZE<S.searchRows.length){S.searchPage++;renderSearchPage();}});
 document.addEventListener("click",e=>{
  const reviewed=e.target.closest("[data-reviewed]");
  if(reviewed){
   const c=S.registry.find(c=>c.id===reviewed.dataset.reviewed);
   const types=ApartmentReview.approvedTypes(c).filter(t=>unitOK(t.area,S.applied));
   $("detail").hidden=false;$("detail-title").textContent=c.name+" · 독립 검증 원장";
   $("detail-content").innerHTML=locationPanel(c)+types.map(t=>'<h3>'+ESC(t.area)+'㎡ · 중개매매</h3>'+table(t.sales,"price_100m")+'<h3>신규 전세</h3>'+table(t.leases,"price_100m")).join("");
   $("detail").scrollIntoView({behavior:"smooth"});
  }
  const preset=e.target.closest("[data-preset]");if(preset)applyPreset(preset.dataset.preset);
  const alternative=e.target.closest("[data-search-alternative]");
  if(alternative){
   const choice=S.alternatives?.[alternative.dataset.searchAlternative];
   if(choice){
    const f=filters();
    const stale=["code","province","priceMin","priceMax","areaMin","areaMax"].some(key=>f[key]!==S.applied[key]);
    if(stale){
     searchFeedback("입력 조건이 바뀌었습니다. 먼저 ‘후보 검색’을 눌러 주세요.",true);
    }else{
     fillSearchRanges(choice.priceMin,choice.priceMax,choice.areaMin,choice.areaMax);
    }
    $("search-submit").focus();
   }
  }
  const primary=e.target.closest("[data-primary]");if(primary)primaryDetail(primary.dataset.primary);
  const el=e.target.closest("[data-candidate]");if(el)trialDetail(el.dataset.candidate,el.dataset.unit);
  if(e.target.closest("#trial-close"))$("trial-detail").hidden=true;
 });
}
async function fetchJSON(path,optional=false,cache="no-store"){
 try{const r=await fetch(path,{cache});if(!r.ok)throw Error(r.status+" "+path);return await r.json();}
 catch(e){if(optional)return null;throw e;}
}
async function start(){
 setup();
 const [registry,meta,matches,history,discovery,facts,region,households]=await Promise.all([
  fetchJSON("./data/complexes.json"),fetchJSON("./data/site-meta.json"),fetchJSON("./data/matches/latest.json",true),
  fetchJSON("./data/history/latest.json",true),fetchJSON("./data/discovery/summary.json",true),fetchJSON("./data/family-facts.json",true),
  fetchJSON("./data/regions.json"),fetchJSON("./data/discovery/households.json",true,"default")
 ]);
 S.regions=region.regions;S.households=households;
 S.registry=registry.complexes;S.meta=meta;S.matches=matches;S.history=history;
 S.discovery=Array.isArray(discovery?.entries)?discovery:null;S.facts=facts||{};
 S.primary=primaryIndex();
 setDistricts(false);syncAreaSlider();
 $("total-count").textContent=S.registry.length;
 $("verified-count").textContent=S.registry.filter(approved).length;
 $("last-verified").textContent=S.meta.last_verified_at||"아직 없음";
 $("status-text").textContent=(S.meta.message||"공공 자료 조회 상태 확인 중")+" · 확정 시세와 1차 신고는 분리";
 S.ready=true;
 $("search-panel").inert=false;
}
start().catch(e=>{console.error(e);$("status-text").textContent="데이터 로드 실패. GitHub 파일·배포를 확인하세요.";$("discovery-results").innerHTML='<div class="empty">실거래 자료를 불러오지 못했습니다. 새로고침해 다시 시도해 주세요.</div>';});
})();

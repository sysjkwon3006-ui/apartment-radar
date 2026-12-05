"use strict";
const assert=require("node:assert/strict");
const fs=require("node:fs");
const vm=require("node:vm");
const path=require("node:path");
const root=path.resolve(__dirname,"..");
const review=require("../review.js");
const data=name=>JSON.parse(fs.readFileSync(path.join(root,name),"utf8"));
for(const c of data("data/complexes.json").complexes) {
  if(c.verification.status==="verified") assert.ok(review.approvedTypes(c).length,c.id+" lacks independent row evidence");
}
const c={households:500,lot_address:"A 1",verification:{status:"verified",checked_at:"2026-01-01"},
 static_sources:["A","B"].map(origin=>({origin,organization:origin,url:"https://"+origin+".test"})),
 types:[{area_m2:84,status:"verified"}]};
for(const [key,kind] of [["sales","sale"],["leases","lease"]]) {
 c[key]=[1,2,3].map(floor=>{
  const match={lot:c.lot_address,kind,date:"2026-01-01",floor,area_m2:84,price_100m:5,checked_at:"2026-01-03"};
  return {...match,type:kind==="sale"?"brokered":"new",monthly_rent_10k_krw:0,verified:true,cancelled:false,
   review_evidence:[{...match,origin:"MOLIT_RTMS",ref:"public-"+floor},{...match,origin:"OFFICE",ref:"office-"+floor,document:"original_contract"}]};
 });
}
assert.equal(review.approvedTypes(c).length,1);
for(const mutate of [x=>x.sales[0].review_evidence[1].origin="MOLIT_RTMS",x=>x.sales[0].review_evidence[1].floor=8,
 x=>x.leases[0].monthly_rent_10k_krw=15,x=>x.sales[0]=x.sales[1],x=>x.leases[0].area_m2=85]){
 const copy=structuredClone(c);mutate(copy);assert.equal(review.approvedTypes(copy).length,0);
}
const {evaluate}=require("../family-scores.js");
const unit={area:100,region:"A",complex:{households:500,lot_address:"X 1"},median:12,sales:[1,2,3],history:{sales:[]}};
const peers=[8,9,10,11,12].map((sale_median,i)=>({sale_median,jibun:String(i),legal_dong:"P",region_code:"A",area_m2:100}));
const fact={households:500,lot:"X 1",parking:1};
const scores=evaluate(unit,peers,[],fact);
assert.equal(scores.value.points,10);
assert.equal(scores.asset.points,null);
assert.equal(scores.living.points,62);
assert.equal(evaluate(unit,peers.slice(0,4),[],fact).value.points,null);
assert.equal(evaluate(unit,peers,[],{...fact,households:510}).living.points,null);
console.log("Family scoring and independent review checks passed.");

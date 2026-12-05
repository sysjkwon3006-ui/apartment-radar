"use strict";
const ApartmentReview = (() => {
  function approvedTypes(c) {
    if (c.verification?.status !== "verified" || !c.verification.checked_at || !(c.households >= 500)) return [];
    const sources=c.static_sources || [];
    if(new Set(sources.filter(s=>s.origin && s.url && s.organization).map(s=>s.origin)).size<2) return [];
    function records(rows,area,kind) {
      const accepted=new Map();
      for(const row of rows||[]) {
        if(row.verified!==true || row.cancelled!==false || row.area_m2!==area ||
           !row.date || row.floor==null || !(row.price_100m>0)) continue;
        if(kind==="sale" ? row.type!=="brokered" : (row.type!=="new" || row.monthly_rent_10k_krw!==0)) continue;
        const evidence=(row.review_evidence||[]).filter(e=>e.ref && e.origin && e.lot===c.lot_address &&
          e.date===row.date && e.floor===row.floor && e.area_m2===area && e.price_100m===row.price_100m &&
          e.kind===kind && e.checked_at);
        const primary=evidence.find(e=>e.origin==="MOLIT_RTMS");
        if(!primary || !evidence.some(e=>e.origin!==primary.origin && e.ref!==primary.ref &&
           ["original_contract","broker_contract_register","title_register"].includes(e.document) &&
           (kind==="sale" || e.document!=="title_register"))) continue;
        accepted.set(JSON.stringify([row.date,row.floor,area,row.price_100m]),row);
      }
      return [...accepted.values()].sort((a,b)=>b.date.localeCompare(a.date));
    }
    return (c.types||[]).filter(t=>t.status==="verified").map(t=>({
      area:t.area_m2,sales:records(c.sales,t.area_m2,"sale"),leases:records(c.leases,t.area_m2,"lease")
    })).filter(t=>t.sales.length>=3 && t.leases.length>=3);
  }
  return {approvedTypes};
})();
if(typeof module!=="undefined") module.exports=ApartmentReview;

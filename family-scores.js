"use strict";
const FamilyScores = (() => {
  const labels = {asset:"급지·장기 자산가치", value:"가격 매력도", living:"실거주 편의성"};
  const median = values => {
    const sorted = [...values].sort((a,b) => a-b);
    const middle = Math.floor(sorted.length/2);
    return sorted.length%2 ? sorted[middle] : (sorted[middle-1]+sorted[middle])/2;
  };
  const score = (points, reason) => ({points, reason});
  function evaluate(unit, discovery, months, fact) {
    const missing = reason => score(null, reason);
    const window = new Set(months.filter(month=>typeof month==="string"&&/^\d{6}$/.test(month)));
    const hasHistory = window.size===24 && Array.isArray(unit.history?.sales);
    const result = {
      asset:missing(hasHistory?"비교 표본 부족":"동일 타입 24개월 거래 이력 확인 전"),
      value:missing("동일 타입 중개매매 3건 이상과 비교 지번 5곳 이상 필요"),
      living:missing("지번·세대수·주차 자료 확인 전")
    };
    if (fact?.lot && fact.lot === unit.complex.lot_address && Number.isInteger(fact.households) && fact.households>0) {
      if (fact.households !== unit.complex.households) {
        result.living = missing("지번의 세대수 자료 불일치");
      } else if (Number.isFinite(fact.parking) && fact.parking>=0 && unit.area>0) {
        const space = Math.min(1,unit.area/135);
        const parking = Math.min(1,fact.parking/2);
        result.living = score(Math.round(50*space+50*parking), "전용 "+unit.area+"㎡ · 세대당 주차 "+fact.parking+"대");
      }
    }
    if (!((unit.saleCount ?? unit.sales?.length ?? 0) >= 3 && Number.isFinite(unit.median) && unit.median>0 && unit.area>0)) return result;
    const lots = new Map();
    for (const row of discovery) {
      if (row.region_code !== unit.region || !(row.area_m2 > 0 && Number.isFinite(row.sale_median) && row.sale_median > 0) ||
          Math.abs(row.area_m2-unit.area)>unit.area*0.1 || !row.jibun || !row.legal_dong) continue;
      const lot = row.legal_dong+" "+row.jibun;
      if (lot === unit.complex.lot_address) continue;
      if (!lots.has(lot)) lots.set(lot,[]);
      lots.get(lot).push(row.sale_median/row.area_m2);
    }
    if (lots.size < 5) return result;
    const peers = [...lots.values()].map(median);
    const price = unit.median/unit.area;
    const rank = peers.reduce((n,p)=>n+(p<price?1:p===price?0.5:0),0)/peers.length;
    const reason = "㎡당 "+Math.round(price*10000)+"만원 · 비교 "+peers.length+"개 지번 중앙값 "+Math.round(median(peers)*10000)+"만원/㎡";
    result.value = score(Math.round(100*(1-rank)),reason);
    if (hasHistory) {
      const active = new Set(unit.history.sales.filter(t=>typeof t.date==="string" && t.method==="brokered" && !t.cancelled && t.price_100m>0)
        .map(t=>t.date.slice(0,7).replace("-","")).filter(m=>window.has(m))).size;
      if (active) result.asset = score(Math.round(60*rank+40*active/24), reason+" · 24개월 중 거래 "+active+"개월");
    }
    return result;
  }
  return {labels,evaluate};
})();
if (typeof module !== "undefined") module.exports = FamilyScores;

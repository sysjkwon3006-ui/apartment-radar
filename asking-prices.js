"use strict";

const AskingPrices = (() => {
  const storageKey = key => "apartment-radar:asking:v1:" + key;
  const DAY = 86_400_000;
  const today = () => new Intl.DateTimeFormat("sv-SE", {timeZone:"Asia/Seoul"}).format(new Date());

  function validDate(date) {
    if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
    const value = new Date(date);
    return Number.isFinite(value.getTime()) && value.toISOString().slice(0, 10) === date;
  }

  function read(key) {
    try {
      const stored = localStorage.getItem(storageKey(key));
      if (!stored) return [];
      const rows = JSON.parse(stored);
      const cutoff = today();
      return Array.isArray(rows) ? rows.filter(row => validDate(row?.date) &&
        row.date <= cutoff && Number.isSafeInteger(row.priceManwon) && row.priceManwon > 0)
        .sort((a,b) => b.date.localeCompare(a.date)) : [];
    } catch {
      return [];
    }
  }

  function save(key, date, priceManwon, extra={}) {
    if (!validDate(date) || date > today() || !Number.isSafeInteger(priceManwon) || priceManwon <= 0) {
      return "오늘까지의 날짜와 0원보다 큰 매매 호가를 입력해 주세요.";
    }
    const rows = read(key).filter(row => row.date !== date);
    rows.push({...extra,date,priceManwon});
    try {
      localStorage.setItem(storageKey(key), JSON.stringify(rows));
      return "";
    } catch {
      return "이 브라우저에서 호가를 저장할 수 없습니다.";
    }
  }

  function summary(rows) {
    const latest = rows[0];
    if (!latest) return {};
    const target = new Date(latest.date);
    const day = target.getUTCDate();
    target.setUTCDate(1);
    target.setUTCMonth(target.getUTCMonth()-3);
    const lastDay = new Date(Date.UTC(target.getUTCFullYear(),target.getUTCMonth()+1,0)).getUTCDate();
    target.setUTCDate(Math.min(day,lastDay));
    let baseline;
    let closest = 8 * DAY;
    for (const row of rows.slice(1)) {
      if(row.group!==latest.group)continue;
      const distance = Math.abs(Date.parse(row.date)-target.getTime());
      if (distance <= 7 * DAY && distance < closest) {
        closest = distance;
        baseline = row;
      }
    }
    return {
      latest, baseline,
      change: baseline ? (latest.priceManwon-baseline.priceManwon)/baseline.priceManwon*100 : null,
    };
  }

  function match(x,items){
    const r=x.row;
    const norm=s=>s.replace(/\s/g,"").toLowerCase();
    const region=x.regionLabel.split("(")[0].trim().split(/\s+/);
    const matches=items.filter(a=>{
      if(typeof a?.name!=="string"||typeof a.address!=="string"||!r.jibun||norm(a.name)!==norm(r.apartment_name))return false;
      const parts=a.address.trim().split(/\s+/);
      return parts[0].startsWith(region[0]) && region.slice(1).every(t=>parts.includes(t)) &&
        parts.slice(-2).join(" ")===r.legal_dong+" "+r.jibun;
    });
    if(matches.length!==1||!Array.isArray(matches[0].pyeongs))return;
    const types=matches[0].pyeongs.filter(p=>{
      const area=String(p?.private_area_m2);
      if(!/^\d+(?:\.\d+)?(?:~\d+(?:\.\d+)?)?$/.test(area))return false;
      const [lo,hi=lo]=area.split("~").map(Number);
      return lo<=x.area&&x.area<=hi;
    });
    if(types.length!==1)return;
    const {count,asking_min_manwon:min,asking_max_manwon:max,as_of:date}=types[0].sale_listings||{};
    if(![count,min,max].every(v=>Number.isSafeInteger(v)&&v>0)||max<min||!validDate(date)||date>today())return;
    return {date,min,extra:{count,max,group:String(types[0].private_area_m2)}};
  }
  return {today,read,save,summary,match};
})();

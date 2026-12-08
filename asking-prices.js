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

  function save(key, date, priceManwon) {
    if (!validDate(date) || date > today() || !Number.isSafeInteger(priceManwon) || priceManwon <= 0) {
      return "오늘까지의 날짜와 0원보다 큰 매매 호가를 입력해 주세요.";
    }
    const rows = read(key).filter(row => row.date !== date);
    rows.push({date,priceManwon});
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

  return {today,read,save,summary};
})();

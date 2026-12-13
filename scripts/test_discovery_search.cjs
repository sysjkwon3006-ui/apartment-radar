"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const dataRoot = process.argv[2] ? path.resolve(process.argv[2]) : root;
const read = (name, base = root) => fs.readFileSync(path.join(base, name), "utf8");
const regions = JSON.parse(read("data/regions.json", dataRoot)).regions;
const summary = JSON.parse(read("data/discovery/summary.json", dataRoot));

// Run the dashboard's real event handlers against a small offline DOM adapter.
function controls(markup, nodes = new Map()) {
  for (const match of markup.matchAll(/<([a-z][\w-]*)\b([^<>]*\sid="([^"]+)"[^<>]*)>/gi)) {
    const [, tag, attributes, id] = match;
    const attr = key => attributes.match(new RegExp('(?:^|\\s)' + key + '="([^"]*)"'))?.[1];
    const end = markup.indexOf("</select>", match.index);
    const options = tag === "select" ? markup.slice(match.index + match[0].length, end) : "";
    const handlers = new Map();
    let html = options;
    nodes.set(id, {
      value: attr("value") ?? options.match(/value="([^"]*)"/)?.[1] ?? "",
      min: attr("min"),
      max: attr("max"),
      step: attr("step"),
      get innerHTML() { return html; },
      set innerHTML(value) {
        html = value;
        controls(value, nodes);
      },
      textContent: "",
      style: { setProperty() {} },
      get selectedOptions() { return [{ text: this.value }]; },
      addEventListener(event, handler) { handlers.set(event, handler); },
      fire(event) {
        assert.ok(handlers.has(event), `#${id} listens for ${event}`);
        handlers.get(event)({ target: this, preventDefault() {} });
      },
      scrollIntoView() {},
      focus() {},
    });
  }
  return nodes;
}

async function dashboard(discovery, households, fullDiscovery) {
  const markup = read("index.html");
  const nodes = controls(markup);
  const byId = id => nodes.get(id);
  const set = (id, value, event = "change") => {
    const node = byId(id);
    node.value = String(value);
    node.fire(event);
  };
  const errors = [];
  const events = new Map();
  const storage = new Map();
  const fixtures = {
    "./data/regions.json": { regions },
    "./data/discovery/summary.json": discovery,
    "./data/discovery/households.json": households,
    "./data/discovery/latest.json": fullDiscovery,
    "./data/complexes.json": { complexes: [{ id: "offline-test", types: [] }] },
    "./data/site-meta.json": {},
    "./data/family-facts.json": {},
  };
  const context = vm.createContext({
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
    },
    document: {
      getElementById: byId,
      addEventListener(event, handler) { events.set(event, handler); },
      querySelectorAll() { return []; },
    },
    fetch: async url => ({ ok: fixtures[url] !== undefined, json: async () => fixtures[url] }),
    console: { error: error => errors.push(error) },
  });
  const scripts = [...markup.matchAll(/<script src="\.\/([^"/]+\.js)"/g)].map(match => match[1]);
  for (const script of scripts) {
    const base = fs.existsSync(path.join(root, script)) ? root : dataRoot;
    vm.runInContext(read(script, base), context, { filename: script });
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(errors, [], "Dashboard starts with an available discovery index");

  const click = (attribute, dataset) => {
    const handler = events.get("click");
    assert.ok(handler, "Dashboard handles delegated clicks");
    handler({ target: { closest: selector => selector === `[${attribute}]` ? { dataset } : null } });
  };
  const search = () => byId("search-panel").fire("submit");
  return { byId, set, click, search, evaluate: source => vm.runInContext(source, context) };
}

async function checkSearch() {
  assert.equal(regions.length, 47);
  const householdPath = "data/discovery/households.json";
  const households = JSON.parse(read(householdPath, fs.existsSync(path.join(root, householdPath)) ? root : dataRoot));
  const { byId, set, search } = await dashboard(summary, households);

  const filter = (priceMin, priceMax, areaMin, areaMax) => {
    for (const [type, min, max] of [["price", priceMin, priceMax], ["area", areaMin, areaMax]]) {
      set(type + "-max", max, "input");
      set(type + "-min", min, "input");
    }
  };
  const count = () => {
    const display = byId("discovery-count").textContent.replaceAll(",", "");
    assert.match(display, /^\d+/, "Search displays a numeric result count");
    return Number.parseInt(display, 10);
  };
  const expected = (codes, priceMin, priceMax, areaMin, areaMax) => summary.entries.filter(row =>
    codes.has(row.region_code) && row.sale_median >= priceMin && row.sale_median <= priceMax &&
    Math.floor(row.area_m2) >= areaMin && Math.floor(row.area_m2) <= areaMax
  );
  const table = () => byId("discovery-results").innerHTML;
  const rows = () => (table().match(/<tr[\s>]/g) || []).length - Number(table().includes("<thead"));

  // Check both province menus and every configured district with two practical ranges.
  for (const [province, provinceRegions] of [
    ["seoul", regions.filter(region => region.code.startsWith("11"))],
    ["gyeonggi", regions.filter(region => region.code.startsWith("41"))],
  ]) {
    set("province-filter", province);
    const options = [...byId("district-filter").innerHTML.matchAll(/value="(\d+)"/g)].map(match => match[1]);
    assert.deepEqual(options.sort(), provinceRegions.map(region => region.code).sort(), province);
    for (const range of [[0.5, 100, 59, 165], [10, 15, 84, 84]]) {
      set("district-filter", "all");
      filter(...range);
      search();
      assert.equal(count(), expected(new Set(provinceRegions.map(region => region.code)), ...range).length);
      for (const region of provinceRegions) {
        set("district-filter", region.code);
        search();
        const matches = expected(new Set([region.code]), ...range);
        assert.equal(count(), matches.length, region.name + " " + range.join("/"));
        assert.equal(rows() > 0, matches.length > 0, region.name);
      }
    }
  }

  const range = [10, 20, 84, 84];
  filter(...range);
  assert.match(byId("province-filter").innerHTML, /<option value="all">/);
  set("province-filter", "all");
  search();
  assert.equal(byId("district-filter").value, "all");
  assert.deepEqual(
    [...byId("district-filter").innerHTML.matchAll(/value="(\d+)"/g)].map(match => match[1]).sort(),
    regions.map(region => region.code).sort(),
  );
  const total = expected(new Set(regions.map(region => region.code)), ...range).length;
  assert.equal(count(), total);

  // Traverse the full result set, including the final partial page.
  if (total > 0) {
    let displayed = rows();
    const next = byId("discovery-next");
    while (displayed < total) {
      assert.equal(next.disabled, false, "Next stays available through the last page");
      const prior = byId("discovery-page").textContent;
      next.fire("click");
      assert.notEqual(byId("discovery-page").textContent, prior);
      assert.ok(rows() > 0);
      displayed += rows();
    }
    assert.equal(displayed, total);
    assert.equal(next.disabled, true);
  }
  console.log(`Regional discovery controls match the public index across ${regions.length} regions.`);
}

async function checkEvidence() {
  const code = "41117";
  const dong = "테스트동";
  const sample = (lot, name, count, median = 12) => ({
    region_code: code, legal_dong: dong, jibun: lot, apartment_name: name,
    area_m2: 84.75, sale_median: median, sale_max: median,
    sale_count_all_in_period: count, latest_sale_date: "2026-11-24", verified: false,
  });
  const entries = [
    sample("10", "규모확인단지", 3),
    sample("10", "다른신고이름", 19),
    sample("11", "표본부족단지", 2),
    sample("12", "소규모단지", 18),
  ];
  const peers = Array.from({ length: 6 }, (_, i) => sample(String(20 + i), `비교단지${i}`, 9, 13 + i));
  entries.push(...peers, { ...entries[0], area_m2: 84.5 });
  const source = "https://example.com/households";
  const period = "2026-11-25T00:00:00Z";
  const full = {
    underlying_molit_run: period,
    entries: entries.map(row => ({
      ...row,
      sale_sample: [{ date: "2026-11-24", floor: 9, area_m2: row.area_m2, price_100m: 12 }],
      new_jeonse_sample: [{ date: "2026-11-23", floor: 8, area_m2: row.area_m2, deposit_100m: 7 }],
    })),
  };
  const { byId, set, click, search: submit } = await dashboard({ entries, coverage_district_count: 47, underlying_molit_run: period }, {
    source_url: source, as_of: "2026-11-25",
    entries: [[code, dong, "10", "규모확인단지", 500],
      [code, dong, "11", "표본부족단지", 800], [code, dong, "12", "소규모단지", 499],
      ...peers.map(row => [code, dong, row.jibun, row.apartment_name, 600])],
  }, full);
  set("province-filter", "gyeonggi");
  set("district-filter", code);
  set("price-min", 10, "input");
  set("price-max", 20, "input");
  set("area-min", 84, "input");
  set("area-max", 84, "input");
  set("sort-filter", "value");
  submit();

  assert.doesNotMatch(byId("top-results").innerHTML, /규모확인단지/);
  assert.match(byId("top-results").innerHTML, /독립 2차 검증/);
  const search = byId("discovery-results").innerHTML;
  const rankable = row => row.includes('class="rank-number"');
  const results = [...search.matchAll(/<tr>(.*?)<\/tr>/g)].map(match => match[1]);
  const target = name => results.find(row => row.includes(`>${name}</button>`));
  assert.equal(rankable(target("규모확인단지")), true);
  for (const name of ["다른신고이름", "표본부족단지", "소규모단지"]) {
    assert.equal(rankable(target(name)), false, name);
  }
  const button = search.match(/data-primary="([^"]+)">규모확인단지<\/button>/);
  assert.ok(button, "The first-source result has a detail action");
  assert.ok(button.index < search.indexOf("다른신고이름"), "The scored eligible candidate appears first");
  click("data-primary", { primary: button[1] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(byId("primary-detail").hidden, false);
  const detail = byId("primary-detail-body").innerHTML;
  assert.ok(detail.includes(source), "The detail links to the household source");
  const naverQuery = encodeURIComponent("테스트동 규모확인단지");
  assert.ok(detail.includes("https://fin.land.naver.com/search?q=" + naverQuery), "Naver search uses the neighborhood and complex name");
  assert.ok(detail.includes("경기 수원시 영통구 테스트동 10"), "The address excludes display-only regional annotations");
  const transactions = byId("primary-transactions").innerHTML;
  assert.match(transactions, /2026-11-24<\/td><td>9<\/td><td>84\.\d+㎡<\/td><td>12억/);
  assert.match(transactions, /2026-11-23<\/td><td>8<\/td><td>84\.\d+㎡<\/td><td>7억/);
  const points = [...detail.matchAll(/<strong>(\d+)점<\/strong>/g)].map(match => Number(match[1]));
  assert.equal(points.length, 1, "Only price attractiveness has supporting evidence");
  assert.ok(points[0] >= 0 && points[0] <= 100);
  assert.equal((detail.match(/<strong>산출 보류<\/strong>/g) || []).length, 2);
  for (const [name, reason] of [
    ["다른신고이름", "세대수 확인 전"],
    ["표본부족단지", "동일 타입 중개매매 3건 미만"],
    ["소규모단지", "500세대 미만"],
  ]) {
    const index = target(name).match(/data-primary="([^"]+)"/)[1];
    click("data-primary", { primary: index });
    await new Promise(resolve => setImmediate(resolve));
    const pendingDetail = byId("primary-detail-body").innerHTML;
    assert.ok(pendingDetail.includes("산출 보류 · " + reason), name);
    assert.doesNotMatch(pendingDetail, /<strong>\d+점<\/strong>/, name);
  }
  set("sort-filter", "living");
  assert.match(byId("discovery-results").innerHTML, /class="rank-number"/);
  submit();
  assert.doesNotMatch(byId("discovery-results").innerHTML, /class="rank-number"/);
  assert.match(byId("discovery-results").innerHTML, /규모확인단지/);
  console.log("Household evidence, score support, and independent approval stay separate.");
}

async function checkAlternatives() {
  const row = (code, name, price, area) => ({
    region_code: code, legal_dong: "테스트동", jibun: "5", apartment_name: name,
    area_m2: area, sale_median: price, sale_count_all_in_period: 3,
  });
  const entries = [
    row("11230", "예산 조정 단지", 4.511, 84.8),
    row("11230", "면적 조정 단지", 4.1, 83.99),
    row("11170", "다른 지역", 4.1, 84.7),
  ];
  const { byId, set, click, search } = await dashboard({ entries, coverage_district_count: 47 });
  set("district-filter", "11230");
  set("price-min", 4, "input");
  set("price-max", 4.2, "input");
  set("area-min", 84, "input");
  set("area-max", 84, "input");
  assert.doesNotMatch(byId("discovery-results").innerHTML, /data-primary/);
  search();
  const alt = byId("search-alternatives");
  assert.equal(byId("discovery-count").textContent, "0개 타입");
  assert.equal(alt.hidden, false);
  assert.match(alt.innerHTML, /예산 4~4.511억 입력/);
  assert.match(alt.innerHTML, /4\.511억/);
  assert.match(alt.innerHTML, /전용 83~84㎡ 입력/);
  assert.doesNotMatch(alt.innerHTML, /다른 지역/);
  assert.equal(Number(byId("price-max").value), 4.2);
  set("area-max", 85, "input");
  click("data-search-alternative", { searchAlternative: "0" });
  assert.equal(Number(byId("area-max").value), 85, "An earlier suggestion must not overwrite edited inputs");
  assert.equal(Number(byId("price-max").value), 4.2);
  assert.match(byId("search-feedback").textContent, /입력 조건이 바뀌었습니다/);
  set("area-max", 84, "input");
  click("data-search-alternative", { searchAlternative: "0" });
  assert.equal(byId("discovery-count").textContent, "0개 타입");
  search();
  assert.equal(byId("discovery-count").textContent, "1개 타입");
  assert.match(byId("discovery-results").innerHTML, /예산 조정 단지/);
  assert.equal(alt.hidden, true);
  assert.equal(byId("district-filter").value, "11230");
  assert.equal(Number(byId("price-max").value), 4.511);
  assert.equal(Number(byId("area-min").value), 84);

  set("price-max", 4, "input");
  set("area-min", 85, "input");
  search();
  assert.match(alt.innerHTML, /예산 .*억 · 전용 .*㎡ 입력/);
  set("district-filter", "11710");
  search();
  assert.equal(alt.hidden, true, "No cross-district fallback");
  console.log("Empty searches offer nearby ranges without changing the selected district.");
}

async function checkBudgetForm() {
  const { byId, set, click, search } = await dashboard({
    coverage_district_count: 47,
    entries: [{region_code:"11230", legal_dong:"테스트동", jibun:"1", apartment_name:"우리 단지",
      area_m2:59.82, sale_median:12.5, sale_count_all_in_period:3}],
  });
  set("district-filter", "11230");
  set("price-min", 12.5, "input");
  set("price-max", 12.5, "input");
  set("area-max", 76, "input");
  assert.match(byId("area-label").textContent, /전용 환산 약 17\.8~23\.0평/);
  assert.doesNotMatch(byId("discovery-results").innerHTML, /data-primary/);
  search();
  assert.equal(byId("discovery-count").textContent, "1개 타입");
  const applied = byId("filter-summary").textContent;
  for (const [min, max, error] of [
    ["", "15", /숫자를 입력/], ["20", "15", /최소 예산 이상/], ["5", "101", /숫자를 입력/],
  ]) {
    set("price-min", min, "input");
    set("price-max", max, "input");
    search();
    assert.match(byId("search-feedback").textContent, error);
    assert.equal(byId("discovery-count").textContent, "1개 타입");
  }
  click("data-preset", { preset:"10-15-84" });
  assert.equal(Number(byId("price-min").value), 10);
  assert.equal(byId("filter-summary").textContent, applied);
  byId("reset-btn").fire("click");
  assert.equal(Number(byId("price-min").value), 0.5);
  assert.equal(byId("filter-summary").textContent, applied);
}

async function checkAskingPrices() {
  const row = {region_code:"11230", legal_dong:"기록동", jibun:"1", apartment_name:"호가 단지",
    area_m2:84.75, sale_median:11.5, sale_count_all_in_period:4};
  const {byId, set, click, search, evaluate} = await dashboard({
    coverage_district_count:47, entries:[row, {...row, area_m2:84.85}, {...row, jibun:"2"}],
  });
  search();
  click("data-primary", {primary:"0"});
  assert.match(byId("primary-asking").innerHTML, /비교 이력 부족/);
  const save = (date, price) => {
    byId("primary-asking-date").value = date;
    byId("primary-asking-price").value = String(price);
    byId("primary-asking-form").fire("submit");
  };
  save("2025-05-31", 12.5);
  assert.match(byId("primary-asking").innerHTML, /12\.5억/);
  assert.match(byId("primary-asking").innerHTML, /비교 이력 부족/);
  save("2025-02-20", 8);
  assert.match(byId("primary-asking").innerHTML, /비교 이력 부족/);
  save("2025-02-28", 10);
  assert.match(byId("primary-asking").innerHTML, /\+25\.00%/);
  assert.match(byId("discovery-results").innerHTML, /기록한 최저 호가[^]*\+25\.00%/);
  save("2025-05-31", 9);
  assert.match(byId("primary-asking").innerHTML, /-10\.00%/);
  assert.match(byId("primary-asking").innerHTML, /2025-02-28 10억 대비/);
  save("2025-02-31", 10);
  assert.match(byId("primary-asking-status").textContent, /날짜/);
  assert.match(evaluate('AskingPrices.save("test","9999-01-01",10000)'), /날짜/);
  for (const primary of ["1", "2"]) {
    click("data-primary", {primary});
    assert.match(byId("primary-asking").innerHTML, /기록 없음/);
  }
  set("price-min", 11, "input");
  set("price-max", 12, "input");
  search();
  assert.equal(byId("discovery-count").textContent, "3개 타입", "Asking prices are never used as sale filters");
  await new Promise(resolve => setImmediate(resolve));
  console.log("Asking-price records are isolated by parcel and exact type; comparisons use a dated baseline.");
}

checkSearch().then(checkEvidence).then(checkAlternatives).then(checkBudgetForm).then(checkAskingPrices).catch(error => {
  console.error(error);
  process.exitCode = 1;
});

{
 const quotes=vm.runInNewContext(read("asking-prices.js")+";AskingPrices");
 const x={regionLabel:"서울 송파구",row:{legal_dong:"가락동",apartment_name:"테스트",jibun:"1"},area:84.95};
 const type={private_area_m2:"84.94~84.98",sale_listings:{as_of:"2025-01-01",count:2,asking_min_manwon:100000,asking_max_manwon:110000}};
 const apt={name:"테스트",address:"서울시 송파구 가락동 1",pyeongs:[type]};
 assert.equal(quotes.match(x,[apt]).min,100000);
 assert.equal(quotes.match(x,[{...apt,address:"서울시 송파구 가락동 2"}]),undefined);
 assert.equal(quotes.match(x,[{...apt,pyeongs:[type,type]}]),undefined);
 assert.equal(quotes.summary([{date:"2025-04-01",group:"84.95",priceManwon:100},{date:"2025-01-01",group:"84.94~84.98",priceManwon:90}]).change,null);
}

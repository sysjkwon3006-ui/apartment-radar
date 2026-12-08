#!/usr/bin/env python3
"""Exercise the public dashboard in Chrome against the checked data snapshot."""
from collections import defaultdict
import json
from math import floor
from os import environ
from pathlib import Path
import re
from shutil import which
from time import sleep
from urllib.parse import parse_qs, urlsplit

from selenium import webdriver
from selenium.common.exceptions import WebDriverException
from selenium.webdriver.chrome.options import Options
from selenium.webdriver.chrome.service import Service
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.support.ui import Select, WebDriverWait

from build_household_catalog import household_key
from smoke_live import BASE, ROOT, HOUSEHOLD_SOURCE


BROAD = (0.5, 100, 59, 165)
NARROW = (10, 15, 84, 84)


def load(path):
    return json.loads((ROOT / path).read_text(encoding="utf-8"))


def raw_key(row):
    return tuple(row[k] for k in ("region_code", "legal_dong", "jibun", "apartment_name", "area_m2"))


def size_key(row):
    return household_key(*raw_key(row)[:4])


def filter_rows(rows, interval):
    lo, hi, min_area, max_area = interval
    return {i for i, row in rows if lo <= row["sale_median"] <= hi
            and min_area <= row["area_m2"] and floor(row["area_m2"]) <= max_area}


def center_control(driver, control):
    driver.execute_script("""
        arguments[0].scrollIntoView({behavior:"instant", block:"center", inline:"center"});
    """, control)
    WebDriverWait(driver, 5, poll_frequency=0.1).until(lambda d: d.execute_script("""
        const control = arguments[0];
        const rect = control.getClientRects()[0];
        if (!rect) return false;
        const left = Math.max(0, rect.left), right = Math.min(innerWidth, rect.right);
        const top = Math.max(0, rect.top), bottom = Math.min(innerHeight, rect.bottom);
        if (left >= right || top >= bottom) return false;
        const target = document.elementFromPoint(Math.floor((left + right) / 2), Math.floor((top + bottom) / 2));
        return target && control.contains(target);
    """, control), "Control center is not reachable by a native click")


def click(driver, control):
    center_control(driver, control)
    control.click()


def select_value(driver, control, value):
    center_control(driver, control)
    Select(control).select_by_value(value)


def set_range(driver, interval):
    driver.execute_script("""
        const [lo, hi, minArea, maxArea] = arguments[0];
        for (const [id,value] of [["price-max", hi], ["price-min", lo], ["area-max", maxArea], ["area-min", minArea]]) {
          const input = document.getElementById(id);
          input.value = value;
          input.dispatchEvent(new Event("input", {bubbles:true}));
          if (Number(input.value) !== value) throw Error(id + " did not accept " + value);
        }
    """, interval)


def visible_ids(driver):
    return driver.execute_script("""
        return [...document.querySelectorAll("#discovery-results [data-primary]")].map(row => Number(row.dataset.primary));
    """)


def submit_search(driver):
    driver.execute_script('document.getElementById("search-panel").requestSubmit()')


def assert_rank_evidence(driver, candidates, entries, sizes, registry_lots, context):
    # Exclude lots with separately maintained registry evidence to avoid assuming source precedence.
    unregistered = {i for i in candidates
                    if f'{entries[i]["legal_dong"]} {entries[i]["jibun"]}' not in registry_lots}
    expected = {i for i in unregistered if sizes.get(size_key(entries[i]), 0) >= 500
                and entries[i]["sale_count_all_in_period"] >= 3}
    displayed = driver.find_element(By.ID, "primary-comparison").text
    assert "현재 기준 순위 산출 " in displayed, f"{context}: missing eligibility count"
    count = int(displayed.split("현재 기준 순위 산출 ", 1)[1].split("개 타입", 1)[0].replace(",", ""))
    assert len(expected) <= count <= len(expected) + len(candidates - unregistered), f"{context}: incorrect eligible count"
    rows = driver.execute_script("""
        return [...document.querySelectorAll("#discovery-results [data-primary]")].map(button => [
          Number(button.dataset.primary), Boolean(button.closest("tr").querySelector(".rank-number"))
        ]);
    """)
    for i, ranked in rows:
        if i in unregistered:
            assert ranked == (i in expected), f"{context}: incorrect rank eligibility for {entries[i]['apartment_name']}"


def assert_results(driver, expected, context):
    count = driver.find_element(By.ID, "discovery-count").text
    assert count == f"{len(expected):,}개 타입", f"{context}: unexpected search count {count}"
    shown = visible_ids(driver)
    assert len(shown) == min(20, len(expected)), f"{context}: incomplete first page"
    assert len(shown) == len(set(shown)) and set(shown) <= expected, f"{context}: unexpected or duplicate results"
    return shown


def assert_detail(driver, wait, cases, entries, full, sizes, regions):
    # Prefer a sourced row with both sale and rental samples.
    button, index = next((button, i) for button, i in cases if
                         full[raw_key(entries[i])]["new_jeonse_sample"])
    row = entries[index]
    expected = full[raw_key(row)]
    click(driver, button)
    wait.until(lambda d: len(d.find_elements(By.CSS_SELECTOR, "#primary-transactions table")) == 2)
    detail = driver.find_element(By.ID, "primary-detail")
    assert row["apartment_name"] in detail.find_element(By.ID, "primary-detail-title").text
    district = re.sub(r"\s*\([^)]*\)", "", regions[row["region_code"]]).strip()
    address = f'{district} {row["legal_dong"]} {row["jibun"]}'
    location = detail.find_element(By.CSS_SELECTOR, ".location-panel")
    assert address in location.text
    link = location.find_element(By.LINK_TEXT, "네이버 부동산에서 보기 ↗")
    destination = urlsplit(link.get_attribute("href"))
    assert (destination.scheme, destination.netloc, destination.path) == ("https", "fin.land.naver.com", "/search")
    assert parse_qs(destination.query) == {"q": [f'{row["legal_dong"]} {row["apartment_name"]}']}
    assert detail.find_element(By.CSS_SELECTOR, f'a[href="{HOUSEHOLD_SOURCE}"]').is_displayed()
    assert f"{sizes[size_key(row)]:,}세대" in detail.text
    asking = detail.find_element(By.ID, "primary-asking")
    assert "비교 이력 부족" in asking.text
    for date, price in (("2025-02-28", 10), ("2025-05-31", 12.5)):
        driver.execute_script("""
            document.getElementById("primary-asking-date").value = arguments[0];
            document.getElementById("primary-asking-price").value = arguments[1];
        """, date, price)
        click(driver, asking.find_element(By.CSS_SELECTOR, 'button[type="submit"]'))
    assert "+25.00%" in asking.text and "2025-02-28 10억 대비" in asking.text
    assert "+25.00%" in driver.find_element(By.ID, "discovery-results").text
    tables = detail.find_elements(By.CSS_SELECTOR, "#primary-transactions table")
    for table, field, amount in zip(tables, ("sale_sample", "new_jeonse_sample"), ("price_100m", "deposit_100m")):
        cells = [td.text for td in table.find_elements(By.CSS_SELECTOR, "tbody tr:first-child td")]
        filing = expected[field][0]
        assert cells[:2] == [filing["date"], str(filing["floor"])], f"{address}: incorrect contract or floor"
        assert float(cells[2].removesuffix("㎡")) == filing["area_m2"], f"{address}: incorrect area"
        assert abs(float(cells[3].removesuffix("억").replace(",", "")) - filing[amount]) <= 0.000051, f"{address}: incorrect amount"
    print(f"Detail OK | {address}", flush=True)
    click(driver, detail.find_element(By.ID, "primary-close"))
    same_row = driver.find_element(By.CSS_SELECTOR, f'[data-primary="{index}"]')
    click(driver, same_row)
    assert "+25.00%" in driver.find_element(By.ID, "primary-asking").text
    click(driver, detail.find_element(By.ID, "primary-close"))


def check(driver):
    by_region = defaultdict(list)
    regions = {r["code"]: r["name"] for r in load("data/regions.json")["regions"]}
    entries = load("data/discovery/summary.json")["entries"]
    for index, row in enumerate(entries):
        by_region[row["region_code"]].append((index, row))
    catalog = load("data/discovery/households.json")
    sizes = {tuple(row[:4]): row[4] for row in catalog["entries"]}
    full = {raw_key(row): row for row in load("data/discovery/latest.json")["entries"]}
    registry_lots = {row.get("lot_address") for row in load("data/complexes.json")["complexes"]}

    driver.set_page_load_timeout(35)
    driver.execute_cdp_cmd("Network.enable", {})
    driver.execute_cdp_cmd("Network.setBlockedURLs", {"urls": ["*openstreetmap.org*"]})
    driver.get(BASE + "/")
    wait = WebDriverWait(driver, 30)
    wait.until(lambda d: d.execute_script("""
        return performance.getEntriesByType("resource").some(
          item => new URL(item.name).pathname === "/data/discovery/households.json"
        ) && !document.getElementById("search-panel").inert;
    """))
    driver.execute_script("document.documentElement.style.setProperty('scroll-behavior', 'auto', 'important')")
    province = driver.find_element(By.ID, "province-filter")
    district = driver.find_element(By.ID, "district-filter")
    districts = Select(district)
    price_min = driver.find_element(By.ID, "price-min")
    assert price_min.get_attribute("type") == "number"
    assert not visible_ids(driver), "Editing must start before any search is applied"
    price_min.clear()
    price_min.send_keys("12.5")
    assert not visible_ids(driver), "Typing immediately changed the results"
    click(driver, driver.find_element(By.ID, "search-submit"))
    initial = filter_rows(enumerate(entries), (12.5, 100, 59, 165))
    shown = assert_results(driver, initial, "typed budget")
    price_min.clear()
    price_min.send_keys(Keys.ENTER)
    assert "숫자를 입력" in driver.find_element(By.ID, "search-feedback").text
    assert visible_ids(driver) == shown, "Invalid input replaced the results"
    price_min.send_keys("15", Keys.ENTER)
    assert_results(driver, filter_rows(enumerate(entries), (15, 100, 59, 165)), "Enter to search")
    select_value(driver, driver.find_element(By.ID, "sort-filter"), "sample")
    checked_details = set()
    for scope, prefix in (("seoul", "11"), ("gyeonggi", "41")):
        select_value(driver, province, scope)
        codes = {code for code in regions if code.startswith(prefix)}
        assert {option.get_attribute("value") for option in districts.options} == codes | {"all"}, scope
        for interval in (BROAD, NARROW):
            set_range(driver, interval)
            for code in sorted(codes):
                select_value(driver, district, code)
                submit_search(driver)
                context = (regions[code], interval)
                candidates = filter_rows(by_region[code], interval)
                shown = assert_results(driver, candidates, context)
                assert_rank_evidence(driver, candidates, entries, sizes, registry_lots, context)
                if interval == BROAD and scope not in checked_details:
                    buttons = driver.find_elements(By.CSS_SELECTOR, "#discovery-results [data-primary]")
                    cases = [(btn, i) for btn, i in zip(buttons, shown)
                             if sizes.get(size_key(entries[i]), 0) >= 500
                             and entries[i]["sale_count_all_in_period"] >= 3
                             and f'{entries[i]["legal_dong"]} {entries[i]["jibun"]}' not in registry_lots
                             and btn.find_elements(By.XPATH, "./ancestor::tr[1]//span[@class='rank-number']")]
                    if any(full[raw_key(entries[i])]["new_jeonse_sample"] for _, i in cases):
                        assert_detail(driver, wait, cases, entries, full, sizes, regions)
                        checked_details.add(scope)

    assert checked_details == {"seoul", "gyeonggi"}, "Missing Seoul or Gyeonggi detailed sample"
    select_value(driver, province, "all")
    submit_search(driver)
    assert {option.get_attribute("value") for option in districts.options} == set(regions) | {"all"}
    assert districts.first_selected_option.get_attribute("value") == "all"
    expected = filter_rows(enumerate(entries), NARROW)
    first = assert_results(driver, expected, "combined scope")
    click(driver, driver.find_element(By.ID, "discovery-next"))
    second = visible_ids(driver)
    assert len(second) == min(20, len(expected) - len(first))
    assert second and set(second) <= expected and not set(first).intersection(second), "Invalid second page"
    click(driver, driver.find_element(By.ID, "discovery-prev"))
    assert visible_ids(driver) == first, "Previous did not restore first page"
    code = next(code for code in sorted(regions) if filter_rows(by_region[code], BROAD)
                and not filter_rows(by_region[code], (100, 100, 165, 165)))
    select_value(driver, district, code)
    set_range(driver, (100, 100, 165, 165))
    submit_search(driver)
    assert_results(driver, set(), (regions[code], "empty search"))
    click(driver, driver.find_element(By.CSS_SELECTOR, "#search-alternatives button"))
    assert_results(driver, set(), "nearby conditions awaiting search")
    applied = driver.execute_script("""
        return ["price-min","price-max","area-min","area-max"].map(id => +document.getElementById(id).value);
    """)
    matched = filter_rows(by_region[code], applied)
    assert matched
    submit_search(driver)
    assert_results(driver, matched, (regions[code], "nearby conditions"))
    assert districts.first_selected_option.get_attribute("value") == code
    assert not driver.find_element(By.ID, "search-alternatives").is_displayed()
    print(f"Chrome OK | {len(regions)} jurisdictions, two ranges each, numeric budget, explicit search, pagination and details")


def main():
    options = Options()
    for argument in ("--headless=new", "--window-size=1440,960", "--disable-dev-shm-usage", "--no-sandbox"):
        options.add_argument(argument)
    runner_driver = Path(environ.get("CHROMEWEBDRIVER", "")) / "chromedriver"
    driver_path = str(runner_driver) if runner_driver.is_file() else which("chromedriver")
    for attempt in (1, 2):
        try:
            with webdriver.Chrome(options=options, service=Service(executable_path=driver_path)) as driver:
                check(driver)
            return
        except (AssertionError, WebDriverException) as exc:
            print(f"Chrome attempt {attempt}/2 failed: {exc}", flush=True)
            if attempt == 2:
                raise
            sleep(5)


if __name__ == "__main__":
    main()

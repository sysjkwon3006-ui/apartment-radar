"""Run-local history checkpoints. Never store requests, keys, or raw responses."""
import hashlib
import json
import time
from datetime import datetime, timezone
from pathlib import Path

import collect_molit as api

MAX_AGE = 24 * 3600


def digest(obj):
    return hashlib.sha256(json.dumps(obj, sort_keys=True, allow_nan=False).encode()).hexdigest()


def pages(code, month, kind, key, counter, *, probe=False):
    rows = []
    seen = set()
    expected = None
    for page in range(1, api.MAX_PAGES + 1):
        context = f"region={code} month={month} feed={kind} page={page}"
        try:
            params = dict(serviceKey=key, LAWD_CD=code, DEAL_YMD=month,
                          pageNo=page, numOfRows=api.PAGE_SIZE)
            payload = api.fetch_xml(api.ENDPOINTS[kind], params, counter)
            batch, total = api.parse_page(payload)
            if expected is None:
                expected = total
            fingerprint = digest(batch)
            if (total != expected or fingerprint in seen or len(rows) + len(batch) > total
                    or len(batch) > api.PAGE_SIZE):
                raise ValueError
            seen.add(fingerprint)
            for row in batch:
                date = api.contract_date(row)
                if (not date or date[:7].replace("-", "") != month
                        or row.get("sggCd", code).strip() != code):
                    raise ValueError
            rows.extend(batch)
            if probe or len(rows) == total:
                return rows
            time.sleep(0.2)
        except Exception as exc:
            cause = exc.__context__ if isinstance(exc, api.APIError) else None
            raise api.APIError(f"{type(cause or exc).__name__} {context}") from None
    raise api.APIError(f"IncompletePagination {context}")


class Stage:
    def __init__(self, directory, scope, required, resume):
        self.path = Path(directory) / "state.json"
        self.required = required
        self.scope = digest(scope)
        self.counter = [0]
        self.parts = {}
        self.started = time.time()
        if resume:
            try:
                doc = json.loads(self.path.read_text())
                state = doc["state"]
                if (digest(state) != doc["digest"] or state["scope"] != self.scope
                        or not 0 <= state["calls"] <= api.MAX_CALLS
                        or not set(state["parts"]) <= required):
                    raise ValueError
                self.counter[0] = state["calls"]
                self.parts = state["parts"]
                self.started = state["started"]
                self.check_age()
            except (OSError, ValueError, KeyError, TypeError):
                raise api.APIError("Missing or invalid checkpoint") from None
        elif self.path.exists():
            raise api.APIError("Refusing to overwrite an existing checkpoint")

    def check_age(self):
        if not 0 <= time.time() - self.started <= MAX_AGE:
            raise api.APIError("Stale history checkpoint")

    def save(self):
        state = dict(scope=self.scope, started=self.started, parts=self.parts, calls=self.counter[0])
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(dict(state=state, digest=digest(state)), allow_nan=False))
        tmp.replace(self.path)

    def finish(self):
        self.check_age()
        if not self.required or set(self.parts) != self.required:
            raise api.APIError("Incomplete history coverage")
        return dict(started_at_utc=datetime.fromtimestamp(self.started, timezone.utc).isoformat(),
                    max_age_seconds=MAX_AGE, completed_feeds=len(self.parts),
                    expected_feeds=len(self.required))

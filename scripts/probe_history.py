"""Two first pages only. No staging or publication."""
import os
from urllib.parse import unquote

import collect_molit as api
from history_stage import pages


def main():
    key = unquote(api.clean(os.getenv("MOLIT_API_KEY")))
    if not key:
        return 2
    counter = [0]
    failed = False
    for feed in ("sale", "rent"):
        try:
            pages("41290", "202512", feed, key, counter, probe=True)
        except api.APIError as exc:
            print(str(exc))
            failed = True
        else:
            print(f"OK region=41290 month=202512 feed={feed} page=1")
    return int(failed)


if __name__ == "__main__":
    raise SystemExit(main())

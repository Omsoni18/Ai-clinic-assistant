"""Copies the clinic app's settings from Render to Fly.io, for the "Move to Fly.io" workflow.

Reads every environment variable of the Render service (RENDER_API_KEY, RENDER_SERVICE_ID) and
writes them as KEY=VALUE lines to the file given as the first argument, for
`flyctl secrets import`. Values are masked in the GitHub log and never printed. Settings that
fly.toml already sets, or that only make sense on Render, are left out.
"""
import json
import os
import sys
import tomllib
import urllib.request

SKIP_ALWAYS = {"PORT", "REDIS_URL"}  # REDIS_URL is Render's private address, unreachable from Fly.
# Public addresses. start.sh works them out from the Fly app's name; a copied Render address would
# send links, Google sign-in and webhooks back to Render.
ADDRESS_KEYS = {"SITE_URL", "PUBLIC_BASE_URL", "API_PUBLIC_URL", "WEB_ORIGIN"}


def fetch(url: str, key: str) -> list:
    req = urllib.request.Request(url, headers={"Authorization": f"Bearer {key}", "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


def main() -> None:
    out_path = sys.argv[1]
    key = os.environ.get("RENDER_API_KEY", "")
    service = os.environ.get("RENDER_SERVICE_ID", "")
    if not key or not service:
        sys.exit("::error::Add the RENDER_API_KEY secret and the RENDER_SERVICE_ID variable (docs/FLY.md, step 3).")

    with open("fly.toml", "rb") as f:
        skip = SKIP_ALWAYS | set(tomllib.load(f).get("env", {}))

    pairs: dict[str, str] = {}
    cursor = ""
    while True:
        url = f"https://api.render.com/v1/services/{service}/env-vars?limit=100"
        if cursor:
            url += f"&cursor={cursor}"
        page = fetch(url, key)
        if not page:
            break
        for item in page:
            ev = item.get("envVar", {})
            k, v = ev.get("key"), ev.get("value")
            if k in ADDRESS_KEYS and "onrender.com" in (v or ""):
                print(f"Left out {k}: it is the Render address.")
                continue
            if k and v is not None and v != "" and k not in skip:
                pairs[k] = v
        cursor = page[-1].get("cursor", "")
        if not cursor or len(page) < 100:
            break

    for name in ("DATABASE_OWNER_URL", "DATA_ENCRYPTION_KEY", "JWT_SECRET", "APP_DB_PASSWORD"):
        if name not in pairs:
            sys.exit(f"::error::{name} was not found on Render; nothing was copied.")

    with open(out_path, "w") as f:
        for k, v in pairs.items():
            if "\n" in v:
                sys.exit(f"::error::{k} has a line break, which flyctl secrets import cannot read.")
            print(f"::add-mask::{v}")
            f.write(f"{k}={v}\n")
    print(f"Copied {len(pairs)} settings: {', '.join(sorted(pairs))}")


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Fails the build when a page in dist/ is missing search basics, or a known URL is gone.

Checks each sitemap page: one non-empty title (unique across pages), a description,
a canonical equal to its sitemap URL, og:title/og:description/og:url/og:image and twitter:card.
Checks every path in tools/seo-known-urls.txt is served or redirected in _redirects.
"""
import re
import sys
from pathlib import Path

SITE = Path(__file__).resolve().parent.parent
DIST = SITE / "dist"
ORIGIN = "https://tennisintelligence.org"
errors = []


def page_file(path):
    return DIST / path.lstrip("/") / "index.html" if path.endswith("/") else DIST / path.lstrip("/")


def meta(s, attr, name):
    m = re.search(rf'<meta {attr}="{re.escape(name)}" content="([^"]*)"', s)
    return m.group(1).strip() if m else ""


urls = re.findall(r"<loc>([^<]+)</loc>", (DIST / "sitemap.xml").read_text(encoding="utf-8"))
titles = {}
for url in urls:
    path = url.replace(ORIGIN, "") or "/"
    f = page_file(path)
    if not f.exists():
        errors.append(f"{path}: in sitemap but no file")
        continue
    s = f.read_text(encoding="utf-8")
    t = re.search(r"<title>(.*?)</title>", s, re.S)
    title = t.group(1).strip() if t else ""
    if not title:
        errors.append(f"{path}: no title")
    elif title in titles:
        errors.append(f"{path}: same title as {titles[title]}")
    titles[title] = path
    if not meta(s, "name", "description"):
        errors.append(f"{path}: no description")
    c = re.search(r'<link rel="canonical" href="([^"]*)"', s)
    if not c or c.group(1) != url:
        errors.append(f"{path}: canonical {c.group(1) if c else 'missing'} != {url}")
    for tag in ("og:title", "og:description", "og:url", "og:image"):
        if not meta(s, "property", tag):
            errors.append(f"{path}: no {tag}")
    if not meta(s, "name", "twitter:card"):
        errors.append(f"{path}: no twitter:card")

redirects = SITE / "_redirects"
sources = set()
if redirects.exists():
    for line in redirects.read_text(encoding="utf-8").splitlines():
        parts = line.split()
        if len(parts) >= 2 and not line.startswith("#"):
            sources.add(parts[0])
for line in (SITE / "tools/seo-known-urls.txt").read_text(encoding="utf-8").splitlines():
    path = line.strip()
    if not path or path.startswith("#"):
        continue
    if not page_file(path).exists() and path not in sources:
        errors.append(f"{path}: was published, now neither served nor redirected")

if errors:
    print("seo-check FAILED:\n  " + "\n  ".join(errors))
    sys.exit(1)
print(f"seo-check: {len(urls)} pages OK, known URLs all served or redirected")

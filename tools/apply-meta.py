#!/usr/bin/env python3
"""Writes title, description, canonical and share tags from tools/page-meta.json into each static page."""
import html, json, re
from pathlib import Path

SITE = Path(__file__).resolve().parent.parent
cfg = json.loads((SITE / "tools/page-meta.json").read_text(encoding="utf-8"))
START, END = "<!-- meta:start (tools/apply-meta.py) -->", "<!-- meta:end -->"

for rel, m in cfg["pages"].items():
    p = SITE / rel
    if not p.exists():
        print(f"apply-meta: {rel} missing, skipped")
        continue
    s = p.read_text(encoding="utf-8")
    e = lambda x: html.escape(x, quote=True)
    s = re.sub(r"<title>.*?</title>", f"<title>{e(m['title'])}</title>", s, count=1, flags=re.S)
    s = re.sub(r'<meta name="description" content="[^"]*">', f'<meta name="description" content="{e(m["description"])}">', s, count=1)
    s = re.sub(r'<link rel="canonical" href="[^"]*">', f'<link rel="canonical" href="{m["url"]}">', s, count=1)
    block = "\n".join([
        START,
        '<meta property="og:type" content="website">',
        '<meta property="og:site_name" content="Tennis Intelligence">',
        f'<meta property="og:title" content="{e(m["title"])}">',
        f'<meta property="og:description" content="{e(m["description"])}">',
        f'<meta property="og:url" content="{m["url"]}">',
        f'<meta property="og:image" content="{cfg["image"]}">',
        '<meta property="og:image:width" content="1200">',
        '<meta property="og:image:height" content="630">',
        '<meta name="twitter:card" content="summary_large_image">',
        END,
    ])
    if START in s:
        s = re.sub(re.escape(START) + r".*?" + re.escape(END), block, s, count=1, flags=re.S)
    else:
        s = re.sub(r'(<link rel="canonical" href="[^"]*">)', r"\1\n" + block.replace("\\", "\\\\"), s, count=1)
    p.write_text(s, encoding="utf-8")
print(f"apply-meta: {len(cfg['pages'])} pages")

#!/usr/bin/env python3
"""Builds videos/index.html from the short-video posting log.

Reads posts.csv from the social-media-video repo (override with POSTS_CSV) and keeps
YouTube uploads that are public and belong to a general tennis video (a folder named
YYYY-MM-DD-NN-keyword at the root of that repo; MainDraw promos live elsewhere and are left out).
Run from anywhere: python3 tools/build-videos.py
"""
import csv
import html
import json
import os
import re
import sys
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

SITE = Path(__file__).resolve().parent.parent
VIDEO_REPO = Path(os.environ.get("VIDEO_REPO", Path.home() / "Developer/social-media-video"))
POSTS = Path(os.environ.get("POSTS_CSV", VIDEO_REPO / "_data/posts.csv"))
OUT = SITE / "videos/index.html"
CATS = SITE / "tools/video-categories.json"
META = SITE / "videos/meta"
SITEMAP = SITE / "sitemap.xml"
ORIGIN = "https://tennisintelligence.org"
# Static pages in the sitemap (video pages are added from videos/meta/).
STATIC_PAGES = ["/", "/plots/", "/topics/", "/radar/", "/styles/", "/data/", "/usta/", "/videos/",
                "/maindraw/", "/about/"]
LONG_S = 180  # longer than this is a long video (16:9), not a Short

FOLLOW = [
    ("TikTok", "https://www.tiktok.com/@maindraw.tennis"),
    ("Instagram", "https://www.instagram.com/maindrawtennis/"),
    ("X", "https://x.com/maindraw_tennis"),
]
OTHER = {"tiktok": "TikTok", "instagram": "Instagram", "x": "X"}


def explainer_keys():
    keys = set()
    for p in VIDEO_REPO.iterdir():
        m = re.match(r"^\d{4}-\d{2}-\d{2}-(\d+-.+)$", p.name)
        if p.is_dir() and m:
            keys.add(m.group(1))
    return keys


def clean_title(t):
    t = re.sub(r"\s*#shorts\b", "", t, flags=re.I)
    t = re.sub(r"\s*\((re-cut|first upload)\)$", "", t)
    return t.strip()


def load():
    keys = explainer_keys()
    rows = list(csv.DictReader(POSTS.open(encoding="utf-8")))
    others = {}
    for r in rows:
        if r["platform"] in OTHER and r["status"] == "public" and r["url"]:
            others.setdefault(r["video"], {}).setdefault(r["platform"], r["url"])
    vids = {}
    for r in rows:
        if r["platform"] != "youtube" or r["status"] != "public" or r["video"] not in keys:
            continue
        if not r["platform_id"] or not r["posted_et"]:
            continue
        prev = vids.get(r["video"])
        if prev and prev["posted_et"] >= r["posted_et"]:
            continue
        vids[r["video"]] = r
    out = []
    for v, r in vids.items():
        try:
            secs = float(r["length_s"] or 0)
        except ValueError:
            secs = 0
        out.append({
            "key": v,
            "id": r["platform_id"],
            "title": clean_title(r["title"]),
            "date": r["posted_et"][:10],
            "posted": r["posted_et"],
            "secs": secs,
            "long": secs > LONG_S,
            "others": others.get(v, {}),
        })
    out.sort(key=lambda x: x["posted"], reverse=True)
    return out


def fmt_len(s):
    s = int(round(s))
    return f"{s // 60}:{s % 60:02d}"


def fmt_date(d):
    y, m, dd = d.split("-")
    months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split()
    return f"{int(dd)} {months[int(m) - 1]} {y}"


def iso_dur(s):
    s = int(round(s))
    return f"PT{s // 60}M{s % 60}S"


def card(v):
    e = html.escape
    thumb = f"https://i.ytimg.com/vi/{v['id']}/{'hqdefault' if v['long'] else 'oar2'}.jpg"
    fallback = f"https://i.ytimg.com/vi/{v['id']}/hqdefault.jpg"
    links = [f'<a href="https://www.youtube.com/{"watch?v=" if v["long"] else "shorts/"}{v["id"]}">YouTube</a>']
    for p in ("tiktok", "instagram", "x"):
        if p in v["others"]:
            links.append(f'<a href="{e(v["others"][p])}">{OTHER[p]}</a>')
    return f"""      <li id="v-{v['key']}" class="vid-card{' vid-card-long' if v['long'] else ''}">
        <button type="button" class="vid-play" data-id="{v['id']}" aria-label="Play: {e(v['title'])}">
          <img src="{thumb}" alt="" loading="lazy" width="{480 if v['long'] else 405}" height="{360 if v['long'] else 720}" onerror="this.onerror=null;this.src='{fallback}'">
          <span class="vid-len">{fmt_len(v['secs']) if v['secs'] else ''}</span>
          <span class="vid-icon" aria-hidden="true"></span>
        </button>
        {'<p class="kicker vid-kind">Long video · ' + fmt_len(v['secs']) + '</p>' if v['long'] else ''}<h3>{f'<a href="/videos/{v["slug"]}/">{e(v["title"])}</a>' if v.get("slug") else e(v['title'])}</h3>
        <p class="vid-meta"><time datetime="{v['date']}">{fmt_date(v['date'])}</time> · {' · '.join(links)}</p>
      </li>"""


def jsonld(vids):
    items = []
    for i, v in enumerate(vids, 1):
        items.append({
            "@type": "ListItem", "position": i,
            "item": {
                "@type": "VideoObject",
                "name": v["title"],
                "description": v["title"],
                "thumbnailUrl": f"https://i.ytimg.com/vi/{v['id']}/hqdefault.jpg",
                "uploadDate": eastern_iso(v["posted"]),
                "duration": iso_dur(v["secs"]) if v["secs"] else None,
                "embedUrl": f"https://www.youtube-nocookie.com/embed/{v['id']}",
            },
        })
    for it in items:
        it["item"] = {k: x for k, x in it["item"].items() if x is not None}
    data = {"@context": "https://schema.org", "@type": "ItemList", "itemListElement": items}
    return json.dumps(data, ensure_ascii=False, indent=1).replace("</", "<\\/")


NAV = [("Home", "/"), ("Plots", "/plots/"), ("Topics", "/topics/"), ("Radar", "/radar/"),
       ("Styles", "/styles/"), ("Data", "/data/"), ("USTA", "/usta/"), ("Videos", "/videos/"),
       ("MainDraw", "/maindraw/")]


def eastern_iso(posted):
    """posts.csv times are US Eastern wall-clock; give them the right offset (EST or EDT)."""
    t = datetime.strptime(posted.strip()[:16], "%Y-%m-%d %H:%M").replace(tzinfo=ZoneInfo("America/New_York"))
    return t.isoformat()


def nav(label):
    lines = []
    links = NAV + ([("About", "/about/")] if label == "Footer" else [])
    for name, href in links:
        cur = ' aria-current="page"' if name == "Videos" else ""
        lines.append(f'    <a href="{href}"{cur}>{name}</a>')
    return f'  <nav class="site-nav" aria-label="{label}">\n' + "\n".join(lines) + "\n  </nav>"


def sections(vids):
    cfg = json.loads(CATS.read_text(encoding="utf-8"))["sections"]
    by_key = {v["key"]: v for v in vids}
    used, out = set(), []
    for c in cfg:
        items = [by_key[k] for k in c["videos"] if k in by_key]
        used.update(v["key"] for v in items)
        if items:
            out.append({**c, "items": items})
    rest = [v for v in vids if v["key"] not in used]
    if rest:
        print("build-videos: WARNING no section for: " + ", ".join(v["key"] for v in rest)
              + " (add them to tools/video-categories.json)")
        out.append({"id": "more", "title": "More videos", "blurb": "", "items": rest})
    return out


def section_html(c):
    e = html.escape
    blurb = f'\n      <p class="vid-blurb">{e(c["blurb"])}</p>' if c["blurb"] else ""
    return f"""  <section class="vid-section" id="{c['id']}" aria-labelledby="{c['id']}-title">
    <header class="vid-head">
      <h2 id="{c['id']}-title">{e(c['title'])} <span class="num">{len(c['items'])}</span></h2>{blurb}
    </header>
    <ul class="vid-grid">
{chr(10).join(card(v) for v in c['items'])}
    </ul>
  </section>"""


def page(vids):
    secs = sections(vids)
    follow = " · ".join(f'<a href="{u}">{n}</a>' for n, u in FOLLOW)
    chips = "\n".join(
        f'      <li><a href="#{c["id"]}">{html.escape(c["title"])} <span class="num">{len(c["items"])}</span></a></li>'
        for c in secs)
    body = "\n\n".join(section_html(c) for c in secs)
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Videos · Tennis Intelligence</title>
<meta name="description" content="Short tennis explainers: scoring, rules, rankings, equipment, junior tennis and the numbers behind the pros. {len(vids)} videos by topic.">
<link rel="canonical" href="https://tennisintelligence.org/videos/">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Tennis Intelligence">
<meta property="og:title" content="Videos · Tennis Intelligence">
<meta property="og:description" content="Short tennis explainers: scoring, rules, rankings, equipment, junior tennis and the numbers behind the pros. {len(vids)} videos by topic.">
<meta property="og:url" content="https://tennisintelligence.org/videos/">
<meta property="og:image" content="https://tennisintelligence.org/assets/share.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#f4efe4">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="preconnect" href="https://i.ytimg.com">
<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=Instrument+Serif:ital@0;1&family=Syne:wght@600;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="../assets/site.css?v=23">
<link rel="stylesheet" href="../assets/videos.css?v=6">
<script type="application/ld+json">
{jsonld(vids)}
</script>
</head>
<body class="videos-page">
<a class="skip" href="#main">Skip to content</a>
<header class="masthead">
  <div class="brand-block">
    <a class="brand" href="../">
      <svg class="mark" viewBox="0 0 54 30" aria-hidden="true">
        <rect x="1" y="1" width="52" height="28"></rect>
        <line x1="27" y1="1" x2="27" y2="29"></line>
        <rect x="13" y="6" width="28" height="18"></rect>
        <line x1="13" y1="15" x2="41" y2="15"></line>
      </svg>
      <span>Tennis Intelligence</span>
    </a>
    <p class="issue">A tennis data journal · short explainers on video</p>
  </div>
{nav("Site")}
</header>

<main id="main">
  <section class="opener" aria-labelledby="videos-title">
    <p class="kicker">Videos · <span class="num">{len(vids)}</span> explainers</p>
    <h1 id="videos-title">Tennis, explained in a <em>minute</em>.</h1>
    <p class="pitch">Short explainers on scoring, rules, rankings, gear, junior tennis and the numbers behind the pros. Grouped by topic, related videos side by side. Tap a video to play it here.</p>
    <p class="pitch-note">Also on {follow}.</p>
  </section>

  <nav class="vid-jump" aria-label="Video topics">
    <ul>
{chips}
    </ul>
  </nav>

{body}
</main>

<footer class="footer">
  <p class="credit">Videos play from YouTube (privacy-enhanced mode: nothing loads from YouTube until you press play). Support: <a href="mailto:admin@tennisintelligence.org">admin@tennisintelligence.org</a>. © 2026 Tennis Intelligence LLC.</p>
{nav("Footer")}
</footer>
<script>
document.addEventListener("click", function (e) {{
  var b = e.target.closest(".vid-play");
  if (!b) return;
  var f = document.createElement("iframe");
  f.src = "https://www.youtube-nocookie.com/embed/" + b.dataset.id + "?autoplay=1&playsinline=1&rel=0";
  f.title = b.getAttribute("aria-label").replace(/^Play: /, "");
  f.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
  f.allowFullscreen = true;
  f.className = "vid-frame";
  b.replaceWith(f);
}});
</script>
</body>
</html>
"""


HOME = SITE / "index.html"
HOME_START = "  <!-- videos:start (written by tools/build-videos.py) -->\n"
HOME_END = "  <!-- videos:end -->"


def home_block(vids):
    e = html.escape
    latest = [v for v in vids if not v["long"]][:4]
    cards = "\n".join(f"""        <li><a href="videos/#v-{v['key']}">
          <span class="hv-thumb"><img src="https://i.ytimg.com/vi/{v['id']}/oar2.jpg" alt="" loading="lazy" width="405" height="720" onerror="this.onerror=null;this.src='https://i.ytimg.com/vi/{v['id']}/hqdefault.jpg'"><span class="hv-len">{fmt_len(v['secs']) if v['secs'] else ''}</span></span>
          <b>{e(v['title'])}</b>
        </a></li>""" for v in latest)
    return f"""  <section class="home-videos" aria-labelledby="home-videos-title" data-reveal>
    <div class="section-head">
      <p class="kicker">Videos · <span class="num">{len(vids)}</span> explainers</p>
      <h2 id="home-videos-title">Tennis, explained in a minute.</h2>
    </div>
    <ul class="hv-grid">
{cards}
    </ul>
    <p class="actions">
      <a class="button" href="videos/">All {len(vids)} videos by topic <span aria-hidden="true">→</span></a>
    </p>
  </section>
"""


def write_home(vids):
    s = HOME.read_text(encoding="utf-8")
    a, b = s.find(HOME_START), s.find(HOME_END)
    if a < 0 or b < a:
        print("build-videos: WARNING videos markers not found in index.html; home block not updated")
        return
    s = s[:a + len(HOME_START)] + home_block(vids) + s[b:]
    HOME.write_text(s, encoding="utf-8")


def load_meta():
    metas = {}
    if META.exists():
        for f in sorted(META.glob("*.json")):
            m = json.loads(f.read_text(encoding="utf-8"))
            m["key"] = f.stem
            for need in ("slug", "title", "description", "updated", "answer", "body", "sources"):
                if not m.get(need):
                    sys.exit(f"build-videos: {f.name} has no {need}")
            if not any(s.get("url", "").startswith("http") for s in m["sources"]):
                sys.exit(f"build-videos: {f.name} has no checked source link")
            metas[f.stem] = m
    slugs = [m["slug"] for m in metas.values()]
    if len(slugs) != len(set(slugs)):
        sys.exit("build-videos: two meta files share a slug")
    return metas


def video_ld(v, m):
    d = {
        "@context": "https://schema.org",
        "@graph": [
            {"@type": "VideoObject", "name": v["title"], "description": m["description"],
             "thumbnailUrl": f"https://i.ytimg.com/vi/{v['id']}/hqdefault.jpg",
             "uploadDate": eastern_iso(v["posted"]),
             "duration": iso_dur(v["secs"]) if v["secs"] else None,
             "embedUrl": f"https://www.youtube-nocookie.com/embed/{v['id']}"},
            {"@type": "BreadcrumbList", "itemListElement": [
                {"@type": "ListItem", "position": 1, "name": "Videos", "item": f"{ORIGIN}/videos/"},
                {"@type": "ListItem", "position": 2, "name": m["title"], "item": f"{ORIGIN}/videos/{m['slug']}/"}]},
        ],
    }
    d["@graph"][0] = {k: x for k, x in d["@graph"][0].items() if x is not None}
    return json.dumps(d, ensure_ascii=False, indent=1).replace("</", "<\\/")


def video_page(v, m, by_key):
    e = html.escape
    url = f"{ORIGIN}/videos/{m['slug']}/"
    title = f"{m['title']} · Tennis Intelligence"
    related = [by_key[k] for k in m.get("related", []) if k in by_key][:4]
    rel_html = ""
    if related:
        rel_html = f"""
  <section class="vp-related" aria-labelledby="vp-rel-title">
    <h2 id="vp-rel-title">Related videos</h2>
    <ul class="vid-grid">
{chr(10).join(card(r) for r in related)}
    </ul>
  </section>"""
    src = "\n".join(
        f'      <li><a href="{e(s["url"])}">{e(s["title"])}</a>{" — " + e(s["supports"]) if s.get("supports") else ""}</li>'
        for s in m["sources"])
    md = ""
    if m.get("maindraw"):
        md = ('<p>Keeping track of a junior\'s results? <a href="/maindraw/">MainDraw</a>, an unofficial app by the '
              'same maker, looks up National Ranking and UTR on a USTA players list and scores the match.</p>')
    watch = f'https://www.youtube.com/{"watch?v=" if v["long"] else "shorts/"}{v["id"]}'
    body = "\n".join(m["body"]) if isinstance(m["body"], list) else m["body"]
    answer = "\n".join(m["answer"]) if isinstance(m["answer"], list) else m["answer"]
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{e(title)}</title>
<meta name="description" content="{e(m['description'])}">
<link rel="canonical" href="{url}">
<meta property="og:type" content="article">
<meta property="og:site_name" content="Tennis Intelligence">
<meta property="og:title" content="{e(m['title'])}">
<meta property="og:description" content="{e(m['description'])}">
<meta property="og:url" content="{url}">
<meta property="og:image" content="https://i.ytimg.com/vi/{v['id']}/hqdefault.jpg">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#f4efe4">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="preconnect" href="https://i.ytimg.com">
<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=Instrument+Serif:ital@0;1&family=Syne:wght@600;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/assets/site.css?v=23">
<link rel="stylesheet" href="/assets/videos.css?v=6">
<script type="application/ld+json">
{video_ld(v, m)}
</script>
</head>
<body class="videos-page video-detail">
<a class="skip" href="#main">Skip to content</a>
<header class="masthead">
  <div class="brand-block">
    <a class="brand" href="/">
      <svg class="mark" viewBox="0 0 54 30" aria-hidden="true">
        <rect x="1" y="1" width="52" height="28"></rect>
        <line x1="27" y1="1" x2="27" y2="29"></line>
        <rect x="13" y="6" width="28" height="18"></rect>
        <line x1="13" y1="15" x2="41" y2="15"></line>
      </svg>
      <span>Tennis Intelligence</span>
    </a>
    <p class="issue">A tennis data journal · short explainers on video</p>
  </div>
{nav("Site")}
</header>

<main id="main">
  <article class="vp">
    <header class="vp-head">
      <p class="kicker"><a href="/videos/">Videos</a> · <a href="/videos/#{e(m.get('section', ''))}">{e(m.get('section_title', 'Junior tennis'))}</a></p>
      <h1>{e(m['title'])}</h1>
      <div class="vp-answer">
{answer}
      </div>
    </header>
    <div class="vp-video">
      <ul class="vid-grid vp-player">
{card(v)}
      </ul>
    </div>
    <div class="vp-body">
{body}
      <aside class="vp-next">
        <p>All the USTA junior points tables, Level 1 to Level 7, and how national standings add up: <a href="/usta/">USTA junior points and rankings</a>.</p>
        {md}
      </aside>
      <section class="vp-sources" aria-labelledby="vp-src-title">
        <h2 id="vp-src-title">Sources</h2>
        <ul>
{src}
        </ul>
        <p class="vp-checked">Checked against these sources on <time datetime="{m['updated']}">{fmt_date(m['updated'])}</time>. Spot an error? <a href="mailto:admin@tennisintelligence.org">admin@tennisintelligence.org</a>. Not affiliated with USTA or Universal Tennis.</p>
      </section>
    </div>{rel_html}
  </article>
</main>

<footer class="footer">
  <p class="credit">Videos play from YouTube (privacy-enhanced mode: nothing loads from YouTube until you press play). <a href="{watch}">Watch on YouTube</a>. © 2026 Tennis Intelligence LLC.</p>
{nav("Footer")}
</footer>
<script>
document.addEventListener("click", function (e) {{
  var b = e.target.closest(".vid-play");
  if (!b) return;
  var f = document.createElement("iframe");
  f.src = "https://www.youtube-nocookie.com/embed/" + b.dataset.id + "?autoplay=1&playsinline=1&rel=0";
  f.title = b.getAttribute("aria-label").replace(/^Play: /, "");
  f.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
  f.allowFullscreen = true;
  f.className = "vid-frame";
  b.replaceWith(f);
}});
</script>
</body>
</html>
"""


def write_sitemap(pages):
    lines = ['<?xml version="1.0" encoding="UTF-8"?>',
             '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">']
    for path in STATIC_PAGES:
        lines.append(f"  <url><loc>{ORIGIN}{path}</loc></url>")
    for path, lastmod in pages:
        lines.append(f"  <url><loc>{ORIGIN}{path}</loc><lastmod>{lastmod}</lastmod></url>")
    lines.append("</urlset>")
    SITEMAP.write_text("\n".join(lines) + "\n", encoding="utf-8")


def main():
    metas = load_meta()
    if not POSTS.exists():
        if metas:
            sys.exit(f"build-videos: {POSTS} not found, and video pages exist; refusing to build stale pages")
        print(f"build-videos: {POSTS} not found; keeping the committed videos/index.html")
        return
    vids = load()
    if not vids:
        sys.exit("build-videos: no public YouTube explainers found")
    by_key = {v["key"]: v for v in vids}
    for k, m in metas.items():
        if k not in by_key:
            sys.exit(f"build-videos: videos/meta/{k}.json has no public YouTube video")
        by_key[k]["slug"] = m["slug"]
    OUT.parent.mkdir(exist_ok=True)
    OUT.write_text(page(vids), encoding="utf-8")
    write_home(vids)
    pages = []
    for k, m in metas.items():
        d = SITE / "videos" / m["slug"]
        d.mkdir(parents=True, exist_ok=True)
        (d / "index.html").write_text(video_page(by_key[k], m, by_key), encoding="utf-8")
        pages.append((f"/videos/{m['slug']}/", m["updated"]))
    write_sitemap(pages)
    if metas:
        print(f"build-videos: {len(metas)} video pages")
    print(f"build-videos: {len(vids)} videos ({sum(v['long'] for v in vids)} long) -> {OUT.relative_to(SITE)}")


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
import json
import html
import os
import sys
import time
import re
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright
from chromiumExecutable import chromium_launch_kwargs


DIAGNOSTIC_KEYS = (
    "pageSignalsAvailable", "loginPromptVisible", "loginRoute",
    "checkpointRoute", "restrictionNoticeVisible", "unavailableNoticeVisible",
    "accountMenuVisible", "exactRecordSeen", "rootVideoDeclared",
    "attachedVideoDeclared", "exactRecordHasImageVersions",
    "exactNestedSameCodeRecordSeen", "exactRecordMediaTypeSeen",
    "exactRecordTextOnly",
)

# Prefer IPv4 on container hosts. Railway (and similar headless environments)
# can stall or drop Threads GraphQL on IPv6 while a local browser succeeds.
CHROMIUM_ARGS = [
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--disable-ipv6",
]


def record_diagnostic_signals(value, expected_code, diagnostics):
    records = []
    if find_post_records(value, expected_code, records):
        diagnostics["exactNestedSameCodeRecordSeen"] = True
    if records:
        diagnostics["exactRecordSeen"] = True

    def declares_video(media):
        if not isinstance(media, dict):
            return False
        if media.get("media_type") == 2 or bool(media.get("video_versions")):
            return True
        return any(
            isinstance(item, dict)
            and (item.get("media_type") == 2 or bool(item.get("video_versions")))
            for item in media.get("carousel_media") or []
        )

    def declares_images(media):
        if not isinstance(media, dict):
            return False
        versions = media.get("image_versions2")
        if isinstance(versions, dict) and bool(versions.get("candidates")):
            return True
        return any(
            isinstance(item, dict)
            and isinstance(item.get("image_versions2"), dict)
            and bool(item["image_versions2"].get("candidates"))
            for item in media.get("carousel_media") or []
        )

    # Threads media_type 19 is a text-only post. Only a full record carries
    # media_type; a bare code/permalink stub does not, so "seen" alone cannot
    # tell a text post from a record whose media Threads withheld.
    text_only_seen = False
    any_media_declared = False
    record_post_text(records, diagnostics)
    for record in records:
        if isinstance(record.get("media_type"), int):
            diagnostics["exactRecordMediaTypeSeen"] = True
        if record.get("media_type") == 19:
            text_only_seen = True
        if declares_video(record):
            diagnostics["rootVideoDeclared"] = True
        if declares_images(record):
            diagnostics["exactRecordHasImageVersions"] = True
        app_info = record.get("text_post_app_info") or {}
        share_info = app_info.get("share_info") or {}
        attached = (
            app_info.get("linked_inline_media")
            or share_info.get("quoted_attachment_post")
            or share_info.get("quoted_post")
            or share_info.get("reposted_post")
            or record.get("reposted_post")
        )
        if declares_video(attached):
            diagnostics["attachedVideoDeclared"] = True
        if attached and not declares_video(attached):
            any_media_declared = True
    # Payloads arrive one at a time; remember media from earlier payloads so
    # a later bare text record never relabels a post that has media.
    # Internal "_" keys never leave the helper (emit uses an allowlist).
    if any_media_declared:
        diagnostics["_attachedMediaDeclared"] = True
    if text_only_seen:
        diagnostics["_textOnlyRecord"] = True
    has_media = any(diagnostics.get(key) for key in (
        "rootVideoDeclared", "exactRecordHasImageVersions",
        "attachedVideoDeclared", "_attachedMediaDeclared"))
    if diagnostics.get("_textOnlyRecord") and not has_media:
        diagnostics["exactRecordTextOnly"] = True
    else:
        diagnostics.pop("exactRecordTextOnly", None)


def record_post_text(records, diagnostics):
    # Remember the caption and author of the exact post only. records holds
    # nothing but records whose own code matches the requested post, so a
    # quoted or reposted post's text is never collected. Two different texts
    # for the same code are treated as unverifiable. Stored under internal
    # "_" keys, which never reach the diagnostics line.
    for record in records:
        caption = record.get("caption")
        text = caption.get("text") if isinstance(caption, dict) else None
        if not isinstance(text, str) or not text.strip():
            continue
        diagnostics["_postCode"] = record.get("code") or record.get("shortcode")
        user = record.get("user") if isinstance(record.get("user"), dict) else {}
        avatar = user.get("profile_pic_url")
        taken_at = record.get("taken_at")
        details = {
            "text": text.strip(),
            "username": user.get("username") if isinstance(user.get("username"), str) else None,
            "fullName": user.get("full_name") if isinstance(user.get("full_name"), str) else None,
            "avatarUrl": avatar if allowed_media_url(avatar) else None,
            "takenAt": taken_at if isinstance(taken_at, int) and taken_at > 0 else None,
        }
        previous = diagnostics.get("_postText")
        if previous is None:
            diagnostics["_postText"] = details
        elif previous["text"] != details["text"]:
            diagnostics["_postTextConflict"] = True
        else:
            for key, value in details.items():
                if previous.get(key) is None and value is not None:
                    previous[key] = value


def text_only_post_details(record_signals, exact_post_url):
    """Text and author of a confirmed text-only exact post, or None."""
    if not record_signals.get("exactRecordTextOnly"):
        return None
    return original_post_details(record_signals, exact_post_url)


def original_post_details(record_signals, exact_post_url):
    """Caption evidence already captured from the exact post, including media posts."""
    if record_signals.get("_postTextConflict"):
        return None
    details = record_signals.get("_postText")
    if not details:
        return None
    match = re.search(r"/@([^/?#]+)/post/", exact_post_url or "")
    url_handle = match.group(1).lower() if match else None
    username = (details.get("username") or "").lower()
    # The record's author must be the account in the verified permalink.
    if url_handle and username and url_handle != username:
        return None
    return dict(details)


def emit_page_diagnostics(page, record_signals):
    # This is observation only. Never return page text, cookies, identities,
    # titles, or URLs; positive UI evidence is not a complete session test.
    signals = {}
    try:
        signals = page.evaluate(
            r"""() => {
              const visible = (element) => Boolean(element && element.getClientRects().length);
              const bodyText = document.body ? document.body.innerText : '';
              const controls = [...document.querySelectorAll('button, a, [role="button"], [role="menuitem"]')]
                .filter(visible);
              const labeled = (pattern) => controls.some((element) =>
                pattern.test((element.getAttribute('aria-label') || element.innerText || '').trim()));
              return {
                pageSignalsAvailable: true,
                loginPromptVisible: [...document.querySelectorAll('input[type="password"]')].some(visible)
                  || labeled(/^(log in|login|continue with instagram)$/i),
                loginRoute: /\/(login|accounts\/login)(\/|$)/i.test(location.pathname),
                checkpointRoute: /\/(checkpoint|challenge)(\/|$)/i.test(location.pathname),
                restrictionNoticeVisible: /this content isn['’]t available to everyone|it can['’]t be seen by certain audiences/i.test(bodyText),
                unavailableNoticeVisible: /this (post|content) (isn['’]t|is not) available|content unavailable/i.test(bodyText),
                accountMenuVisible: labeled(/^(log out|logout|switch accounts)$/i),
              };
            }"""
        )
    except Exception:
        pass
    source = dict(signals) if isinstance(signals, dict) else {}
    source.update({key: value for key, value in record_signals.items()
                   if key in ("exactRecordSeen", "rootVideoDeclared", "attachedVideoDeclared",
                              "exactRecordHasImageVersions", "exactNestedSameCodeRecordSeen",
                              "exactRecordMediaTypeSeen", "exactRecordTextOnly")})
    safe = {key: source.get(key) is True for key in DIAGNOSTIC_KEYS}
    print("HARMONY_THREADS_DIAGNOSTICS:" + json.dumps(safe, separators=(",", ":")))


def load_netscape_cookies(cookie_path):
    cookies = []
    if not cookie_path or not os.path.isfile(cookie_path):
        return cookies

    now = int(time.time())
    with open(cookie_path, "r", encoding="utf-8", errors="replace") as handle:
        for raw_line in handle:
            line = raw_line.strip()
            http_only = False
            if not line:
                continue
            if line.startswith("#HttpOnly_"):
                line = line[len("#HttpOnly_"):]
                http_only = True
            elif line.startswith("#"):
                continue

            parts = line.split("\t")
            if len(parts) < 7:
                continue

            domain, _, cookie_path_value, secure, expires, name = parts[:6]
            value = "\t".join(parts[6:])
            normalized_domain = domain.lstrip(".").lower()
            if not (
                normalized_domain == "threads.com"
                or normalized_domain.endswith(".threads.com")
                or normalized_domain == "threads.net"
                or normalized_domain.endswith(".threads.net")
            ):
                continue

            try:
                expiry = int(expires)
            except ValueError:
                expiry = 0
            if expiry > 0 and expiry < now:
                continue

            item = {
                "name": name,
                "value": value,
                "domain": domain,
                "path": cookie_path_value or "/",
                "secure": secure.upper() == "TRUE",
                "httpOnly": http_only,
            }
            if expiry > 0:
                item["expires"] = expiry
            cookies.append(item)

    return cookies


def allowed_media_url(value):
    if not isinstance(value, str) or not value.startswith(("http://", "https://")):
        return False
    try:
        host = (urlparse(value).hostname or "").lower()
    except ValueError:
        return False
    return (
        host.endswith(".fbcdn.net")
        or host.endswith(".cdninstagram.com")
        or host.endswith(".threads.com")
        or host.endswith(".threads.net")
    )


def canonical_post_url(value):
    if not isinstance(value, str):
        return None
    match = re.search(
        r"https?://(?:www\.)?threads\.(?:com|net)/@[^/?#]+/post/[A-Za-z0-9_-]+",
        value,
        re.IGNORECASE,
    )
    return match.group(0) if match else None


def permalinks_from_text(text):
    decoded = html.unescape(text or "")
    # Threads places the post permalink inside hydrated JSON using several
    # escape styles. Decode only URL punctuation before matching; the result
    # is still accepted only when the page exposes exactly one post URL.
    decoded = re.sub(r"\\u002[fF]", "/", decoded)
    decoded = re.sub(r"\\u003[aA]", ":", decoded)
    decoded = re.sub(r"\\u002[eE]", ".", decoded)
    decoded = decoded.replace(r"\/", "/")

    found = []
    seen = set()
    for match in re.finditer(
        r"https?://(?:www\.)?threads\.(?:com|net)/@[A-Za-z0-9._]+/post/[A-Za-z0-9_-]+",
        decoded,
        re.IGNORECASE,
    ):
        exact = canonical_post_url(match.group(0))
        if not exact:
            continue
        key = exact.lower()
        if key in seen:
            continue
        seen.add(key)
        found.append(exact)

    # Some hydrated payloads store only the pathname. It is safe to promote
    # one unique pathname, but never choose between multiple feed posts.
    for match in re.finditer(
        r"(?<![A-Za-z0-9._-])/@[A-Za-z0-9._]+/post/[A-Za-z0-9_-]+",
        decoded,
        re.IGNORECASE,
    ):
        exact = "https://www.threads.com" + match.group(0)
        key = exact.lower()
        if key in seen:
            continue
        seen.add(key)
        found.append(exact)
    return found



def find_post_records(value, expected_code, found, exact_ancestor=False):
    # Keep descending after a match: an exact-code wrapper can contain the
    # fuller record for that same post. Every child must match independently.
    # The return value is diagnostic only: nested same-code record observed.
    nested_same_code = False
    if isinstance(value, dict):
        expected = str(expected_code or "").lower()
        identities = [
            value.get("code"),
            value.get("shortcode"),
        ]
        permalink = canonical_post_url(
            value.get("permalink")
            or value.get("url")
            or ""
        )
        if permalink:
            identities.append(
                urlparse(permalink).path.rstrip("/").split("/")[-1]
            )
        matched = bool(expected) and any(
            str(identity or "").lower() == expected
            for identity in identities
        )
        if matched:
            found.append(value)
            nested_same_code = exact_ancestor
        for child in value.values():
            child_nested = find_post_records(child, expected_code, found,
                                             exact_ancestor or matched)
            nested_same_code = nested_same_code or child_nested
    elif isinstance(value, list):
        for child in value:
            child_nested = find_post_records(child, expected_code, found, exact_ancestor)
            nested_same_code = nested_same_code or child_nested
    return nested_same_code


def best_media_url(media):
    if not isinstance(media, dict):
        return None
    for version in media.get("video_versions") or []:
        value = version.get("url") if isinstance(version, dict) else None
        if allowed_media_url(value):
            return value

    images = (media.get("image_versions2") or {}).get("candidates") or []
    images = sorted(
        (item for item in images if isinstance(item, dict)),
        key=lambda item: int(item.get("width") or 0) * int(item.get("height") or 0),
        reverse=True,
    )
    for image in images:
        if allowed_media_url(image.get("url")):
            return image.get("url")
    return None


def post_record_media(post):
    items = post.get("carousel_media") if isinstance(post, dict) else None
    if not isinstance(items, list) or not items:
        items = [post]
    candidates = [
        value for value in (best_media_url(item) for item in items) if value
    ]

    # Text-only Threads posts can quote or repost another post whose media is
    # intentionally displayed as the requested post's attachment. Mirror the
    # Node extractor: use that attached media only when the root post has no
    # downloadable attachment of its own.
    if not candidates and isinstance(post, dict):
        share_info = (
            (post.get("text_post_app_info") or {}).get("share_info") or {}
        )
        attached_post = (
            (post.get("text_post_app_info") or {}).get("linked_inline_media")
            or share_info.get("quoted_attachment_post")
            or share_info.get("quoted_post")
            or share_info.get("reposted_post")
            or post.get("reposted_post")
        )
        if isinstance(attached_post, dict):
            attached_items = attached_post.get("carousel_media")
            if not isinstance(attached_items, list) or not attached_items:
                attached_items = [attached_post]
            candidates = [
                value
                for value in (best_media_url(item) for item in attached_items)
                if value
            ]

    return candidates


def exact_post_media_from_json(value, expected_code):
    records = []
    find_post_records(value, expected_code, records)
    candidates = [post_record_media(record) for record in records]
    candidates = [items for items in candidates if items]
    return max(candidates, key=len) if candidates else []


def ingest_json_payload(payload, expected_code, structured_media, record_signals=None, pending_payloads=None):
    # /share/ URLs have no post shortcode until the page resolves. Buffer
    # GraphQL/JSON seen in the meantime and replay it once the permalink
    # shortcode is known, instead of discarding the exact post's media.
    if not expected_code:
        if pending_payloads is not None:
            pending_payloads.append(payload)
        return
    candidates = exact_post_media_from_json(payload, expected_code)
    if record_signals is not None:
        try:
            record_diagnostic_signals(payload, expected_code, record_signals)
        except Exception:
            pass
    if len(candidates) > len(structured_media):
        structured_media[:] = candidates


def adopt_expected_code(expected_code, pending_payloads, structured_media, record_signals=None):
    if not expected_code or not pending_payloads:
        return
    payloads = list(pending_payloads)
    pending_payloads.clear()
    for payload in payloads:
        ingest_json_payload(payload, expected_code, structured_media, record_signals)

def document_permalink(page):
    """Resolve this page's post without scanning the whole feed.

    Allowed sources, in order:
    1. location / canonical / og:url
    2. exactly one /@user/post/ID in the first article
    3. exactly one /@user/post/ID in the hydrated HTML
    """
    values = page.evaluate(
        """() => {
          const values = [];
          if (location.href) values.push(location.href);
          const canonical = document.querySelector('link[rel="canonical"]');
          const ogUrl = document.querySelector('meta[property="og:url"]');
          if (canonical && canonical.href) values.push(canonical.href);
          if (ogUrl && ogUrl.content) values.push(ogUrl.content);
          return values;
        }"""
    )
    for value in values or []:
        exact = canonical_post_url(value)
        if exact:
            return exact

    first_article = page.evaluate(
        """() => {
          const collect = (root) => {
            const urls = [];
            if (!root) return urls;
            for (const anchor of root.querySelectorAll('a[href*="/post/"]')) {
              try {
                const parsed = new URL(anchor.href, location.href);
                const match = parsed.pathname.match(
                  /^(\\/@[^/]+\\/post\\/[A-Za-z0-9_-]+)/i
                );
                if (!match) continue;
                const exact = parsed.origin + match[1];
                if (!urls.includes(exact)) urls.push(exact);
              } catch {}
            }
            return urls;
          };
          const article = document.querySelector('main article, article');
          const urls = collect(article);
          return urls.length === 1 ? urls[0] : null;
        }"""
    )
    exact = canonical_post_url(first_article)
    if exact:
        return exact

    unique = permalinks_from_text(page.content())
    if len(unique) == 1:
        return unique[0]
    return None



def wait_for_structured_media(page, structured_media, timeout_ms=12000):
    # Local Chromium often hydrates GraphQL within the fixed post-load waits.
    # Railway's system Chromium and network are slower; keep waiting only when
    # the exact post payload has not arrived yet, inside the 75s helper budget.
    deadline = time.time() + (timeout_ms / 1000.0)
    while not structured_media and time.time() < deadline:
        page.wait_for_timeout(500)
    return bool(structured_media)


def wait_for_permalink(page, timeout_ms=15000):
    deadline = time.time() + (timeout_ms / 1000.0)
    found = document_permalink(page)
    while found is None and time.time() < deadline:
        try:
            page.wait_for_selector(
                'a[href*="/post/"], link[rel="canonical"], meta[property="og:url"]',
                timeout=500,
            )
        except Exception:
            page.wait_for_timeout(500)
        found = document_permalink(page)
    return found


def main():
    if len(sys.argv) < 2:
        raise RuntimeError("Threads URL is required")

    target_url = sys.argv[1]
    cookie_path = sys.argv[2] if len(sys.argv) > 2 else ""
    parsed = urlparse(target_url)
    clean_path = parsed.path.rstrip("/")
    if clean_path.lower().endswith("/media"):
        clean_path = clean_path[:-len("/media")]
    target_url = parsed._replace(path=clean_path, query="", fragment="").geturl()
    requested_post_url = canonical_post_url(target_url)
    expected_code = (
        urlparse(requested_post_url).path.rstrip("/").split("/")[-1]
        if requested_post_url else None
    )

    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(
            **chromium_launch_kwargs(playwright, extra_args=CHROMIUM_ARGS)
        )
        try:
            print(f"Harmony Chromium version: {browser.version}", file=sys.stderr)
        except Exception:
            pass
        context = browser.new_context(
            viewport={"width": 1280, "height": 1600},
            user_agent=(
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                "AppleWebKit/537.36 Chrome/131 Safari/537.36"
            ),
            locale="en-US",
        )

        cookies = load_netscape_cookies(cookie_path)
        if cookies:
            mirrored = []
            seen = set()
            for item in cookies:
                variants = [item]
                domain = item.get("domain") or ""
                if "threads.com" in domain.lower() and "threads.net" not in domain.lower():
                    twin = dict(item)
                    twin["domain"] = domain.replace("threads.com", "threads.net").replace(
                        "THREADS.COM", "threads.net"
                    )
                    variants.append(twin)
                elif "threads.net" in domain.lower():
                    twin = dict(item)
                    twin["domain"] = domain.replace("threads.net", "threads.com")
                    variants.append(twin)
                for variant in variants:
                    key = (
                        variant.get("name"),
                        variant.get("domain"),
                        variant.get("path", "/"),
                    )
                    if key in seen:
                        continue
                    seen.add(key)
                    mirrored.append(variant)
            context.add_cookies(mirrored)

        page = context.new_page()
        structured_media = []
        record_signals = {}
        pending_payloads = []

        def capture_exact_post(response):
            try:
                content_type = (response.headers.get("content-type") or "").lower()
                response_url = (response.url or "").lower()
                # Threads sometimes serves GraphQL JSON as text/javascript.
                # Accept API/GraphQL responses regardless of that MIME label,
                # while avoiding attempts to parse ordinary page assets.
                if (
                    "json" not in content_type
                    and "graphql" not in response_url
                    and "/api/" not in response_url
                ):
                    return
                payload = response.json()
                ingest_json_payload(
                    payload,
                    expected_code,
                    structured_media,
                    record_signals,
                    pending_payloads,
                )
            except Exception:
                return

        page.on("response", capture_exact_post)

        page.goto(target_url, wait_until="domcontentloaded", timeout=45000)
        page.wait_for_timeout(4000)

        exact_post_url = canonical_post_url(target_url) or document_permalink(page)
        if exact_post_url is None:
            page.mouse.wheel(0, 400)
            exact_post_url = wait_for_permalink(page, timeout_ms=15000)

        # A /share/ URL is not a post identity. If hydration never exposes
        # this document's own /@user/post/ID, fail closed instead of
        # scraping neighboring feed media.
        if exact_post_url is None:
            emit_page_diagnostics(page, record_signals)
            raise RuntimeError(
                "Threads page did not resolve to one verifiable post"
            )

        exact_path = urlparse(exact_post_url).path.rstrip("/")
        exact_code = exact_path.split("/")[-1]
        # /share/ aliases start with no shortcode. Adopt the resolved post
        # identity before any second navigation so later GraphQL, and any
        # payloads buffered during the share landing, are scoped correctly.
        expected_code = exact_code
        adopt_expected_code(
            expected_code,
            pending_payloads,
            structured_media,
            record_signals,
        )

        if canonical_post_url(page.url) != exact_post_url:
            page.goto(exact_post_url, wait_until="domcontentloaded", timeout=45000)
            page.wait_for_timeout(4000)

        # Threads lazy-loads media in its newer div-based post layout.
        page.mouse.wheel(0, 500)
        page.wait_for_timeout(2500)
        if not structured_media:
            wait_for_structured_media(page, structured_media, timeout_ms=12000)

        # Network responses are tied to the resolved shortcode and preserve
        # carousel order without relying on Threads' mixed recommendation DOM.
        # Also inspect hydrated JSON scripts in case the response arrived
        # before the Playwright listener was attached.
        if not structured_media:
            for script_text in page.locator('script[type="application/json"]').all_text_contents():
                try:
                    payload = json.loads(script_text)
                    candidates = exact_post_media_from_json(payload, exact_code)
                    try:
                        record_diagnostic_signals(payload, exact_code, record_signals)
                    except Exception:
                        pass
                    if len(candidates) > len(structured_media):
                        structured_media[:] = candidates
                except Exception:
                    continue

        dom_result = {"media": structured_media, "postUrls": [exact_post_url]} if structured_media else page.evaluate(
            """(exactPath) => {
              const results = [];
              const normalizePath = (value) => {
                try { return new URL(value, location.href).pathname.replace(/\\/$/, ''); }
                catch { return ''; }
              };
              const mediaCount = (root) => {
                if (!root) return 0;
                const videos = root.querySelectorAll('video, video source').length;
                const images = [...root.querySelectorAll('img')].filter(
                  (image) => image.naturalWidth >= 300 && image.naturalHeight >= 300
                ).length;
                return videos + images;
              };
              const articles = [...document.querySelectorAll('article')];
              const matched = articles.find((article) =>
                [...article.querySelectorAll('a[href]')].some(
                  (anchor) => normalizePath(anchor.href) === exactPath
                )
              );
              // Never use an arbitrary first article: Threads may place a
              // recommended post there, which caused the prior mismatch.
              let target = matched || null;

              // Threads now frequently renders posts as nested divs without
              // an <article>. Anchor the search to this post's own permalink,
              // then choose the smallest ancestor that contains its media.
              if (!target) {
                const selfLink = [...document.querySelectorAll('a[href]')].find(
                  (anchor) => normalizePath(anchor.href) === exactPath
                );
                let node = selfLink?.parentElement || null;
                for (let depth = 0; node && depth < 12; depth += 1) {
                  if (mediaCount(node) > 0) {
                    target = node;
                    break;
                  }
                  if (node.matches?.('main, body')) break;
                  node = node.parentElement;
                }
              }

              // Do not fall back to the first large media element merely
              // because the browser is on an exact-looking post URL.
              // Threads can render recommended posts on missing, blocked,
              // or partially hydrated pages. Without an article or self-link
              // tied to exactPath, no media on the page is verifiably the
              // requested post.
              if (!target) return { media: [], postUrls: [] };

              const postAnchors = [...target.querySelectorAll('a[href*="/post/"]')];
              const postUrls = postAnchors
                .map((anchor) => anchor.href)
                .filter(Boolean);
              const containsExactLink = (root) =>
                [...root.querySelectorAll('a[href]')].some(
                  (anchor) => normalizePath(anchor.href) === exactPath
                );

              // Quotes and replies may be nested inside the requested post.
              // Exclude only a nested foreign-post subtree that does not also
              // contain this post's own permalink. Walking up to a shared
              // ancestor would mark the requested post's media as foreign
              // and fail closed with "could not isolate".
              const foreignMediaRoots = postAnchors
                .filter((anchor) => {
                  const path = normalizePath(anchor.href);
                  return path && path !== exactPath;
                })
                .map((anchor) => {
                  const nestedArticle = anchor.closest("article");
                  if (
                    nestedArticle &&
                    nestedArticle !== target &&
                    target.contains(nestedArticle) &&
                    !containsExactLink(nestedArticle)
                  ) {
                    return nestedArticle;
                  }
                  let node = anchor.parentElement;
                  while (node && node !== target) {
                    if (mediaCount(node) > 0 && !containsExactLink(node)) {
                      return node;
                    }
                    node = node.parentElement;
                  }
                  return null;
                })
                .filter(Boolean);
              const belongsToForeignPost = (element) =>
                foreignMediaRoots.some((root) => root.contains(element));

              for (const video of target.querySelectorAll("video")) {
                if (belongsToForeignPost(video)) continue;
                const value = video.currentSrc || video.src;
                if (value) results.push(value);
              }
              for (const source of target.querySelectorAll("video source")) {
                if (belongsToForeignPost(source)) continue;
                if (source.src) results.push(source.src);
              }
              const seenImages = new Set();
              for (const image of target.querySelectorAll("img")) {
                if (belongsToForeignPost(image)) continue;
                if (image.naturalWidth < 300 || image.naturalHeight < 300) {
                  continue;
                }
                const value = image.currentSrc || image.src;
                if (!value) continue;

                let parsed;
                try {
                  parsed = new URL(value);
                } catch {
                  continue;
                }
                if (
                  parsed.hostname.startsWith("static.") ||
                  parsed.pathname.includes("/rsrc.php/")
                ) {
                  continue;
                }

                const alt = (image.alt || "").trim().toLowerCase();
                const identity = alt || (
                  parsed.hostname + parsed.pathname
                );
                if (seenImages.has(identity)) continue;
                seenImages.add(identity);
                results.push(value);
              }
              return { media: results, postUrls };
            }""",
            exact_path,
        )

        dom_media = (dom_result or {}).get("media", [])
        scoped_post_urls = (dom_result or {}).get("postUrls", [])
        foreign_post_paths = []
        for value in scoped_post_urls:
            exact = canonical_post_url(value)
            if exact and urlparse(exact).path.rstrip("/") != exact_path:
                foreign_post_paths.append(urlparse(exact).path.rstrip("/"))

        # A quote/reply link does not invalidate the requested post. The DOM
        # extractor removes media inside each nested foreign-post subtree.
        # If nothing remains, fail closed rather than borrowing the quote's
        # media or scanning neighboring recommendations.
        if foreign_post_paths and not dom_media:
            emit_page_diagnostics(page, record_signals)
            raise RuntimeError(
                "Threads could not isolate requested-post media from nested posts"
            )

        final_url = exact_post_url
        title = page.title()
        emit_page_diagnostics(page, record_signals)
        browser.close()

    ordered = []
    seen = set()
    for value in list(dom_media or []):
        if not allowed_media_url(value) or value in seen:
            continue
        seen.add(value)
        ordered.append(value)
        if len(ordered) >= 40:
            break

    result = {
        "finalUrl": final_url,
        "title": title,
        "cookieCount": len(cookies),
        "candidates": ordered,
    }
    text_post = text_only_post_details(record_signals, final_url)
    if text_post:
        result["textPost"] = text_post
    information = original_post_details(record_signals, final_url)
    if information:
        information["code"] = record_signals.get("_postCode")
        result["postInformation"] = information
    print("HARMONY_THREADS_BROWSER:" + json.dumps(result, separators=(",", ":")))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(
            "HARMONY_THREADS_BROWSER_ERROR:" + str(error),
            file=sys.stderr,
        )
        sys.exit(1)

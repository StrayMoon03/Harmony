#!/usr/bin/env python3
import json
import os
import re
import sys
import time
from urllib.parse import parse_qs, unquote, urlparse

from playwright.sync_api import sync_playwright
from chromiumExecutable import chromium_launch_kwargs

PREFIX = "HARMONY_FACEBOOK_BROWSER:"
ERROR_PREFIX = "HARMONY_FACEBOOK_BROWSER_ERROR:"

ID_KEYS = {
    "id", "post_id", "story_id", "legacy_story_id",
    "legacy_api_post_id", "video_id", "photo_id", "media_id",
    "pfbid", "story_fbid",
}
URL_KEYS = {
    "permalink_url", "url", "wwwURL", "shareable_url",
    "mobileUri", "mobile_uri",
}
VIDEO_KEYS = (
    "playable_url_quality_hd", "browser_native_hd_url",
    "playable_url", "browser_native_sd_url", "playable_url_dash",
    # Facebook's current videoDeliveryResponse payload stores direct MP4
    # renditions under progressive_urls[].progressive_url.
    "progressive_url",
)
VIDEO_CONTAINER_KEYS = (
    "videoDeliveryLegacyFields",
    "videoDeliveryResponseFragment",
)
ATTACHMENT_WORDS = (
    "attachment", "subattachment", "media", "photo", "video", "image",
)


def load_cookies(cookie_path):
    cookies = []
    health = {"c_user": False, "xs": False}
    if not cookie_path or not os.path.isfile(cookie_path):
        return cookies, "missing"

    now = int(time.time())
    with open(cookie_path, "r", encoding="utf-8", errors="replace") as handle:
        for raw in handle:
            line = raw.strip()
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
            normalized = domain.lstrip(".").lower()
            if normalized != "facebook.com" and not normalized.endswith(".facebook.com"):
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
            if name in health:
                health[name] = True

    status = "ok" if all(health.values()) else "missing-session-cookies"
    return cookies, status


def identities_from_url(value):
    ids = set()
    try:
        decoded = unquote(value)
        parsed = urlparse(decoded)
        query = parse_qs(parsed.query)
        for key in ("story_fbid", "fbid", "v"):
            for item in query.get(key, []):
                if item:
                    ids.add(str(item))
        patterns = (
            r"/posts/([^/?#]+)", r"/permalink/(\d+)",
            r"/videos/(\d+)", r"/reels?/([^/?#]+)",
            r"/share/[vrp]/([^/?#]+)",
        )
        for pattern in patterns:
            match = re.search(pattern, parsed.path, re.I)
            if match:
                ids.add(match.group(1))
    except Exception:
        pass
    return {item for item in ids if item}


def page_identity_urls(page):
    """Return only browser-declared URLs for the currently opened post."""
    values = [page.url]
    selectors = (
        'link[rel="canonical"]',
        'meta[property="og:url"]',
        'meta[property="al:android:url"]',
        'meta[property="al:ios:url"]',
    )
    for selector in selectors:
        try:
            locator = page.locator(selector).first
            if locator.count() == 0:
                continue
            value = locator.get_attribute("href") or locator.get_attribute("content")
            if value:
                values.append(value)
        except Exception:
            continue
    return list(dict.fromkeys(values))


def normalized_text(value):
    if isinstance(value, (str, int)):
        return str(value)
    return ""


def root_score(node, target_ids):
    if not isinstance(node, dict):
        return 0
    score = 0
    for key, value in node.items():
        text = normalized_text(value)
        if not text:
            continue
        if key in ID_KEYS and text in target_ids:
            score = max(score, 120)
        if key in URL_KEYS and any(target in text for target in target_ids):
            score = max(score, 90)
    if score and any(
        any(word in str(key).lower() for word in ATTACHMENT_WORDS)
        for key in node.keys()
    ):
        score += 20
    return score


def candidate_roots(value, target_ids, found):
    if isinstance(value, dict):
        direct_score = root_score(value, target_ids)
        descendant_match = False
        for child in value.values():
            if candidate_roots(child, target_ids, found):
                descendant_match = True

        matched = direct_score > 0 or descendant_match
        if matched:
            try:
                size = len(json.dumps(value, separators=(",", ":")))
            except Exception:
                size = 10**9
            # Facebook often stores the matching permalink/id in a small child
            # beside the attachment renderer. Promote that match through its
            # ancestors so the smallest parent story with media can win.
            score = direct_score if direct_score > 0 else 70
            found.append((score, size, value))
        return matched

    if isinstance(value, list):
        matched = False
        for child in value:
            if candidate_roots(child, target_ids, found):
                matched = True
        return matched

    return False


def valid_media_url(value):
    if not isinstance(value, str) or not value.startswith(("https://", "http://")):
        return None
    try:
        host = (urlparse(value).hostname or "").lower()
    except Exception:
        return None
    if host.endswith(".fbcdn.net") or host.endswith(".cdninstagram.com"):
        return value
    return None


def infer_id(node, inherited):
    for key in ID_KEYS:
        value = node.get(key)
        if isinstance(value, (str, int)) and str(value):
            return str(value)
    return inherited


def first_direct_url(node, keys):
    for key in keys:
        value = node.get(key)
        direct = valid_media_url(value)
        if direct:
            return direct
    return None


def collect_attachments(root):
    ordered = []
    seen = set()

    def add(media_id, media_type, url):
        if not url:
            return
        key = media_id or urlparse(url).path
        compound = f"{media_type}:{key}"
        if compound in seen:
            if media_type == "video":
                existing = next(item for item in ordered if item["type"] == media_type and (item["mediaId"] or urlparse(item["url"]).path) == key)
                alternatives = existing.setdefault("fallbackUrls", [])
                if url != existing["url"] and url not in alternatives:
                    alternatives.append(url)
            return
        seen.add(compound)
        ordered.append({
            "mediaId": media_id or None,
            "type": media_type,
            "url": url,
            "order": len(ordered),
        })

    def walk(
        value,
        inherited_id=None,
        inherited_type=None,
        in_attachment=False,
        inside_video=False,
    ):
        if isinstance(value, list):
            for child in value:
                walk(
                    child,
                    inherited_id,
                    inherited_type,
                    in_attachment,
                    inside_video,
                )
            return
        if not isinstance(value, dict):
            return

        media_id = infer_id(value, inherited_id)
        typename = str(value.get("__typename", "")).lower()
        media_type = inherited_type
        is_video_node = (
            "video" in typename
            or any(key in value for key in VIDEO_KEYS)
            or any(key in value for key in VIDEO_CONTAINER_KEYS)
        )
        current_inside_video = inside_video or is_video_node
        if current_inside_video:
            media_type = "video"
        elif "photo" in typename or "image" in typename:
            media_type = "photo"

        if in_attachment:
            for key in VIDEO_KEYS:
                video_url = valid_media_url(value.get(key))
                if video_url:
                    add(media_id, "video", video_url)

        # Facebook nests poster frames and preview thumbnails inside video
        # nodes. They are not separate post attachments, so never promote
        # those nested images to photos. A genuine photo in a mixed post is a
        # sibling attachment and therefore starts with inside_video=False.
        if in_attachment and media_type != "video" and not current_inside_video:
            for key in ("uri", "src", "url"):
                image_url = valid_media_url(value.get(key))
                if image_url:
                    add(media_id, "photo", image_url)
                    break

        for key, child in value.items():
            lowered = str(key).lower()
            child_attachment = in_attachment or any(
                word in lowered for word in ATTACHMENT_WORDS
            )
            child_type = media_type
            if current_inside_video or "video" in lowered:
                child_type = "video"
            elif "photo" in lowered or "image" in lowered:
                child_type = "photo"
            walk(
                child,
                media_id,
                child_type,
                child_attachment,
                current_inside_video,
            )

    walk(root)
    return ordered[:10]


def creator_from_root(root):
    if not isinstance(root, dict):
        return None
    for key in ("owner", "actors", "author", "creation_story"):
        value = root.get(key)
        values = value if isinstance(value, list) else [value]
        for item in values:
            if isinstance(item, dict):
                name = item.get("name") or item.get("username")
                if isinstance(name, str) and name.strip():
                    return name.strip()
    return None


def parse_json_text(text):
    payloads = []
    stripped = (text or "").strip()
    if not stripped:
        return payloads
    stripped = re.sub(
        r"^(?:for\s*\(;;\)|while\s*\(1\))\s*;\s*",
        "",
        stripped,
    )
    try:
        payloads.append(json.loads(stripped))
        return payloads
    except Exception:
        pass
    for line in stripped.splitlines():
        try:
            payloads.append(json.loads(line))
        except Exception:
            continue
    return payloads


DIAGNOSTICS_PREFIX = "HARMONY_FACEBOOK_NO_ATTACHMENT_DIAGNOSTICS:"
DIAGNOSTICS_MAX_CHARS = 4000
# Key names whose presence anywhere in the page payload indicates Facebook
# delivered playable video data. Only counts are logged, never the values.
PLAYABLE_HINT_KEYS = VIDEO_KEYS + VIDEO_CONTAINER_KEYS + (
    "dash_manifest", "dash_manifest_url", "dash_manifests",
    "manifest_xml", "hls_playlist_url", "progressive_urls",
)
HTML_HINT_WORDS = (
    "playable_url", "browser_native_hd_url", "browser_native_sd_url",
    "dash_manifest", "progressive_url", "videoDeliveryResponseFragment",
    "videoDeliveryLegacyFields",
)
NUMERIC_ID = re.compile(r"^\d{5,25}$")


class NoAttachmentError(RuntimeError):
    def __init__(self, message, diagnostics):
        super().__init__(message)
        self.diagnostics = diagnostics


def route_video_ids(roots):
    """Return numeric video ids declared by matched route/story params."""
    ids = []
    for _, _, candidate in roots:
        if not isinstance(candidate, dict):
            continue
        values = []
        if "video_id" in candidate:
            values.append(candidate.get("video_id"))
        if isinstance(candidate.get("video_ids"), list):
            values.extend(candidate.get("video_ids"))
        elif "video_ids" in candidate:
            values.append(candidate.get("video_ids"))
        for value in values:
            text = normalized_text(value)
            for part in text.split(","):
                part = part.strip()
                if NUMERIC_ID.match(part) and part not in ids:
                    ids.append(part)
    return ids[:5]


def media_like_keys(node):
    if not isinstance(node, dict):
        return []
    keys = []
    for key in node.keys():
        lowered = str(key).lower()
        if key in PLAYABLE_HINT_KEYS or any(word in lowered for word in ATTACHMENT_WORDS):
            keys.append(str(key)[:60])
    return sorted(keys)[:15]


def scan_payloads(payloads, video_ids):
    """Count playable-video hints and where the route video ids appear.

    Returns only key names, typenames and counts. String values are never
    copied, so signed CDN URLs, tokens and cookies cannot leak.
    """
    hint_counts = {}
    video_typenames = {}
    id_hits = {vid: {"count": 0, "keys": set(), "inString": 0} for vid in video_ids}
    cdn_video_urls = 0
    stack = list(payloads)
    visited = 0
    while stack and visited < 2_000_000:
        value = stack.pop()
        visited += 1
        if isinstance(value, dict):
            typename = value.get("__typename")
            if isinstance(typename, str) and "video" in typename.lower():
                name = typename[:60]
                video_typenames[name] = video_typenames.get(name, 0) + 1
            for key, child in value.items():
                if key in PLAYABLE_HINT_KEYS:
                    hint_counts[key] = hint_counts.get(key, 0) + 1
                if isinstance(child, (str, int)) and not isinstance(child, bool):
                    text = str(child)
                    if text in id_hits:
                        id_hits[text]["count"] += 1
                        id_hits[text]["keys"].add(str(key)[:60])
                    elif isinstance(child, str):
                        for vid in video_ids:
                            if vid in text:
                                id_hits[vid]["inString"] += 1
                        if valid_media_url(child) and ".mp4" in urlparse(child).path.lower():
                            cdn_video_urls += 1
                else:
                    stack.append(child)
        elif isinstance(value, list):
            stack.extend(value)
    return {
        "playableKeyCounts": dict(sorted(hint_counts.items())),
        "cdnMp4UrlCount": cdn_video_urls,
        "videoTypenames": dict(sorted(video_typenames.items())[:15]),
        "routeVideoIdHits": [
            {
                "videoId": vid,
                "valueCount": hit["count"],
                "keys": sorted(hit["keys"])[:12],
                "inStringCount": hit["inString"],
            }
            for vid, hit in id_hits.items()
        ],
        "scanTruncated": bool(stack),
    }


def html_hint_counts(html):
    text = html or ""
    return {word: text.count(word) for word in HTML_HINT_WORDS}


def path_kind(url):
    try:
        path = urlparse(url).path.lower()
    except Exception:
        return "unknown"
    for kind, pattern in (
        ("reel", r"/reels?/"), ("watch", r"/watch"), ("videos", r"/videos/"),
        ("share-v", r"/share/v/"), ("share-r", r"/share/r/"),
        ("share-p", r"/share/p/"), ("share", r"/share/"),
        ("posts", r"/posts/"), ("permalink", r"/permalink"),
        ("login", r"/login"), ("checkpoint", r"/checkpoint"),
    ):
        if re.search(pattern, path):
            return kind
    return "other"


def no_attachment_diagnostics(roots, target_ids, payloads, final_url, html, payload_sources):
    """Build a size-capped, redacted summary for the no-attachment failure."""
    video_ids = route_video_ids(roots)
    candidates = []
    for score, size, candidate in roots[:6]:
        if not isinstance(candidate, dict):
            continue
        typename = candidate.get("__typename")
        candidates.append({
            "score": score,
            "size": size,
            "typename": typename[:60] if isinstance(typename, str) else None,
            "mediaKeys": media_like_keys(candidate),
        })
    summary = {
        "finalPathKind": path_kind(final_url),
        "targetIdCount": len(target_ids),
        "candidateCount": len(roots),
        "routeVideoIds": video_ids,
        "routeVideoIdsAreTargets": [vid in target_ids for vid in video_ids],
        "payloadCount": len(payloads),
        "payloadSources": payload_sources,
        "candidates": candidates,
        "htmlHintCounts": html_hint_counts(html),
    }
    summary.update(scan_payloads(payloads, video_ids))
    return cap_diagnostics(summary)


def cap_diagnostics(summary):
    encoded = json.dumps(summary, separators=(",", ":"))
    if len(encoded) <= DIAGNOSTICS_MAX_CHARS:
        return summary
    summary = dict(summary)
    summary["candidates"] = summary.get("candidates", [])[:2]
    summary["videoTypenames"] = dict(list(summary.get("videoTypenames", {}).items())[:5])
    for hit in summary.get("routeVideoIdHits", []):
        hit["keys"] = hit["keys"][:4]
    summary["capped"] = True
    encoded = json.dumps(summary, separators=(",", ":"))
    if len(encoded) <= DIAGNOSTICS_MAX_CHARS:
        return summary
    return {
        "capped": True,
        "finalPathKind": summary.get("finalPathKind"),
        "routeVideoIds": summary.get("routeVideoIds", [])[:2],
        "playableKeyCounts": summary.get("playableKeyCounts"),
        "cdnMp4UrlCount": summary.get("cdnMp4UrlCount"),
    }


def public_permalink_from_login_wall(value):
    """Map a story.php login redirect to the same post's /posts/ permalink.

    Facebook sends logged-out visitors from story.php links to its login page
    even when the post is public. /<owner id>/posts/<story id> names the same
    post and opens without a login. Returns None for any other URL.
    """
    try:
        parsed = urlparse(value)
        host = (parsed.hostname or "").lower()
        if host != "facebook.com" and not host.endswith(".facebook.com"):
            return None
        if not re.match(r"^/login(?:[./]|$)", parsed.path, re.I):
            return None
        story = urlparse(parse_qs(parsed.query).get("next", [""])[0])
        story_host = (story.hostname or "").lower()
        if story_host != "facebook.com" and not story_host.endswith(".facebook.com"):
            return None
        if story.path.rstrip("/").lower() != "/story.php":
            return None
        query = parse_qs(story.query)
        story_id = query.get("story_fbid", [""])[0]
        owner_id = query.get("id", [""])[0]
    except Exception:
        return None
    if not NUMERIC_ID.match(story_id) or not NUMERIC_ID.match(owner_id):
        return None
    return f"https://www.facebook.com/{owner_id}/posts/{story_id}"


def main():
    if len(sys.argv) < 2:
        raise RuntimeError("Facebook URL is required")
    target_url = sys.argv[1]
    cookie_path = sys.argv[2] if len(sys.argv) > 2 else ""
    cookies, cookie_health = load_cookies(cookie_path)
    if cookie_health != "ok":
        raise RuntimeError(f"Facebook cookies are {cookie_health}")

    payloads = []
    payload_sources = {"response": 0, "script": 0}
    page_html = ""
    final_url = target_url
    identity_urls = [target_url]
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(
            **chromium_launch_kwargs(playwright)
        )
        try:
            context = browser.new_context(
                viewport={"width": 1280, "height": 1600},
                user_agent=(
                    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                    "AppleWebKit/537.36 Chrome/131 Safari/537.36"
                ),
                locale="en-US",
            )
            context.add_cookies(cookies)
            page = context.new_page()

            def record_response(response):
                try:
                    content_type = response.headers.get("content-type", "").lower()
                    if "/api/graphql" not in response.url and "json" not in content_type:
                        return
                    for payload in parse_json_text(response.text()):
                        payloads.append(payload)
                        payload_sources["response"] += 1
                except Exception:
                    pass

            page.on("response", record_response)
            page.goto(target_url, wait_until="domcontentloaded", timeout=30000)
            permalink = public_permalink_from_login_wall(page.url)
            if permalink:
                # The session was just refused, so open the permalink logged
                # out. Its post data is in the initial HTML, so a shorter
                # settle keeps the extra page load inside Harmony's 20-second
                # retrieval cutoff.
                payloads.clear()
                payload_sources["response"] = 0
                context.clear_cookies()
                identity_urls.append(permalink)
                page.goto(permalink, wait_until="domcontentloaded", timeout=30000)
            page.wait_for_timeout(4000 if permalink else 8000)
            page.mouse.wheel(0, 500)
            page.wait_for_timeout(2500)
            final_url = page.url
            identity_urls.extend(page_identity_urls(page))
            for identity_url in identity_urls:
                if identities_from_url(identity_url) - identities_from_url(target_url):
                    final_url = identity_url
                    break

            lowered_url = final_url.lower()
            body_text = page.locator("body").inner_text(timeout=5000).lower()
            if "/login" in lowered_url or "/checkpoint" in lowered_url:
                raise RuntimeError("Facebook opened a login or checkpoint page")
            if "log in to facebook" in body_text and "create new account" in body_text:
                raise RuntimeError("Facebook session is not logged in")

            for text in page.locator('script[type="application/json"]').all_text_contents():
                parsed_scripts = parse_json_text(text)
                payloads.extend(parsed_scripts)
                payload_sources["script"] += len(parsed_scripts)
            try:
                # Kept in memory only to count playable-video marker words for
                # the no-attachment diagnostics; never printed.
                page_html = page.content()
            except Exception:
                page_html = ""
        finally:
            browser.close()

    target_ids = set()
    for identity_url in identity_urls:
        target_ids |= identities_from_url(identity_url)
    if not target_ids:
        raise RuntimeError("Facebook post identity could not be resolved")

    roots = []
    for payload in payloads:
        candidate_roots(payload, target_ids, roots)
    if not roots:
        raise RuntimeError("No GraphQL node matched the requested Facebook post")

    roots.sort(key=lambda item: (-item[0], item[1]))
    score = 0
    root = None
    attachments = []
    for candidate_score, _, candidate in roots:
        candidate_attachments = collect_attachments(candidate)
        if candidate_attachments:
            score = candidate_score
            root = candidate
            attachments = candidate_attachments
            break

    if root is None or not attachments:
        shapes = []
        for _, _, candidate in roots[:6]:
            if isinstance(candidate, dict):
                shapes.append(sorted(str(key) for key in candidate.keys())[:20])
        message = (
            "Matched Facebook identity but no parent story contained verified attachments; "
            "candidate key shapes=" + json.dumps(shapes, separators=(",", ":"))
        )
        try:
            diagnostics = no_attachment_diagnostics(
                roots, target_ids, payloads, final_url, page_html, payload_sources
            )
        except Exception as error:
            diagnostics = {"diagnosticsError": type(error).__name__}
        raise NoAttachmentError(message, diagnostics)

    print(PREFIX + json.dumps({
        "finalUrl": final_url,
        "targetIds": sorted(target_ids),
        "matchScore": score,
        "cookieCount": len(cookies),
        "cookieHealth": cookie_health,
        "creator": creator_from_root(root),
        "attachments": attachments,
    }, separators=(",", ":")))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(ERROR_PREFIX + str(error), file=sys.stderr)
        diagnostics = getattr(error, "diagnostics", None)
        if diagnostics is not None:
            print(
                DIAGNOSTICS_PREFIX + json.dumps(diagnostics, separators=(",", ":")),
                file=sys.stderr,
            )
        sys.exit(1)

import importlib.util
import pathlib
import sys
import types
import unittest


# Extraction helpers do not launch Playwright in these unit tests.
playwright = types.ModuleType("playwright")
sync_api = types.ModuleType("playwright.sync_api")
sync_api.sync_playwright = None
playwright.sync_api = sync_api
sys.modules.setdefault("playwright", playwright)
sys.modules.setdefault("playwright.sync_api", sync_api)

MODULE_PATH = pathlib.Path(__file__).with_name("facebookBrowser.py")
SPEC = importlib.util.spec_from_file_location("facebook_browser", MODULE_PATH)
facebook_browser = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(facebook_browser)


class FacebookBrowserExtractionTests(unittest.TestCase):
    def test_collects_modern_progressive_video_and_ignores_its_poster(self):
        root = {
            "id": "exact-post",
            "attachments": [{
                "media": {
                    "id": "owned-video",
                    "videoDeliveryResponseFragment": {
                        "videoDeliveryResponseResult": {
                            "progressive_urls": [{
                                "progressive_url": "https://video-a.fbcdn.net/owned.mp4",
                                "width": 720,
                            }],
                        },
                    },
                    "image": {"uri": "https://image-a.fbcdn.net/poster.jpg"},
                },
            }],
        }

        self.assertEqual(facebook_browser.collect_attachments(root), [{
            "mediaId": "owned-video",
            "type": "video",
            "url": "https://video-a.fbcdn.net/owned.mp4",
            "order": 0,
        }])

    def test_collects_legacy_dash_url_as_a_video_candidate(self):
        root = {
            "attachments": [{
                "media": {
                    "id": "owned-video",
                    "videoDeliveryLegacyFields": {
                        "playable_url_dash": "https://video-a.fbcdn.net/owned.mp4",
                    },
                },
            }],
        }

        self.assertEqual(
            facebook_browser.collect_attachments(root)[0]["type"],
            "video",
        )


class FacebookNoAttachmentDiagnosticsTests(unittest.TestCase):
    def _issue_476_like_roots(self):
        params = {
            "video_id": "1234567890123",
            "video_ids": ["1234567890123"],
            "s": "secret-share-token",
            "share_url": "https://www.facebook.com/share/v/abc/?mibextid=private",
        }
        route = {"params": params, "routePath": "/reel/{video_id}"}
        page = {
            "__bbox": {"route": route},
            "other": {
                "__typename": "Video",
                "id": "999",
                "videoId": "1234567890123",
                "playable_url": "https://video-a.fbcdn.net/x.mp4?oh=SIGNED",
            },
        }
        target_ids = {"abc", "1234567890123"}
        roots = []
        facebook_browser.candidate_roots(page, target_ids, roots)
        roots.sort(key=lambda item: (-item[0], item[1]))
        return roots, target_ids, [page]

    def test_summarizes_route_video_ids_and_playable_hints_without_values(self):
        roots, target_ids, payloads = self._issue_476_like_roots()
        html = '<script>{"playable_url":"https://video-a.fbcdn.net/y.mp4?oh=SECRET"}</script>'
        summary = facebook_browser.no_attachment_diagnostics(
            roots, target_ids, payloads,
            "https://www.facebook.com/reel/1234567890123/?s=secret",
            html, {"response": 0, "script": 1},
        )
        self.assertEqual(summary["finalPathKind"], "reel")
        self.assertEqual(summary["routeVideoIds"], ["1234567890123"])
        self.assertEqual(summary["routeVideoIdsAreTargets"], [True])
        self.assertEqual(summary["playableKeyCounts"], {"playable_url": 1})
        self.assertEqual(summary["cdnMp4UrlCount"], 1)
        self.assertEqual(summary["videoTypenames"], {"Video": 1})
        self.assertEqual(summary["htmlHintCounts"]["playable_url"], 1)
        hit = summary["routeVideoIdHits"][0]
        self.assertIn("videoId", hit["keys"])
        self.assertIn("video_id", hit["keys"])
        self.assertIn("video_id", summary["candidates"][0]["mediaKeys"])

        encoded = facebook_browser.json.dumps(summary)
        for secret in ("SIGNED", "SECRET", "secret-share-token", "mibextid", "fbcdn", "https://"):
            self.assertNotIn(secret, encoded)
        self.assertLessEqual(len(encoded), facebook_browser.DIAGNOSTICS_MAX_CHARS)

    def test_caps_oversized_summaries(self):
        summary = {
            "finalPathKind": "reel",
            "routeVideoIds": ["1"],
            "candidates": [{"mediaKeys": ["k" * 50] * 15}] * 6,
            "videoTypenames": {("T" * 50 + str(i)): i for i in range(15)},
            "routeVideoIdHits": [{"keys": ["x" * 59] * 12}],
            "playableKeyCounts": {},
            "cdnMp4UrlCount": 0,
            "padding": "p" * 5000,
        }
        capped = facebook_browser.cap_diagnostics(summary)
        self.assertTrue(capped["capped"])
        self.assertLessEqual(
            len(facebook_browser.json.dumps(capped, separators=(",", ":"))),
            facebook_browser.DIAGNOSTICS_MAX_CHARS,
        )

    def test_no_attachment_error_keeps_original_message(self):
        error = facebook_browser.NoAttachmentError("original message", {"a": 1})
        self.assertEqual(str(error), "original message")
        self.assertEqual(error.diagnostics, {"a": 1})


class FacebookLoginWallPermalinkTests(unittest.TestCase):
    def permalink(self, url):
        return facebook_browser.public_permalink_from_login_wall(url)

    def test_maps_a_story_login_redirect_to_the_same_posts_permalink(self):
        # Shape of the redirect behind Harmony-Errors #508.
        self.assertEqual(
            self.permalink(
                "https://www.facebook.com/login/?next=https%3A%2F%2Fwww.facebook.com"
                "%2Fstory.php%3Fstory_fbid%3D1575255414706710%26id%3D100066667992278"
                "%26rdid%3Dabc&rdid=abc"
            ),
            "https://www.facebook.com/100066667992278/posts/1575255414706710",
        )

    def test_ignores_every_other_page(self):
        story = "%2Fstory.php%3Fstory_fbid%3D1575255414706710%26id%3D100066667992278"
        for url in (
            "https://www.facebook.com/reel/1201542329482447/",
            "https://www.facebook.com/login/",
            "https://www.facebook.com/checkpoint/?next=https%3A%2F%2Fwww.facebook.com" + story,
            "https://www.facebook.com/login/?next=https%3A%2F%2Fwww.facebook.com%2Fgroups%2F12345%2Fposts%2F67890",
            "https://www.facebook.com/login/?next=https%3A%2F%2Fexample.com" + story,
            "https://notfacebook.com/login/?next=https%3A%2F%2Fwww.facebook.com" + story,
            "https://www.facebook.com/login/?next=https%3A%2F%2Fwww.facebook.com%2Fstory.php%3Fstory_fbid%3Dpfbid0abc%26id%3D100066667992278",
            "https://www.facebook.com/login/?next=https%3A%2F%2Fwww.facebook.com%2Fstory.php%3Fstory_fbid%3D1575255414706710",
            "",
        ):
            with self.subTest(url=url):
                self.assertIsNone(self.permalink(url))


if __name__ == "__main__":
    unittest.main()

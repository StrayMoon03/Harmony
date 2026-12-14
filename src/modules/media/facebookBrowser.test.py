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


class FacebookExactVideoRecoveryTests(unittest.TestCase):
    VID = "1234567890123"

    def _roots(self, video_id=None, target_ids=None):
        video_id = video_id or self.VID
        target_ids = target_ids if target_ids is not None else {"abc", self.VID}
        route = {"__bbox": {"route": {"params": {"video_id": video_id, "video_ids": [video_id]}}}}
        roots = []
        facebook_browser.candidate_roots(route, target_ids, roots)
        roots.sort(key=lambda item: (-item[0], item[1]))
        return roots, target_ids

    def _video(self, video_id, url, **extra):
        node = {"__typename": "Video", "id": video_id, "playable_url": url}
        node.update(extra)
        return node

    def test_recovers_only_the_exact_video_from_the_reel_page(self):
        roots, target_ids = self._roots()
        reel_page = {"data": {"feed": [
            self._video("555", "https://video-a.fbcdn.net/wrong.mp4"),
            self._video(self.VID, "https://video-a.fbcdn.net/right.mp4",
                        browser_native_hd_url="https://video-a.fbcdn.net/right-hd.mp4",
                        owner={"name": "Creator"}),
        ]}}
        opened = []

        def open_page(video_id):
            opened.append(video_id)
            return [reel_page], "https://www.facebook.com/reel/" + video_id + "/"

        attachments, creator, url, status = facebook_browser.recover_exact_video(
            roots, target_ids, [], [], open_page
        )
        self.assertEqual(opened, [self.VID])
        self.assertEqual(status, "reel-page")
        self.assertEqual(creator, "Creator")
        self.assertEqual(attachments, [{
            "mediaId": self.VID,
            "type": "video",
            "url": "https://video-a.fbcdn.net/right-hd.mp4",
            "order": 0,
            "fallbackUrls": ["https://video-a.fbcdn.net/right.mp4"],
        }])
        self.assertIn(self.VID, url)

    def test_never_returns_a_different_video_when_exact_id_has_no_urls(self):
        roots, target_ids = self._roots()
        page = {"data": [
            {"__typename": "Video", "id": self.VID},
            self._video("555", "https://video-a.fbcdn.net/wrong.mp4"),
        ]}
        attachments, _, _, status = facebook_browser.recover_exact_video(
            roots, target_ids, [], [], lambda vid: ([page], "u")
        )
        self.assertEqual(attachments, [])
        self.assertEqual(status, "reel-page-no-video")

    def test_skips_nested_other_videos_inside_the_exact_node(self):
        node = self._video(self.VID, "https://video-a.fbcdn.net/right.mp4", next_videos=[
            self._video("555", "https://video-a.fbcdn.net/wrong.mp4"),
        ])
        attachments, _ = facebook_browser.collect_exact_video([node], self.VID)
        self.assertEqual(attachments[0]["url"], "https://video-a.fbcdn.net/right.mp4")
        self.assertNotIn("fallbackUrls", attachments[0])

    def test_ignores_non_cdn_urls(self):
        node = self._video(self.VID, "https://evil.example/right.mp4")
        self.assertEqual(facebook_browser.collect_exact_video([node], self.VID), ([], None))

    def test_requires_route_video_id_to_be_a_verified_target(self):
        roots, target_ids = self._roots(target_ids={"abc"})
        # The route does not match any target, so there are no candidates;
        # force a candidate that carries an unverified video id.
        roots = [(140, 10, {"video_id": "999999999", "post_id": "abc"})]
        called = []
        attachments, _, _, status = facebook_browser.recover_exact_video(
            roots, {"abc"}, [], [], lambda vid: called.append(vid)
        )
        self.assertEqual((attachments, status, called), ([], "no-verified-video-id", []))

    def test_uses_same_page_payload_without_opening_another_page(self):
        roots, target_ids = self._roots()
        payload = {"data": {"node": self._video(self.VID, "https://video-a.fbcdn.net/right.mp4")}}

        def fail(_):
            raise AssertionError("should not open another page")

        attachments, _, url, status = facebook_browser.recover_exact_video(
            roots, target_ids, [payload], [], fail
        )
        self.assertEqual(status, "same-page")
        self.assertIsNone(url)
        self.assertEqual(attachments[0]["mediaId"], self.VID)

    def test_reports_reel_page_failure_reasons_without_details(self):
        roots, target_ids = self._roots()

        def identity_mismatch(_):
            raise RuntimeError("identity")

        def timeout(_):
            raise TimeoutError("https://secret.example/?token=abc")

        self.assertEqual(
            facebook_browser.recover_exact_video(roots, target_ids, [], [], identity_mismatch)[3],
            "reel-page-failed:identity",
        )
        status = facebook_browser.recover_exact_video(roots, target_ids, [], [], timeout)[3]
        self.assertEqual(status, "reel-page-failed:TimeoutError")


if __name__ == "__main__":
    unittest.main()

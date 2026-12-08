# Social attribution formatting

The existing attribution card now shows:

**@creator_username**

Dec 7, 2026 · Shared by @Member

────────

**ORIGINAL CAPTION**

Rev it up 🥵🥵

These are illustrative values only. Publication dates and sharers come from the
same existing inputs. Shared by is omitted when a member comment already identifies
the sharer. Missing values are omitted; no new username/date is invented. The label
uses ordinary bold embed text rather than a large heading or tiny footer. Existing
platform headings, colors, media, buttons and message grouping stay in place.

Verified platform usernames replace decorative creator names. Username/profile
metadata must belong to the exact post under the existing post-ID validation.
Display names are not heuristically converted into usernames. Missing or invalid
handles retain existing verified attribution. YouTube channel IDs are not formatted
as invented handles. Existing X fallback results now retain optional verified display
metadata already present in their responses; no request, retry, media-selection,
fallback decision, creator storage or other downloader behavior changes.

Caption URL cleanup is display-only:

- Exact source-button duplicates and equivalent links to the same native post can
  be removed. YouTube links carrying distinct time/chapter/playlist context remain.
- Attachment links require metadata proof: native media entities, matching known
  attachment/thumbnail/format URLs, or an existing entity expansion pointing to the
  same post or attachment. No URL purpose is guessed from its hostname or wording.
- Meaningful event, ticket, livestream, announcement and registration links remain.
  Unresolved t.co/other short links remain when metadata does not establish purpose.
- No link redirect/HEAD request or additional external service is introduced.
- Caption words, punctuation and emojis remain; member comments are never cleaned.
  Link-only captions do not leave an empty caption section.

The original evidence and translated cache strings retain their original links.
Only optional username/link-proof metadata accompanies validated evidence. Cache
keys, schema, TTLs, translation inputs, provider safeguards, quotas and event-time
extraction are unchanged. Excerpt labels and Unicode-safe embed bounds remain.
Text-only cards use the same ordered layout within their existing embed, retaining
the source avatar/profile link. A successful translated text-only result replaces
the displayed raw caption in place rather than adding a second English field; the
raw source evidence stays intact. Failure still leaves the original caption.

No existing published messages or stored share records are rewritten. No calendar,
Radar, Event Tracker, command, role, permissions or production configuration changes.

Fixtures exercise all six platforms, original and translated captions, warm/cold
caches, fallback metadata, links and media bytes/order, source buttons, duplicate
protection, long comments, failure cleanup, streaming and Discord embed limits.
Actual Discord mobile/desktop rendering has not been observed; the layout uses
native embed author text, bold text and line breaks, with no new components or CSS.
Unknown link purposes and unavailable username metadata are deliberate safe
fallbacks rather than reasons to fetch additional data during this correction.

Submit for Q review; merge, deployment and restart require separate owner approval.

## Trailing hashtags

Only the displayed caption is cleaned. A trailing group of two or more hashtag
words, or a standalone trailing hashtag line/block, is removed. Unicode Korean
and Japanese tags are supported. Inline hashtags followed by caption words,
single inline ending hashtags, punctuation and emojis remain. Ambiguous cases
are retained. No artist/member identity is inferred or corrected. Raw evidence,
translation inputs, cached English text and personal member comments retain all
hashtags. Caption-only hashtag blocks do not leave an empty label/divider.

## YouTube playback investigation and limitation

The reported Short is https://youtube.com/shorts/MyPD5ClZU8M. In the existing
link-only path, Harmony posts the submitted URL verbatim as ordinary message
content. Discord, not Harmony's rich attribution embed, generates its video
player. Shorts and regular videos use the same fallback for long videos,
upcoming streams and unavailable downloads. Existing successful media handling
is unchanged; this correction adds no downloading, transcoding or reuploading
workaround. No forced Shorts-to-watch or embed URL rewrite is introduced.

Both duration-specific and generic claims that the video plays through YouTube
have been removed. The original URL and View on YouTube button remain available
without promising playback inside Discord. The existing attribution/footer adds:
“Having trouble playing the video here? Try watching it on YouTube.”
This is optional guidance, not an automatic redirect. No extra message is added.
Discord-generated preview titles (including any hashtags) are not Harmony caption
text and remain untouched; native previews are never disabled to clean titles.
The existing heading/native-link/attribution message structure, output
tracking and partial-send cleanup remain unchanged. Keeping the native link
separate from the rich attribution card preserves the existing native unfurl;
this correction does not attempt to synthesize a video embed or redesign it.

Code/fixture checks prove that the fallback sends the same URL as a direct share,
including the exact reported Short, watch and youtu.be forms and timestamp links.
They do not prove playback. The original Short page opened in the available
browser and displayed its correct video/creator, but a playback click did not
establish advancing video time. Discord's available browser session failed to
load ("Loading chunk 287433 failed after 3 retries") on its login route. No test
messages, events or DMs were sent. Direct-vs-Harmony Discord desktop/mobile
playback, the specific embedded-player restriction, and whether other Shorts
are affected therefore remain unverified. This PR does not claim a playback cure.

YouTube documents separate embedded-player failures for owner-disabled embeds,
missing client identification and HTML5 playback problems. These are possible
causes, not a diagnosis of this Short. Relevant official references:

- https://developers.google.com/youtube/iframe_api_reference#onError
- https://docs.discord.com/developers/resources/message#create-message

An authorized Discord desktop/mobile comparison of the original Short and a
regular video remains a manual Q-review check. No production changes are
required to review this implementation.

## YouTube-specific exception (Issue #380)

YouTube's actual share handler now uses the isolated heading/title-only presentation
in [YOUTUBE_SHARE_PRESENTATION.md](YOUTUBE_SHARE_PRESENTATION.md). That correction
supersedes this document's general caption layout and earlier playback-help wording
for YouTube only. The five other platforms retain the formatting described above.

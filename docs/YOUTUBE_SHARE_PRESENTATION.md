# YouTube presentation — Issue #380

YouTube has an isolated presentation builder. It does not change the other five
platforms' headings, captions, translations, source buttons or delivery paths.

Order for an ordinary native-link preview share:

1. Existing configured YouTube logo/name and `@member says: original comment`.
   Without a comment, show `Shared by @member` once in that heading instead.
2. A short masked `[YouTube](original URL)` link requests Discord's native preview.
   The existing View on YouTube button remains here, once, outside the title card.
3. One simple information card containing only the verified actual video title.

Personal comment whitespace, emojis, hashtags and wording are preserved internally;
only the submitted URL and outer whitespace are removed. Existing safe-deletion
checks and mention protections remain. Long comments retain the existing bounded
prelude splitting before the player request. No additional messages are introduced.

The title comes from already-retrieved metadata, with the video ID/canonical URL
matched against the submitted video. Wrong-post or conflicting identity metadata
is rejected. Missing/unverified titles omit the information card rather than invent
text or publish an empty placeholder. Titles remain literal source information,
with Discord-safe escaping and a Unicode-safe 4,096-character cap. No creator,
publication date, sharer, caption label, caption body, translation or playback-help
paragraph is added to this YouTube information card.

Existing downloaded attachments retain their existing handling, media bytes/order
and grouped delivery; they receive the same YouTube heading/title presentation.
No new downloader, reupload/transcode workaround or alternate player is introduced.
The uploader's opt-in `omitEmptyFooter` flag is set only by YouTube; all other
platforms retain the original behavior, including empty-footer handling.

## History and verified boundaries

The native-link fallback already sent three messages (heading, bare original URL,
rich footer) before #379, including the #377 and #378 versions. #379 did not
introduce the raw URL. The footer's enlarged caption section came from #378's
original-post enrichment and #379's formatting; the later Q-approved playback-help
sentence added more text. This correction bypasses caption enrichment only for
YouTube and removes that sentence. Source data and existing cache records remain
untouched. Other platforms keep their caption and translation functionality.

Discord supports masked links for apps and users:

- https://support.discord.com/hc/en-us/articles/210298617-Markdown-Text-101-Chat-Formatting-Bold-Italic-Underline
- https://discord.com/blog/discord-developers-heres-to-2023-and-whats-to-come

The masked link uses the original URL, including time/playlist context. It does
not wrap the destination in angle brackets, suppress embeds, supply a custom video
embed, redirect to another player, or automatically open YouTube. Markdown delimiter
characters are percent-encoded without changing the destination; storage and the
existing source button retain the submitted URL verbatim.

Discord controls its native preview's styling, title/hashtags and playback policy.
Q has accepted that styling. The information card is Harmony-controlled; it contains
only the title. No code tries to strip or recolor Discord's own native video embed.

## Remaining client verification — required before rollout approval

Masked-link syntax is documented, but syntax/fixture tests do not prove native
YouTube unfurling, mobile presentation or playback. The available Discord browser
session rendered a blank login route; one reload remained blank. No authenticated
Discord client test was possible, and no live test messages or DMs were sent.
Therefore native preview generation for the masked Short/watch URLs remains
**unverified**, not a claimed success or a confirmed failure.

Q must inspect an authorized isolated Discord test for the exact reported Short
`https://youtube.com/shorts/MyPD5ClZU8M` and a regular watch URL, with/without
comments, on desktop/mobile. Confirm the native preview still appears and the
masked link does not leave a visible raw URL. If Discord does not unfurl the
masked link, stop and report that limitation: do not replace the player, suppress
its preview, or silently use a different presentation. This draft does not include
an automatic fallback that substitutes a player.

Tests cover payload structure, exact member text, single attribution, title-only
information, identity failures, long/missing titles, native-preview request flags,
source destinations, cleanup/tracking, duplicate prevention and unchanged sharing
on the other platforms. No unit result is evidence of actual Discord playback.

No merge, deployment, restart, live configuration or production data changes are
authorized by this draft. Stop for Q review.

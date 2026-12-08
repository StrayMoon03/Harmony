# Original social-post information

This addition uses PR #377's delivery/rendering as its baseline. It adds source
information to the existing attribution card; it never sends, edits, retries or
reposts Discord media. Existing headings, member comments, Shared by rules,
creator/date, buttons, colors, grouping, cleanup and duplicate guards remain in
their existing implementations. Existing published posts are not rewritten.

## Retrieval and evidence

1. Reuse the sharing handler's existing yt-dlp metadata, validated against the
   exact platform/post ID. A root record's own caption is used, not quoted posts,
   nested replies, media alt text, generic titles or page-wide text.
2. Reuse exact Threads caption records already captured by the existing browser
   retrieval. Both post code and permalink author must match. This adds no browser
   navigation, media selection, download, or browser retry.
3. If missing/incomplete, try applicable metadata-only fallbacks. X can reuse the
   existing FxTwitter service; Instagram, Facebook, TikTok and X can use gallery-dl;
   all six can retry yt-dlp with existing cookie-file credentials when available.
   Threads has no gallery-dl extractor in the locally verified version, so it uses
   its existing exact browser evidence and yt-dlp instead.
4. Prefer complete verified captions. Keep reliable shorter captions/quoted preview
   captions as explicitly labelled excerpts when recovery fails. A verified
   YouTube title can be a labelled title excerpt, never a substitute full caption.
5. Otherwise omit only the new information area. Public sharing failure notices
   are not generated for enrichment failures.

Canonical URLs from existing extractors resolve Facebook/Threads aliases; alias
tokens are not native post IDs. Conflicting canonical IDs/captions are rejected.
Instagram `post_shortcode` and TikTok native `desc` fields are supported. No OCR,
transcription, article fetching, official paid retrieval API or new subscription
is introduced. Undetectably truncated extractor output cannot be certified complete.

Source evidence (text/excerpt, post ID, method, publication timestamp when actually
provided) is retained separately from translated/shortened output. Extractor run
times and release timestamps are not used as publication or event evidence.

## Translation, presentation and safeguards

The separate social service reuses `AZURE_TRANSLATOR_KEY` and optional
`AZURE_TRANSLATOR_REGION`. It does not call Radar's translation entry point, use its
cache, change its configuration or initiate Radar work. No key/region is changed by
this feature. English source text needs no provider. Korean/Japanese/CJK text,
including mixed posts, uses Azure's existing REST endpoint, with sentence/paragraph
batches for automatic language detection. Other language translation is outside
this feature's initial scope.

Names, numeric facts, URLs and zone abbreviations are protected with notranslate
markers. Missing/duplicated markers, added numeric facts, malformed responses and
untranslated CJK outside protected names cause omission, not fabricated English.
Member comments are never supplied to the translator. Translation remains machine
translation: fixture tests do not establish live linguistic accuracy for slang,
proper nouns or mixed-language edge cases.

Around 500 characters, shortening removes only exact repeated sentences and
obvious standalone greetings/hashtags. Absence of a keyword is not evidence that
a sentence contains no facts. Meaningful sentences may therefore remain over 500
characters. Event date/time blocks come first; publication/release metadata stays
separate. Hard embed caps produce clearly labelled excerpts with the source button
preserved. No generative summaries are used.

Eastern conversion requires one explicit full date, one clock and one supported
explicit zone on the same line (KST/JST/UTC/GMT/EST/EDT/ET). It handles midnight
rollover and New York DST, rejecting ambiguous/nonexistent local times. Multiple
dates, cancellations, deadlines, missing years/zones, relative dates and ambiguous
abbreviations remain literal. It does not infer a time zone from language or
resolve tomorrow from sharing time. These are display facts, not calendar events.

Original-post text is untrusted: source mentions/markdown are neutralized and
provider markup is parsed as text. Only fixed platform hosts/post paths and fixed
provider endpoints are allowed. No original post text can invoke tools or commands.
Subprocesses receive argument arrays, never shell commands assembled from text.

## Bounds and operation

- At most four enrichment jobs and two Azure requests concurrently; duplicates
  share translation work. No background enrichment/retry jobs exist.
- Six-second optional enrichment budget after existing successful retrieval;
  each fallback has a 1.4-second deadline, with two seconds reserved for translation.
  A stalled operation cannot hold the normal sharing path indefinitely.
- Metadata output: 512 KiB; FxTwitter: 256 KiB; Azure: 128 KiB. Source text: at most
  12,000 characters, with any cut explicitly marked as an excerpt.
- Azure: 20 requests / 20,000 conservatively counted HTML-input characters per
  minute; persistent 100,000-character UTC daily cap. HTTP rate/auth/server errors
  impose cooldown; Retry-After is honored. These social limits do not increase or
  change the existing Azure subscription allowance or Radar's limits.
- Separate lazy `social-post-information.sqlite` beside `HARMONY_DB_PATH` (default
  `data/`), permission 0600. No schema changes to Harmony's existing database.
  Content/provider/version-keyed cache: 512 records maximum; success TTL 24 hours,
  failure TTL 60 seconds; source edits invalidate translations. Daily budget survives
  restart. If budget storage fails, no translation request bypasses the cap.
- Existing credential files are read only. Metadata commands use private temporary
  copies, isolated tool caches, disabled default configs/postprocessors/downloads,
  and bounded network retries. Temporary directories are removed on success/failure.
- Information fits inside the existing 4,096-character media embed; text-only cards
  use a bounded English field within the existing embed/aggregate limits. Streaming
  copy is reserved. The feature introduces no additional Discord messages.
- Internal logs contain only platform and bounded reason codes (missing identity,
  unavailable tool/metadata, timeout, verification failure, budget/cache/provider
  failure). No source bodies, cookies, credentials or raw subprocess errors are logged
  by enrichment.

Missing/invalid Azure credentials do not block English information or normal
sharing. Login walls, private/deleted posts, expired sessions and extractor changes
can still prevent retrieval after all applicable attempts. No live platform/Azure
or Discord mobile validation was performed during development.

Q review precedes merge/deployment. A later owner-approved deployment needs the
existing tools, existing Azure credentials if translation is desired, and a writable
existing data directory. No production setting, calendar destination, Event Tracker
integration, Radar approval behavior or permission needs to change.

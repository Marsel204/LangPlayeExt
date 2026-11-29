# Account and recent study additions

Mode: Operate. Extend the existing Settings surface in `options.html`; retain
the Listening Room identity, Onest typography, ruled groups, petrol navigation,
ochre actions, and system light/dark appearances from `DESIGN.md`.

The account section lets learners request an email code, sign in, observe the
last completed sync or a pending/offline state, sync now, and sign out. It
explains that account use is optional and that signed-out local data remains on
the device. Project setup is an owner task linked separately when unconfigured.
Account actions are independent of the existing Save Settings footer.

Recent study lists the last selected subtitle word/sentence per video, with a
link back to the source and a timestamp. Empty state explains how entries are
created. Clear requires confirmation. Never render saved titles/sentences as
HTML. YouTube links include the saved position; other providers open the page.

No new visual world or new raster assets. No decorative motion: preserve the
existing interaction transitions and reduced-motion behavior. Navigation order
matches section order. Forms, actions, and long addresses wrap on narrow screens.

Verification matrix: 1360×1000 light and dark, 390×844 dark. Capture signed-out,
code-entry, signed-in, offline, history, and unconfigured states through the real
extension in disposable Chromium profiles. Screenshot locations are supplied
to the finish reviewer from `LP_CLOUD_SHOTS`. Runtime evidence also covers two
independent device profiles, local saves, browser restart, clear, and account
switching; SMTP delivery remains a fixture.

## Finished surface handoff

This is an ordinary extension of the incumbent Settings surface. Comparison
against the pre-change `options.html` and `options.css` confirms that the
existing palette, typography, section grid, navigation treatment, save footer,
breakpoints, focus treatment, and reduced-motion rules remain the authority.
The additions reuse native fields, outlined secondary actions, live connection
status, and ruled list rows. No new design tokens or shipping raster assets
were introduced. `DESIGN.md` and `.impeccable/design.json` are preserved.

Account & sync is now the first section and default navigation destination;
Recent study follows Progress. Email-code sign-in, Sync now, and Sign out run
immediately, independently of Save Settings. Requesting a code focuses the
code field. Busy requests disable account actions; written status distinguishes
local-only, code sent, completed sync, pending sync, and failure. Unconfigured
builds explain local use and link the owner's setup documentation separately.
Sign-in is optional. Flashcards, vocabulary status, encountered grammar, and
recent study sync; videos, API keys, and device connections stay local. The
first account sign-in merges the device's existing collection; signing out
retains the device copy, and another account opens a separate library.

Recent study keeps the latest selected subtitle sentence and playback position
for up to 200 videos. Rows contain a source link, Japanese sentence, selected
word, and local timestamp. Clear recent study confirms that the deletion also
syncs to other devices. Account addresses and history rows wrap; email/code
fields use the incumbent stacked field actions on narrow screens.

## Evidence checked

The finish reviewer reported **SHIP**, with no material findings. Documentation
handoff inspected the implementation and all 11 PNG captures in
`/tmp/linguaplay-cloud-shots`:

- Desktop light (1360×1000): `signed-out-desktop-light.png`,
  `signed-in-desktop-light.png`, `unconfigured-desktop-light.png`, and
  `history-desktop-light.png`.
- Desktop dark (1360×1000): `email-code-desktop-dark.png`, including visible
  keyboard focus on the code field.
- Mobile dark (390×844): `signed-out-mobile-dark.png`,
  `signed-in-mobile-dark.png`, `offline-mobile-dark.png`, and
  `history-mobile-dark.png`.
- Full-document context: `full-desktop-light.png` (1345×4967) and
  `full-mobile-dark.png` (375×7212). These capture document widths excluding
  the browser scrollbar, rather than additional viewport sizes.

The captures show the retained Listening Room shell, readable state feedback,
stacked mobile actions, recent-study rows, and the existing fixed save footer.
Displayed identities, collection entries, timestamps, and code delivery belong
to disposable test fixtures. Captures are local review evidence, not shipped
product assets. Runtime and account-isolation evidence belongs to the feature's
test handoff; this documentation pass did not rerun those checks.

## Existing documentation drift

Before these additions, the incumbent implementation already included the
`accent-soft` light/dark token and Progress summary, vocabulary controls,
grammar filters, and backup controls, which the global design documentation
and sidecar do not catalogue. This handoff records that preexisting omission
without refreshing those global files. Their AI-tutor-first navigation example
also remains a historical example; the account-first behavior for this
extension is documented above. Neither gap authorizes a visual-system repair
or redesign.

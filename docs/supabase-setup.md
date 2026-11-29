# Accounts and cross-device sync

LinguaPlay can use one Supabase project for optional email sign-in and private
learning libraries. Without project configuration, the extension keeps working
offline and Settings explains that accounts are unavailable.

## Set up the project (extension owner)

1. Create a Supabase project. In its SQL editor, run
   `supabase/migrations/202611300001_learning_sync.sql` once. If you already use
   the Supabase CLI, apply the migration with `supabase db push` instead.
2. In **Authentication → Providers**, enable Email and allow new user sign-ups.
   Use your own SMTP provider before inviting real users: Supabase's built-in
   email sender has restrictions and is intended for testing.
3. In **Authentication → Email Templates → Magic Link**, include the code in the
   message, for example:

   ```html
   <h2>Sign in to LinguaPlay</h2>
   <p>Your sign-in code is <strong>{{ .Token }}</strong>.</p>
   <p>Enter it in LinguaPlay Settings. You can ignore this email if you did not request it.</p>
   ```

   This extension uses email codes, not link redirects or passwords. Set the
   email OTP length to 6–10 digits if you change the project's default. Keep
   email rate limits enabled. No extension redirect URL is required.
4. In **Project Settings → API**, copy the project URL and its **publishable**
   key (a legacy **anon** key also works). Set these public values in
   `js/supabase-config.js`:

   ```js
   globalThis.LINGUAPLAY_SUPABASE = Object.freeze({
     url: 'https://YOUR_PROJECT.supabase.co',
     publishableKey: 'sb_publishable_YOUR_PUBLIC_KEY'
   });
   ```

   These values are public project identifiers, not credentials. **Never ship
   a secret or service_role key.** The client rejects these keys, and the
   database enforces account ownership independently of the client.
5. Reload the unpacked extension. Open **Settings → Account & sync**, enter an
   email address, allow browser access to the project, request a code, and enter
   the code from the email. Sign in with the same address on another device.
6. Before publishing, verify email delivery with your SMTP provider and two
   real accounts. Decide your privacy policy, retention, and account-deletion
   process. Removing a user through Supabase Auth cascades deletion of that
   user's cloud records. Do not delete a live user merely to test this.

The same project URL and public key must be included in each device's build.
The owner configures the project once; ordinary users only enter their email
and code. Custom HTTPS Supabase endpoints are supported. Plain HTTP is allowed
only for `localhost` and `127.0.0.1` during local development.

## What is saved

- Text flashcards, including their Japanese sentence, translation, and reading.
- Explicit vocabulary statuses, including unflagged overrides.
- Encountered JLPT grammar patterns, examples, and progress.
- Recent study: the last selected word/sentence and playback position per video,
  capped at 200 videos on each device. This records deliberate subtitle study,
  not general browsing or a full viewing history. YouTube links include the
  position; other sites open the video page without automatically seeking.

Video files, screenshots, audio, chats, lyrics caches, provider keys, local
server URLs, and Anki connection details **are not uploaded**. Google Drive and
video storage are deferred. Anki itself continues to sync through AnkiWeb;
this feature syncs LinguaPlay's text collection, not Anki scheduling or media.

## Offline behavior and conflicts

Local saves still complete immediately without an account or a network.
When signed in, a persistent alarm schedules a sync about 30 seconds after
local changes, and polls for other devices' changes every two minutes. **Sync
now** starts immediately. A closed browser cannot sync until it opens again.
Requests upload only changed records and download changes in pages of 200.
Large initial libraries continue in subsequent sync runs if necessary.

The first sign-in merges the existing local collection into the account.
Identical flashcards (same text fields and date) have deterministic IDs and do
not duplicate across devices. NUL characters are removed (or replaced if removal
would invalidate a word), and invalid Unicode is replaced before computing
identities or persisting uploads, so text cannot block the retry queue. Distinct card contents remain separate cards.
For conflicting vocabulary choices or card edits, the last accepted sync wins;
unrelated changes merge. Grammar counts use the highest reported count and the
newest example, so simultaneous encounters are not an exact combined total.

Clears and removals become persistent tombstones, preventing unchanged older
devices from restoring deleted records. A deliberate new edit on an older
device can recreate a record. Tombstones are not automatically purged: safe
purging requires knowing all devices have advanced past them. Device sequence
numbers make retries idempotent even after an upload committed but its response
was lost. A private apply journal and a marker saved with the local collection
recover interrupted downloads without replaying them as new edits. Server
revisions order changes without relying on a device clock.

Access and refresh tokens live in the extension origin's IndexedDB, not
`chrome.storage.local`, so content scripts cannot read them. They refresh as
needed. Signing out removes the local session even without a connection and
retains the current learning library on the device. On shared devices, remember
that signed-out local data is still visible. Signing in to a different account
archives the previous local library and opens that account's separate library;
it never automatically imports the previous account's cards. Returning to the
same account restores its local edits before syncing.

## Database access

`learning_records` is readable only by its owner through row-level security.
Anonymous users cannot read it, and authenticated clients cannot write tables
directly. `sync_learning_changes` is a narrowly scoped, security-definer RPC
that derives ownership exclusively from `auth.uid()`, validates learning data,
and serializes each account's revisions. It has an empty search path and is
executable only by authenticated users. It never accepts a user ID as input.

## Verify locally

No hosted credentials or email account are needed for the automated checks:

```bash
npm ci
npm run test:cloud
npm run test:cloud-browser
```

The SQL tests execute the actual migration in PGlite (PostgreSQL compiled to
WASM) and exercise two users, RLS, RPC permissions, atomic batches, retries,
tombstones, and pagination. The browser check uses two disposable Chromium
profiles with the real extension and a local HTTP fixture backed by that same
PostgreSQL migration. Its email-code delivery and token issuance are fixtures;
it does not prove hosted Supabase configuration or real SMTP delivery.

For screenshots, set `LP_CLOUD_SHOTS` to an output directory. Browser fixtures
copy the extension and inject a local public test configuration into that
temporary copy; the shipped project configuration is left unchanged.

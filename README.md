# Emily & Bryan’s Wedding Website

The GitHub Pages site serves the wedding details and formal RSVP. Supabase stores guest responses and the shared photo gallery.

## Local review

Run `node scripts/preview.js` and open <http://127.0.0.1:4173/Wedding/#rsvp>. Sample codes are `PREV-2345-TEST-6789` for two named guests and `RSVP-X234-TEST-6789` for an invitation with an authorized plus-one. Changes stay in the current browser tab. Open `/Wedding/admin.html` from the same server and enter any example email and password to see the sample admin report. The preview serves an explicit allowlist of files and uses sample data.

Open `/Wedding/#photos` to test photo sharing. Local uploads stay in memory on that page and disappear on refresh. The published page uses Supabase storage.

## Formal RSVP launch

1. Approve the site, the deadline, the guest and event scope for every printed invitation, and the published accommodation wording. Review a paper QR proof at actual size and verify that it reaches `https://karchensky.github.io/Wedding/#rsvp`.
2. Before applying any production changes, verify a recent restorable Supabase backup and take a fresh private export of the invitations and both legacy RSVP tables. Confirm the export includes mailing addresses and original invitation IDs, and record row counts. Keep exports outside the deployment tree or in the gitignored `docs/` directory. Use a trusted database certificate for direct connections. [Supabase backups](https://supabase.com/docs/guides/platform/backups)
3. Create the couple’s admin accounts in Supabase Auth and retain their user UUIDs. Apply migrations 018 and 019 together after deploying the formal-rsvp-mail function with JWT verification enabled. Configure the function and database as described below in the verified project after approval. The migration takes effect in one transaction. It retires the old browser lookup and RSVP endpoints, so schedule it immediately before the new Pages release.
4. Allowlist the admin accounts in the SQL Editor. Replace the example UUID with each actual Auth user UUID. Sign in with those accounts at `admin.html` after the release, confirm the archive and counts, and export the unissued formal roster. [Supabase password-based Auth](https://supabase.com/docs/guides/auth/passwords)
5. Compare the reviewed print file to the active roster. Only issued households enter pending counts. On a phone, confirm the QR opens the form and code entry works with lowercase and omitted hyphens. Verify every issued code returns its intended names and events using read-only lookup. Check invalid codes and admin access. Test writes with synthetic records in an isolated database.
6. After release, compare legacy counts and key mappings against the preflight export. Keep that export, activation manifest, and mail merge private. Production RSVPs can still be edited after the requested deadline.

```sql
INSERT INTO wedding_private.admin_users (user_id)
VALUES ('00000000-0000-0000-0000-000000000000')
ON CONFLICT DO NOTHING;
```

### Private mailing review before migration

After approval to read live guest records, run `node scripts/mailing-review.js`. It reads invitations, informal decisions and mailing addresses. Use `--review-replies` only for private review of individual decisions. Each run creates a fresh private directory under `docs/`. Check address-review.csv for shared or missing addresses and unmatched replies. The CSV is for review only. Unmatched replies do not confer invitations. The draft review-formal-roster.json requires explicit decisions for every guest before code preparation. Verify it against the latest active invitations before activation. This review does not replace a backup.

### Using codes already assigned in the mailing workbook

Use the reviewed physical invitation list as the source for this round. Include the couple with is_host set to true for testing. Exclude them from print rows. Their test responses are labeled and excluded from planning totals and exports. Capacity checks include the couple separately. Reconcile each invitation code, name, plus-one and event scope with the printed proof. Keep the workbook and activation file private. Never run the prepare command on a roster with assigned codes. Use the activate command only with the approved manifest after backup and migration.

An existing household keeps its source ID and original party name. Set reuse_original to true when the approved print code is the household’s original code. The activation function checks that code against both original invitations. Holders of a code can view attendance and logistics and change an RSVP. Keep codes private. Guest lookups omit dietary details, notes, birth dates and citizenship. Blank notes and dietary fields preserve earlier answers. Include the exact original guest names in the source_guest_names array when guest names or slots have changed. The guests array contains the new approved roster. A new household uses a fresh UUID and new_household set to true. The database saves the new roster separately and leaves the original invitations untouched. Repeating activation of the same roster is safe. Only active codes count in the formal dashboard, which refreshes every minute while visible. Earlier replies are available separately.

### Preparing the Canva cards

Create one static QR in Canva under **Elements → QR code → Create static** with `https://karchensky.github.io/Wedding/#rsvp`. Add the same destination as readable fallback text and a separate `Invitation code` text box. For Canva Bulk Create, bind that text box to the `Invitation Code` CSV column. Keep the design and the exported CSV private. [Canva QR codes](https://www.canva.com/help/create-and-manage-qr-codes/) · [Canva Bulk Create](https://www.canva.com/help/bulk-create/)

Save the admin roster as `docs/review-formal-roster.json`. Keep the exact exported invitation ID, household name, guest name and guest order. Explicitly set each guest’s `events` to the applicable values from `welcome`, `wedding`, and `farewell`, and set `unnamed` to `true` only for an already invited unnamed guest slot. The `prepare` step creates new private print codes locally. Store the prepared file securely for reprints and retries. Activation uses the Supabase service key from the existing `.env` on this computer.

```bash
node scripts/formal-invite-codes.js prepare docs/review-formal-roster.json docs/formal-print-codes.json
node scripts/formal-invite-codes.js activate docs/formal-print-codes.json
node scripts/formal-invite-codes.js canva docs/formal-print-codes.json docs/canva-rsvp-cards.csv
```

The activation batch is transactional. Reusing the same prepared file is safe. An already-issued code or guest scope cannot be overwritten through the issuance tool. Use only the activated manifest for printing.

### Database recovery and privacy

- Existing invitation IDs, old codes, RSVP records and timestamps remain in their original tables. Formal questionnaire responses and print credentials are stored separately. Report access requires an Auth account explicitly allowlisted in the database.
- An on-site RSVP covers all three nights and includes each event the attending guest was invited to. Off-site guests automatically accept the wedding and reception if invited. They can reply separately for the welcome and farewell dinners. The Wednesday Florence count measures shuttle demand.
- If the migration fails before commit, fix the migration and retry. If the site release fails after the migration commits, keep the data and access controls, use temporary RSVP maintenance copy at the same address, and correct the release. Do not re-enable the old public RSVP endpoints, reissue printed codes, or restore an old snapshot over new replies. Use a separately restored copy to recover records if necessary.
- The initial questionnaire collects attendance, event and household logistics. On-site attendees may enter birth date and citizenship at the end of the form. These are stored separately in wedding_private.checkin and never returned by invitation lookup or the normal admin report. Blank entries keep earlier values. Switching away from on-site or declining clears them. Only allowlisted admins can request the private check-in CSV. It includes all on-site requests, so verify room assignments and legal names before sending only confirmed guests to the venue. Remove the private data and copies once no longer needed. The local preview discards check-in fields on save. The photo bucket remains public and accepts the legacy upload formats and size limits.
- `npm run migrate -- 018_secure_formal_rsvp.sql` selects one migration when using the local runner. Set `DATABASE_CA_FILE` to the trusted Supabase CA certificate if the server chain is not trusted by Node. The historical migrations include destructive cleanup and are intended only for a fresh development database.

## Existing email tools

The legacy invitation CSV at `data/invitations.csv` is private. Keep the formal-roster review separate from `npm run sync-invitations`, which can update or deactivate existing rows. An early `formal` invitation may use the original code as a database association; the printed code is provisioned independently.

```bash
npm run send-invitation -- --type=save_the_date --to=all --dry-run
```

The email script supports `informal`, `save_the_date`, and `formal` and writes `sent_at` when an email is sent. Use the print manifest for the formal mailer.

### Formal reply notifications

The formal-rsvp-mail function uses the existing SMTP account plus FORMAL_MAIL_RECIPIENTS (two comma-separated addresses) and FORMAL_MAIL_TOKEN (a private random credential). The database needs pg_net and pg_cron. Populate wedding_private.mail_settings with the function endpoint, its private webhook token and the project's anonymous JWT through a verified connection. Never commit these settings.

Every new saved response or revision creates one private mail job. The notification only contains the household and counts, plus lodging preference. It excludes diet, notes, codes and check-in details. Delivery runs asynchronously. Jobs are retried every five minutes, up to five attempts. Check wedding_private.mail_queue for unsent jobs. A populated sent_at records SMTP acceptance, not inbox delivery.

GitHub Pages excludes private development folders, deployment scripts, tests and SQL. Check the root page and admin page after publication and confirm that neither contains any preview controls.

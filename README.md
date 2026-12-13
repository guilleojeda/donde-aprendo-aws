# ¿Dónde Aprendo AWS?

Static directory, dedicated learning, community and event pages, guided learning paths, certification guidance, blog archive, and unified search are built with Astro and hosted on AWS Amplify. Public creator profiles at `/c/<slug>/` and their series at `/c/<slug>/series/<series>/` render on demand; the private owner workspace at `/cuenta/` (including its SSR statistics view), administration at `/cuenta/administracion/`, authentication operations, APIs and 404 responses also run on demand. The legacy GET route `/cuenta/creador/` redirects to the requests view at `/cuenta/?vista=solicitudes`, and the former GET route `/cuenta/estadisticas/` redirects to the owner statistics view. Public directory and blog pages remain prerendered. Published communities with a known country also get static community and event pages from the same DynamoDB catalog snapshot; `/comunidades/` remains the complete directory and `/eventos/` the overall agenda. DynamoDB owns the resource catalog and private creator/account state; site code, learning paths, certification guidance and blog articles are files in Git. Codex is an editing tool, not a content store.

The production site is https://dondeaprendoaws.com/. Its contribution form stores pending submissions through the owned API and shows the resulting reference ID and submission date. Resource and event cards include a contextual link to report incorrect data by email. `/blog/` presents six selected articles and links to the other 190 articles in a dated archive. `/recorridos/` links to existing blog and approved catalog entries in four editorial sequences. `/buscar/` searches those articles, paths and the approved catalog using a build-generated public index. Community cards link to their country's stable agenda and retain their community-specific event filter when upcoming events are available. Creator support defines public profile data and shared catalog links; creator highlights and directory selection are separate. The `www` and default Amplify hostnames redirect to the apex. Google Analytics uses the existing `G-3NXS6QFKHZ` property and loads only on the apex; the creator-page code sends `creator_view` and `creator_link_click` events with stable IDs when Analytics is available. The private creator dashboard reads GA4 reports through the server and retains aggregates in the profile table for caching and failure fallback.

## Development

Use the Node version in `.nvmrc`, then install the pinned dependencies:

```sh
nvm use
npm ci
npm run check
npm test
CATALOG_FIXTURE=tests/fixtures/catalog.json PUBLIC_SUBMISSION_API_URL=https://api.example.invalid/submissions npm run dev
```

### Redes sociales: fase 1

La fase activa solo valida borradores privados de prueba en una organización
Buffer Free cuya identidad y canales se hayan verificado: dos JPEG propios, en
orden, en Instagram profesional, la página de LinkedIn y X. No publica,
programa ni envía recordatorios. La operación exige identidades de canal y
cuenta nativa comprobadas; el nombre visible no basta.

Con la credencial de activos inyectada únicamente en el proceso protegido,
ejecuta las rutas ya ordenadas:

```sh
node scripts/redes/subir-imagenes.mjs portada.jpg guia.jpg
```

Después, la [skill de redes sociales](.agents/skills/redes-sociales/SKILL.md)
usa el MCP oficial con `saveToDraft: true`, relee cada borrador de forma
independiente y conserva una reserva local de único escritor para recuperar una
respuesta perdida sin duplicar la creación. Detente ante una identidad
desconocida o incorrecta, una respuesta ambigua o cualquier efecto programado o
publicado. Consulta la [intención vigente de la fase 1](docs/intent/redes-sociales.md)
antes de operar.

### Browser acceptance

After `npm ci`, install Chromium and run the browser suite locally:

```sh
npx playwright install chromium
npm run test:browser
```

CI runs the same `npx playwright install chromium` and `npm run test:browser` commands, using the hosted Ubuntu image's existing native libraries and the application's bundled fonts. Browser launch retains Playwright's native dependency validation. The suite starts the actual Astro development server over loopback HTTPS and exercises its rendered pages, scripts and routes with the real account and creator HTTP/domain services backed by in-memory stores. It uses the account/OIDC transport fixture while preserving the Secure/HttpOnly cookie and origin/CSRF checks. It requires no AWS credentials or live Cognito, Analytics or S3 access. This validates the development SSR application, not the built Amplify artifact; the build and hosting checks below remain separate. The suite closes its browser contexts and server and removes its temporary certificate and cache. Playwright writes its report to `playwright-report/creator-browser/` and failure traces/screenshots to `test-results/creator-browser/`; CI retains these directories for seven days when the job fails.

`CATALOG_FIXTURE` deliberately selects synthetic local/CI data. It is never an automatic fallback for a missing table or a failed AWS read. A build selects its expected release context independently of its public configuration. For an isolated production-shaped local build, use the same real-SDK loopback fixture as CI:

```sh
node tests/fixtures/compact-directory-catalog.mjs > /tmp/donde-aprendo-aws-catalog.json
node tests/fixtures/hosting-release-dynamodb.mjs --catalog /tmp/donde-aprendo-aws-catalog.json --release-context tests/fixtures/release-production-context.json -- npm run build
RELEASE_CONTEXT_FILE=tests/fixtures/release-production-context.json PUBLIC_PRODUCTION=true PUBLIC_SITE_ORIGIN=https://dondeaprendoaws.com npm run verify:blog
RELEASE_CONTEXT_FILE=tests/fixtures/release-production-context.json PUBLIC_PRODUCTION=true PUBLIC_SITE_ORIGIN=https://dondeaprendoaws.com DIRECTORY_ACCEPTANCE_FIXTURE_MODE=enriched npm run verify:site
npm run preview
```

The wrapper supplies inert runtime identifiers and projected DynamoDB responses; the normal catalog reader and Amplify adapter produce the artifact. It never writes the packaged `.env`. Offline builds explicitly select `RELEASE_CONTEXT_FILE` in `preview` or `production-fixture` mode. Supply actual build inputs matching that file; the preview fixture intentionally omits catalog and analytics configuration. These files cannot override a hosted Amplify identity or authorize production. Normal development and type checks do not require release admission.

`npm run preview` serves the mixed build locally on `127.0.0.1:4321`, including prerendered pages and Compute routes; use `-- --port PORT` to change the port. It needs a completed build. It rewrites existing static directory paths locally; production hostname redirects and Amplify custom rules must be checked on the deployed site. `npm run verify:preview` exercises this command's built HTTP output after building.

Local Compute inherits your exported environment, including AWS credentials, region/profile selection and runtime configuration overrides. Preview sets only `NODE_ENV=production` and its private `HOST`/`PORT`. Exported values take precedence over the built Compute `.env`; missing settings load from that file. This local inheritance does not change the deployment artifact's configuration allowlist or copy credentials into the artifact.

After either build, run `npm run verify:blog` and `npm run verify:site` with the same independent expected context to check the featured and archive links, all 196 article routes, search index, owned assets, sitemap, indexing mode, and Analytics tags. The static client is `.amplify-hosting/static`. A common wrong `PUBLIC_PRODUCTION` or `PUBLIC_SITE_ORIGIN` input cannot redefine the verifiers' expected target. CI retains two builds: an explicit nonindexable preview and a production-shaped real-table adapter build. Each gets its generated checks and packaged runtime controls; development dependencies are restored between them. Package production dependencies in `.amplify-hosting/compute/default/node_modules` and run `npm run verify:hosting` against the built server. The verifier compares actual allowlisted `.env` values to the expected target and starts Compute without supplying replacement runtime settings. Production requires all eleven settings below; preview retains intentional optional omissions and service degradation. The separate local preview override check still verifies exported settings take precedence without rewriting the artifact.

Do not set `CATALOG_FIXTURE` for an Amplify deployment or combine it with `CATALOG_TABLE`. Never commit credentials, submission contact information, or raw database dumps.

## Blog editing

Edit the article Markdown files in `src/content/blog/` and keep their images in `public/assets/blog/`. Frontmatter controls title, date, description, cover image, related cards, and the current index order. HTML blocks in articles preserve source structures such as figures and tables. See [blog behavior](docs/intent/blog.md) for the content contract.

The production build uses `PUBLIC_SITE_ORIGIN=https://dondeaprendoaws.com` for absolute social-image URLs; canonical URLs use the same domain. Avoid reintroducing Unicorn or SEObot scripts or remote media in article files.

## Certification editing

`/aprender/certificaciones/` shows the complete reviewed AWS credential offer and keeps the resource library below it. Cloud Practitioner, Solutions Architect Associate and AI Practitioner have their own preparation pages. Edit facts, sources, guidance, FAQs and selection context in `src/lib/certifications.mjs`; resource titles, URLs and publication still belong to DynamoDB, referenced by ID. The [certification contract and maintenance steps](docs/intent/certifications.md) explain review dates, exam transitions and how withdrawals or changed destinations affect a selection.

## Production hosting

The expected production app, branch, apex, submission endpoint and nonsecret runtime identifiers are declared together in `config/deployment.json`. Compare them to the directory/account/submission stack outputs, documented Analytics configuration and build/compute role associations when changing release configuration. `npm run build` admits the reserved Amplify app/branch/PR identity before Astro reads providers: recognized previews are nonindexable, and absent or contradictory identity fails. Public inputs cannot select production authority. Origin fields retain their accepted canonical HTTPS equivalence. Keep credential contents outside this contract and the artifact.

The `main` Amplify branch has `PUBLIC_PRODUCTION=true` and `PUBLIC_SITE_ORIGIN=https://dondeaprendoaws.com`. Its build emits indexable content pages and a sitemap containing fixed site pages, blog articles, and community and event country pages generated from currently published communities; `/buscar/` is excluded with `noindex, follow`, and `/cuenta/` is private and excluded. The country-page count follows the published catalog. Analytics loads only on the apex and is omitted from account pages. Amplify manages the apex and `www` DNS records and certificate; `www` and `main.d33kh9d3cyassq.amplifyapp.com` redirect to the apex, preserving paths and queries.

Hosting uses platform `WEB_COMPUTE`, the community `astro-aws-amplify` adapter and explicit Node 24 runtime. The ordered rules in `config/amplify-custom-rules.json` rewrite fixed public route families to their static `index.html` files, retaining canonical-host and trailing-slash redirects. Account and unknown routes reach Compute. There is no `404-200` catchall: Astro renders missing-page HTML with HTTP 404 while retaining the requested URL. `/assets/*` is reserved to Static by the adapter and has no Compute fallback. Apply app routing explicitly with `aws amplify update-app --region us-east-1 --app-id d33kh9d3cyassq --custom-rules file://config/amplify-custom-rules.json`; Git builds do not apply those rules. After a routing update, verify missing routes/files, existing pages/assets and canonical redirects. An hourly publication check still starts a fresh build when approved catalog data changes.

Keep exact index rewrites before parameterized detail redirects: Amplify can match an empty parameter at an index path. Event detail slash normalization uses Astro's native routing so the same directory's `.ics` files reach Static without acquiring a trailing slash. Check calendar MIME on Amplify itself; the local adapter serves these files as generic binary content.

The submission stack permits both the apex and default Amplify origins. Preserve its Lambda artifact key and catalog table when updating CORS or code. If a deployment fails, Amplify keeps the prior deployed revision; inspect that job before starting another. Before changing hosting, retain its platform, app/branch variables, roles, routing and prior artifact/revision. Recovery from a hosting migration must restore that compatible set, not just rebuild an old commit against new rules. Check custom-domain association, apex/`www` DNS and existing email records before changing hosting.

## AWS setup

The target is account `719535286359`, region `us-east-1`. Non-secret deployment identifiers are in `config/deployment.json`.

Confirm your identity before provisioning. This directory stack already exists; inspect a CloudFormation change set before updating it, and proceed only if the existing catalog table and Amplify role are not replaced. The deploy command below then applies that reviewed template:

```sh
aws sts get-caller-identity
aws cloudformation deploy \
  --region us-east-1 \
  --stack-name donde-aprendo-aws-directory \
  --template-file infra/catalog.yaml \
  --capabilities CAPABILITY_IAM
```

The template creates the on-demand catalog table, an Amplify role that can scan only the public attributes, and a private bucket for Lambda deployment artifacts. The table and bucket are retained if the stack is removed. Amplify's one-time GitHub connection is configured through its supported GitHub App flow; hosting does not need a custom repository-access service or an embedded access token.

Amplify is connected in `us-east-1` to `guilleojeda/donde-aprendo-aws`, branch `main`, with `CATALOG_TABLE=donde-aprendo-aws-catalog` and the role from `AmplifyBuildRoleArn`. Set `PUBLIC_SUBMISSION_API_URL` to the full endpoint output by the submission stack, preserving `CATALOG_TABLE`. The loader uses Amplify's AWS region or the configured us-east-1 default; do not create a custom AWS_-prefixed Amplify environment variable. Use `amplify.yml` for the build. The app ID is in `config/deployment.json`. Keep the existing custom domain unchanged until the full migration is verified.

## Account configuration and deployment

The private dashboard reads daily account growth from
`GET /api/internal/audience-metrics/`. The [audience contract](docs/intent/audience-metrics.md)
contains the UTC range rules, coverage, inventory definition, JSON schema
and sample. The account stack generates the server-only reporting key.
Grant the trusted dashboard backend access to that one secret through a
scoped role or provision its value directly into the consumer's managed
secret store. Never expose the value in a build, URL or client component.

`/cuenta/` uses Cognito Essentials Managed Login in Spanish and SES transactional email. Registration, verification/re-send, login, logout and password recovery do not publish a creator page or assign catalog ownership. After login, `/cuenta/` is the owner workspace; profile creation saves a draft and publication remains explicit. See [account behavior](docs/intent/accounts.md) for session, privacy and reset guarantees.

Before opening registration, verify the owned sender domain in SES `us-east-1`, add only its required DKIM CNAME records, and obtain production access. Preserve existing MX/TXT and other DKIM records. A verified domain in the SES sandbox is insufficient: users outside verified identities cannot receive their codes. Check `aws sesv2 get-account` and `get-email-identity`; a denied production request needs resolution through its AWS Support case. Do not silently switch to Cognito's limited default sender or verify every recipient as a substitute for open registration.

Package the reset trigger with `npm run package:password-reset`. Read `build/password-reset.json`, upload its ZIP to the existing `DeploymentArtifactsBucket` under its exact `s3Key`, and prepare a CloudFormation change set for `infra/accounts.yaml`, stack `donde-aprendo-aws-accounts`. Parameters are `ArtifactBucket`, `ArtifactKey`, `CognitoDomainPrefix`, `SesSourceArn`, `SesFromAddress`, `SesReplyToAddress` and `Ga4ReaderSecretArn` (see the GA4 setup below). Use the verified domain identity ARN and `contact@dondeaprendoaws.com` for sender/reply-to. Review the change set before execution. The stack retains the account table, creator-profile table, photo bucket and User Pool on removal. It does not replace the catalog; the compute role receives the table-level creator-application permissions listed below.

Read the stack outputs and set these variables on the intended Amplify branch. Creator support adds the profile table and photo bucket outputs to the existing account stack; review an update change set before applying it, retain the existing tables and Cognito resources, and preserve the current build role and variables.

| Variable | Value |
|---|---|
| `ACCOUNT_ORIGIN` | `https://dondeaprendoaws.com` |
| `COGNITO_ISSUER` | `AccountsIssuer` output, including `https://` |
| `COGNITO_CLIENT_ID` | `AccountsClientId` output |
| `COGNITO_DOMAIN` | `AccountsDomain` output, including `https://` |
| `ACCOUNTS_TABLE` | `AccountsTableName` output |
| `CREATOR_PROFILES_TABLE` | `CreatorProfilesTableName` output |
| `CREATOR_PHOTOS_BUCKET` | `CreatorPhotosBucketName` output |
| `CATALOG_TABLE` | Existing `donde-aprendo-aws-catalog` table |
| `GA4_PROPERTY_ID` | `424203315` |
| `GA4_CREDENTIALS_SECRET_ARN` | ARN passed as `Ga4ReaderSecretArn` |
| `CREATOR_ANALYTICS_CAPTURE_STARTED_AT` | `2026-10-23T23:38:00Z` (observed to minute precision) |

These identifiers are not credentials. The adapter copies exactly this allowlist into the private compute `.env`; it never copies the entire build environment. Associate `AccountsComputeRoleArn` with the `main` branch and use `WEB_COMPUTE`. This role reads and writes account and creator application records, reads and writes the catalog for creator operations, accesses only the temporary and final photo object paths, and reads only the configured GA4 credential secret; the static build and publication roles read only their public projections and do not gain access to account email or sessions. Do not attach this production authority to pull-request previews. Callback and logout URLs are fixed to the apex. Keep the `CREATOR_PROFILES_TABLE` value aligned with the account-stack output and the public build/publication configuration. The runtime uses Amplify's region or the existing `us-east-1` default; do not add a custom `AWS_REGION` variable.

The first administrator is provisioned by a controlled update to `isAdmin: true` on an existing private account record in `ACCOUNTS_TABLE`, after resolving the Cognito identity by issuer and `sub`. Do not grant it by email, profile name or a browser field. The app has no self-service administrator assignment, Cognito admin group or separate admin secret.

The photo bucket named by `CreatorPhotosBucketName` is private, blocks public S3 access, encrypts objects at rest and permits browser POST uploads only from the apex. It expires temporary uploads after one day. The app processes JPEG, PNG or WebP uploads up to 15 MiB and 40 megapixels into an oriented, metadata-stripped WebP variant at most 512 pixels per side. The dynamic `/media/fotos/<profileId>/<version>.webp` route serves only the current version of a published, visible profile to anonymous or other accounts; the signed-in owner may preview that current version for a draft or hidden profile. Responses use `private, no-store`, and superseded or legacy URLs return 404 for every identity. If a profile-write acknowledgement is uncertain, the finished variant is retained because the profile may already reference it; final objects do not expire. Revisit cleanup only if observed orphan storage creates material cost.

### Creator URL migration and publication

Before allowing creator writes against the existing catalog, deploy the current URL-reservation-aware versions of the submission writer, catalog import tools and Meetup event sync. Arrange a short maintenance window for catalog writers, run the inventory first, then apply and verify the reservation migration before enabling the creator editor. The migration checks AWS account `719535286359`, scans every catalog page, backfills missing resource versions, and creates internal `__url#<sha256>` reservations keyed by the exact current URL, including query strings and trailing slashes. It does not merge duplicate resources or choose which permission wins. Duplicate URLs become collision records: URL-only discovery, reference and reuse cannot choose a member automatically. An editor already authorized for an exact resource ID may move that resource to an available URL; the atomic update removes only its ID from the old reservation and preserves the other members. This does not merge resource records or grant authority over the other IDs.

```sh
node scripts/migrate-catalog-url-reservations.mjs --table donde-aprendo-aws-catalog --dry-run
node scripts/migrate-catalog-url-reservations.mjs --table donde-aprendo-aws-catalog --apply
node scripts/migrate-catalog-url-reservations.mjs --table donde-aprendo-aws-catalog --dry-run
```

Review the first report and any collisions before applying. Keep controlled writers paused during the apply and verification pass; enable only the current reservation-aware writers afterward. Do not restore an older submission/event writer that can add an unreserved URL. The migration is repeatable and verifies resource versions and reservation coverage after writing. `urlReservation` records are internal and never appear in the public directory.

Creator pages read current profile data on request. Directory membership remains a static snapshot produced by the hourly publication checker and a successful Amplify build, so an edit can take up to one hour plus build time to appear or disappear from the directory. The publisher must have `CREATOR_PROFILES_TABLE` set to the profile-table output and its scoped read projection before creator-controlled resources are enabled. Existing immediate `npm run publish` can start an update outside the hourly check.

Creators manage series in the existing editor using links already on their profile. A series with visible chapters becomes public with its published profile; chapter order is independent of profile highlights and other series. Directory labels and search include only each selected placement's eligible series, under the same snapshot delay. See [series behavior and aliases](docs/intent/creator-pages.md#series-de-contenido). Their views and clicks contribute to the existing creator aggregates; the dashboard explains this scope without adding a per-series report.

The public build and publication checker read the same narrow projection of the creator aggregate. Apply both reviewed scan-policy updates before deploying readers that request the new top-level attributes. Deploy the matching packaged publication Lambda so it hashes the same data as the site build.

Apply the accounts stack update granting `dynamodb:BatchGetItem` on the creator profiles table before releasing the creator claim history reader. Preserve the current stack parameters, including the password-reset artifact key, and verify the changed policy on the Amplify main compute role before merging the application release.

A release from legacy profile, placement and Series rows requires a finite maintenance cutover. Pause creator writes, manual and scheduled publication, and automatic build starts. Make a private, consistent export of each profile partition and its related rows. Run `node scripts/creator-state-cutover.mjs plan --input EXPORT.json --output PLAN.json` for each creator, and compare the output with the captured identities and orders. Under the pause, use `apply --plan PLAN.json --phase convert --table TABLE --region REGION` to replace the META row conditionally. Restore automatic builds for the compatible main release. Once that release and both readers are verified, use `--phase cleanup` to remove the unchanged legacy placement and Series rows. Reopen creator writes and restore the publication triggers after verification.

Keep the private backup through the cutover. Under the pause, `--phase restore` can restore the exact legacy rows for rollback with the prior compatible code. After writes reopen, repair forward to preserve accepted changes.

### Private creator statistics and GA4 setup

Creators see an asynchronous 30-day activity summary in `/cuenta/`; it reads the private totals-only endpoint `/api/creador/estadisticas/resumen/?periodo=7|30` and never downloads detail rows. They can open the SSR detail at `/cuenta/?vista=estadisticas&periodo=7|30&pagina=N` for estimated period visitors, link clicks, daily activity and session source/medium. The former GET route `/cuenta/estadisticas/` redirects to that detail, preserving valid period/page selections and defaulting to 7/1. See [metric and access rules](docs/intent/creator-pages.md#estadísticas-privadas). Owner/content routes do not require Analytics credentials; published-profile statistics return a sanitized unavailable state if the reader cannot be used and no retained report exists.

GA4 creator events use property `424203315`, measurement ID `G-3NXS6QFKHZ`, with registered event-scoped custom dimensions `creator_id` and `link_id`. The capture start above records the first observed production capture; it is not a per-profile publication date. Reports can take 24–48 hours to process.

The reader uses Google Cloud project `guilleojeda-content-stats`, with Google Analytics Data API enabled. The service account `donde-aprendo-aws-stats@guilleojeda-content-stats.iam.gserviceaccount.com` has Viewer access to this GA4 property, no GCP project role, and uses only `https://www.googleapis.com/auth/analytics.readonly`. Keep its JSON key in Secrets Manager (`donde-aprendo-aws/ga4-reader`, us-east-1). Never put the JSON or access tokens in Amplify environment variables, repository files, public settings or logs. Amplify receives only the secret ARN, property ID and capture timestamp; `Ga4ReaderSecretArn` grants compute `GetSecretValue` on that exact ARN. Build/publication roles cannot read it.

For a fresh setup, create the read-only identity, register its property access and store its JSON key securely before updating the account stack with the secret ARN. Inspect `getMetadata`, `checkCompatibility` and actual reports using that identity to verify the custom dimensions, metrics, mandatory creator/event filters, property time zone and processed data. Realtime receipt alone does not prove reporting availability. Do not choose a broader GA4 role to repair an invalid report.

Aggregates use the existing profile table under `ANALYTICS#<profileId>` with versioned v2 keys for each period summary, common period data and requested link page (`#v2#<period>#summary`, `#v2#<period>#period` and `#v2#<period>#page#<page>`). Its TTL attribute is `ttl` in epoch seconds. Results are fresh for one hour, or until the property day changes, and retained up to seven days for failure fallback. The app validates expiry even before DynamoDB deletes an item and publishes a refresh only when the exact strongly read predecessor is unchanged. Legacy v1 rows are read only as bounded outage fallback and are never rewritten as v2. A failed cache read/write does not prevent a valid Data API result; failed or limited reports never become fabricated zeros. No catalog migration or writer pause is needed for these cache records.

To rotate the key proactively, create a replacement for the same reader, update the existing Secrets Manager secret value without changing its ARN, and redeploy through Amplify so new runtime processes load the replacement. Verify a real dashboard miss before revoking the previous Google key. If a warm process later receives a rejected signing key, it classifies that response, reloads the secret once for the shared client generation and retries with changed signing material. Ordinary scope, clock and transport failures keep the normal unavailable/fallback path.

For unavailable data, distinguish missing configuration, Secrets Manager/IAM or Google Viewer/scope failures, API quota and normal processing delay. Retain only sanitized diagnostics; never print the credential, bearer token or full private account/session record. Quota/permission errors do not trigger repeated requests; the page shows its last successful report with the original timestamp/window, or an explicit retry state. Sampling, thresholds and grouped detail are disclosed when GA4 returns those limits.

`ACCOUNT_ORIGIN` must be an HTTPS origin and must match the build configuration, runtime configuration and exact Cognito callback/logout URLs. Astro's trusted proxy hostname and the built-runtime checks use that same value. An isolated test deployment needs its own narrowly scoped compute role and exact allowed URLs; remove that temporary configuration when the deployment is retired.

Local/CI fixture builds use explicit synthetic values for the origin, Cognito, account, profile-table and photo-bucket variables, as shown in the workflow, without contacting Cognito or sending emails. The selected `CATALOG_FIXTURE` replaces `CATALOG_TABLE`; do not set both. `npm test` exercises OIDC validation using signed test tokens and simulated transport. Full login/email/reset verification requires the deployed origin and real controlled mailboxes. The built-runtime check starts the packaged server and verifies private account responses, proxy-aware logout, real 404 behavior and that the editor/admin/statistics pages are not prerendered. Statistics fixture builds need no Google credential and never contact Data API.

The reset Lambda's log group is `/aws/lambda/donde-aprendo-aws-password-reset`. If recovery reports a trigger failure, inspect that invocation and the account's durable reset boundary; Cognito password changes and the private table are not one transaction. Never log passwords, codes, raw cookies or full user records. Release verification must show that old sessions lose access after recovery and that another account remains unaffected.

## Submission API deployment

The API uses `infra/submissions.yaml`, a Node.js 24 Lambda, and the existing catalog table. Build its zip from the checked-out Git revision:

```sh
npm run package:submission
aws sts get-caller-identity
aws cloudformation describe-stacks --region us-east-1 --stack-name donde-aprendo-aws-directory --query 'Stacks[0].Outputs'
```

Read `DeploymentArtifactsBucket` from the stack outputs and `sha256` from `build/submission.json`. Upload the zip under a key containing that hash, then deploy the submission stack with that exact key:

```sh
aws s3 cp build/submission.zip s3://ARTIFACT_BUCKET/submission/SHA256.zip --region us-east-1
aws cloudformation deploy \
  --region us-east-1 \
  --stack-name donde-aprendo-aws-submissions \
  --template-file infra/submissions.yaml \
  --capabilities CAPABILITY_IAM \
  --parameter-overrides CatalogTableName=donde-aprendo-aws-catalog ArtifactBucket=ARTIFACT_BUCKET ArtifactKey=submission/SHA256.zip
aws cloudformation describe-stacks --region us-east-1 --stack-name donde-aprendo-aws-submissions --query 'Stacks[0].Outputs'
```

The `SubmissionEndpoint` output is the value for Amplify's `PUBLIC_SUBMISSION_API_URL`. Do not publish the site with a missing endpoint. On later Lambda code updates, package and upload the new zip under its new hash and redeploy the stack with the new `ArtifactKey`.

The contribution form confirms success only after receiving a valid `201` with `ok`, `code`, the stored `id`, and `submittedAt`. The receipt excludes contact details and identifies the version submitted. A `400 invalid_request` can include optional `fieldErrors` with known field and reason pairs. Older clients can keep using the status and code. Headers and body share a twelve-second deadline. Definitive rejection headers support a general message when the optional body cannot be read. Uncertain results keep the draft and require a deliberate new submission.

The catalog resource and its literal-URL reservation commit in one transaction. The writer checks any existing reservation and the current URLs of its members before reporting a duplicate. A bounded fresh read can resolve a concurrent URL move. A lost write acknowledgement yields a storage error and leaves the outcome unconfirmed. The writer can retry after a definite conditional conflict, with one SDK attempt per request.

The submission and Meetup roles retain full reads for their own catalog keys. Their separate legacy-reference grant requires a projected `GetItem` and permits only `id`, `recordType`, `url` and `registrationUrl`. Verify this policy on isolated rows by exercising the writer's normal projected read, checking that unprojected and other-field reads of a foreign key are denied, and confirming the owned-key write still works.

## Initial catalog import

The import command accepts the original TSV path and creates each current entry with `published=true`. It uses conditional creation so rerunning it does not overwrite subsequent edits or republish an entry that has been hidden. The TSV is a one-time migration input, not another editable production catalog.

Use `npm run import:catalog -- --help` for arguments and a dry run before writing. The command checks the AWS account before writes. Preserve the source file locally; do not commit future private submission exports.

## Automatic catalog publication

The publication stack uses an hourly EventBridge rule and a Node.js 24 Lambda. Every static site build reads one shared public catalog snapshot, captures its event reference time when the read resolves, and emits `/catalog-publication.json` with only version `1` and the snapshot's SHA-256 hash. `customHttp.yml` sets `Cache-Control: no-store, max-age=0` for that exact path. The Lambda reads the configured production URL `https://dondeaprendoaws.com/catalog-publication.json` and compares its hash with the current public projection. Pending submissions and private contact edits do not trigger builds. The reserved `__system#publication` item tracks the short conditional lease, pending Amplify job ID, and last failure; old `publishedHash` and `pendingHash` fields are ignored and removed on the next pending-job transition. A modeled GetJob not-found/404 is only candidate absence: a valid listing from the same configured branch must omit the exact pending ID. The checker then conditionally retires that receipt under its current, unexpired lease, records `NOT_FOUND` without claiming success, and continues through the active-build and strict served-manifest checks. Uncertain, malformed or contradictory provider evidence preserves the receipt; changed pending identity or lease stops the attempt. The corroborating listing is reused, and only the served manifest authorizes unchanged versus one replacement build. The Lambda waits for pending and other active builds, and an unsuccessful job or invalid manifest raises a Lambda error and CloudWatch alarm. The alarm sends email through SNS when an alert address is configured and its subscription is confirmed.

Package the Lambda from the checked-out revision and upload it to the directory stack's private artifacts bucket under its content hash:

```sh
npm run package:publication
aws sts get-caller-identity
aws s3 cp build/publication.zip s3://ARTIFACT_BUCKET/publication/SHA256.zip --region us-east-1
```

Read `DeploymentArtifactsBucket` from the directory stack and `sha256` from `build/publication.json`. Deploy `infra/publication.yaml` as stack `donde-aprendo-aws-publication` with parameters `CatalogTableName=donde-aprendo-aws-catalog`, `AmplifyAppId=d33kh9d3cyassq`, `ArtifactBucket=ARTIFACT_BUCKET`, `ArtifactKey=publication/SHA256.zip`, and `AlertEmail=ADDRESS` when an address is known. Review a CloudFormation change set before applying future updates. The recipient must confirm the SNS subscription email. Keep the rule, function, and alarm together in this stack; the original catalog table is not replaced.

For this protocol's first deployment, publish the site build containing both the manifest and `customHttp.yml` first. Verify the production URL returns HTTP 200, exactly the supported JSON fields, a valid hash, and `Cache-Control: no-store, max-age=0`; then deploy the publication Lambda. Its `PUBLICATION_MANIFEST_URL` is set in `infra/publication.yaml`, so the stack needs no additional parameter or write permission. This order lets the new checker observe the deployed proof immediately.

The scheduler checks hourly, so an approved change normally reaches the site within about an hour plus the Amplify build. It also republishes after a public event's end instant; the browser immediately updates the agenda state and hides it only when Incluir eventos finalizados is unchecked. Homepage/search remain limited to upcoming/in-progress events while the static snapshot catches up. At its next invocation, the Lambda compares the current catalog with the file actually served, including after a Git push or manual build, and starts no build when they already match. A fetch or manifest validation failure raises the alarm without guessing or starting repeated builds. A read during deployment propagation can see the previous file and leave correction to a later check; atomic visibility across all hosting edges is not guaranteed. Build failures leave the previous site available. Inspect the Amplify job and CloudWatch log group `/aws/lambda/donde-aprendo-aws-publication` when the alarm fires. `npm run publish` remains a manual immediate-build command; the checker observes its resulting site snapshot on the next invocation.

## Moderate catalog changes

New submissions start unpublished and remain outside the public directory until reviewed. Use `/cuenta/administracion/` with an administrator account to classify each resource (`kind`, compatible `format`, up to three `topics`, and the legacy `category` field), approve or revoke its directory approval, or hide and restore it. The same classification controls are used by public suggestions and creator links. Creator classification is optional and remains editable only for authorized pending resources; approved or revoked classification belongs to Administration. Events use their own fields and reject ordinary-resource taxonomy edits. Approval requires a valid classification. Approving sets `published=true` and clears `approvalRevoked`; revoking sets `published=false` and records `approvalRevoked=true`. Hiding is a separate action that excludes the resource from public output while retaining its approval state. Do not moderate by editing these flags directly in DynamoDB. Contributor `submitterName` and `submitterEmail` remain private in the catalog and must never be copied into public fields or Git.

Creator documents and private reads request contract `3`. Unversioned and version `2` GETs retain their earlier projection so an open tab can reconcile an already-confirmed write; obsolete writes are rejected without effects. Receipts and persisted creator aggregates remain schema `2`. This release changes shared taxonomy interpretation, so deploy the matching submission and publication packages alongside Amplify using the hashed artifacts described above. It needs no row migration or IAM change.

The hourly Lambda publishes approved changes automatically. To request an immediate build instead, run:

```sh
npm run publish
```

This starts a **fresh build from Git**, reads the current table, and waits for its deployment. It does not redeploy an old artifact. Changes are visible only after the job succeeds; if a build fails, the previous deployed site remains available. The command prints the job ID so an interrupted wait can be resumed by inspecting that job in Amplify before starting another.

Git pushes to the connected branch also rebuild the site. There is no immediate DynamoDB change trigger or synchronization of resource records into Git.

The API conditionally creates one record per exact submitted URL. A stable ID identifies the catalog resource, while a separate internal reservation tracks its current exact URL. URL changes must go through an authorized transactional editor that updates the resource and its reservation atomically; do not edit `url` or `registrationUrl` directly in DynamoDB. Existing reservation collisions need manual review and are never merged automatically. Contributor contact values remain private in DynamoDB and must not be copied into public fields or Git.

The report links on resource and event cards open an email draft to `contact@dondeaprendoaws.com` with public context. The visitor must send it. The reference is the complete resource ID represented as a JSON string; JSON-decode that value before looking up the exact DynamoDB key. Correct the authoritative record and let the hourly publication check rebuild the site. The generic footer report link asks the sender to include the affected page. For an article report, edit the article in Git and deploy it through the normal branch workflow.

## Event agenda editing

Create a hand-curated event with a stable, unique `id`, `recordType=event`, `version=1`, `title`, `description`, `startsAt`, `endsAt`, `timeZone`, `organizer`, `mode`, and `registrationUrl`. Use full ISO timestamps with explicit UTC offsets, an IANA zone such as `America/Asuncion` for display, and ensure `endsAt` is after `startsAt`. Use `mode=online`, `in-person`, or `hybrid`; add `place` for a physical or hybrid event. Set `country` when the organizer's country is known. Start it with `published=false`. The event row and its current-URL reservation must be created together in one conditional DynamoDB `TransactWriteItems` operation: the reservation key is `__url#<sha256 of the exact registrationUrl>`, with `recordType=urlReservation`, `url` equal to that exact URL, `status=reserved`, `resourceId` equal to the event ID, and `version=1`. Do not use an isolated console `PutItem` for either row. There is no standalone event-creation CLI; use a reviewed checked writer or operation based on the existing transactional catalog writers. For a later registration URL change, update the event and transfer its URL reservation atomically through an authorized transactional editor. Only public event fields are projected into the site. To connect a new recording, create or edit a published **Aprender** record with `kind=content`, `format=Video` (or its actual format), and `eventId` equal to the event's ID. The recording stays in Aprender when the event ends. Use `/cuenta/administracion/` to approve, revoke, hide, or restore the event; the public form is for resource submissions.

### Spanish-language Latin American Meetup groups and events

`data/meetup-communities.json` is the reviewed snapshot of 88 AWS User Groups and 145 AWS Student Builder Groups from Spanish-speaking Latin America and the Caribbean as of 2026-09-28. `docs/meetup-user-groups-audit.csv` records the inclusion decision for each of the 429 User Groups in the supplied global directory. Brazilian groups and the English-language Jamaica group are excluded. Meetup classifies the Puerto Rico groups as US; the snapshot assigns them `PR`. The Macul campus group is classified as Mexico by Meetup but located in Santiago; the snapshot assigns it `CL`. Review additions individually for language before changing this file. `npm run import:meetup-communities -- --dry-run` validates all records; the real import verifies AWS account `719535286359` and conditionally creates approved DynamoDB records without overwriting existing IDs. Removing a group from this seed does not remove an imported item: revoke its approval in `/cuenta/administracion/` as well.

`donde-aprendo-aws-meetup-events` reads the published `meetup-<group-id>` records every hour and excludes groups in Brazil or Jamaica. It uses the verified private `meetupSourceUrl` on each group to read its iCalendar feed and fetch structured metadata for the unsuppressed, non-cancelled events listed there. Public URL edits preserve the original enrollment. A missing or invalid locator is reported for that group and preserves its events. Future Scheduled/Rescheduled events create or update `meetup-event-<event-id>` records with `published=true` when mapped fields change. Existing events keep their publication flag when they finish or disappear after their end time. A Scheduled/Rescheduled page whose end is past can refresh an existing record's facts, but its update omits `published`; a past event without a record is not imported. Repeating unchanged syncs does not write again. This also catches page edits whose feed `LAST-MODIFIED` did not change. The sync stores the approved `communityId` and, for physical events, `city` only when Meetup supplies `addressLocality`.

The Lambda uses one monotonic budget from its native context, including account and catalog reads. It runs at most eight read-only Meetup requests at once, alternates ready feed and page requests, and shares ready page work among groups. The coordinator alone maps and writes, so a valid upsert or owned cancellation can be committed while an unrelated request is still running. The final guarded absence pass requires valid shared scans and no invocation cutoff. An incomplete owner keeps its records. A different complete owner can still prove absence, and every valid feed contributes its observed IDs even if a detail page fails. New request admission stops by the 140-second work cutoff of the 180-second invocation, and each HTTP request is capped at 20 seconds and 2 MB. On a controlled stop, known changes trigger one publication-checker invocation before the handler drains outstanding reads. The handler reports unfinished work as failure and ignores later results; a run with no changes sends no notification. The non-dry-run CLI uses the same inventory and writers without a whole-invocation Lambda deadline or direct publication call; each of its HTTP requests remains bounded. The standard-library transport does not promise graceful cancellation of pathological DNS or operating-system stalls.

An explicit cancellation in the feed or page, another known valid nonpublishable page status, a future event's disappearance from a healthy feed, or removal of its organizing group from approved sync sources unpublishes the event. Cancellation and source removal apply to past events too. A complete feed containing only explicit cancellations does not need a timezone because those entries are retracted by identity without fetching or mapping their pages; scheduled entries still require a valid feed timezone. A missing, malformed or unknown page status is a source failure, not a cancellation. Publishable pages also require a string name that remains nonempty after trimming; an invalid name preserves the prior record and reports a source error before writing. Feed/page errors preserve the existing safeguards and raise an error for the CloudWatch alarm; healthy sources can still update. Existing hand-curated event records are never edited. To suppress a synced event editorially, revoke its approval in `/cuenta/administracion/`; this sets `published=false` and `approvalRevoked=true`, which the sync preserves and respects on later runs. Reapproving it in the admin page clears that override. `autoSync=false` is a separate source-update control, not a required moderation step. Active-owner absence requires a valid stored end with an explicit offset. Sync reports an invalid end and preserves the affected event. The retraction write checks the observed end to protect a concurrent reschedule. Malformed calendars provide no absence evidence. The HTTP client checks the allowed Meetup destination before opening the first request or a redirect. When multiple groups report a new ID, the first valid completed page attempts its conditional create; after creation, the row's source remains its owner. A foreign source cannot update or cancel it. The union of valid feed IDs also protects existing rows from a final absence pass.

Retention starts with this policy; previously hidden past records are not automatically restored because their flags do not distinguish expiry from cancellation or other removal. The sync does not revisit every historical page absent from its feed, so later corrections/cancellations there require a catalog edit or a newly observed source entry. All public agendas include published ended events by default, with a session-local Incluir eventos finalizados checkbox. Reloading or opening a link checks it again; its value is not saved in URL/history/storage. Homepage and search still select upcoming/in-progress events. The agenda groups occurrences by canonical registration URL plus start instant (with the compatible title/venue fallback), keeps co-hosts and chooses a matching member for the current filters. Its count/summary use the complete selection before the twelve-card pagination. Every agenda has Semana/Mes and previous/next arrows, opening on the current Monday–Sunday week. The selected IANA zone defines calendar periods, primary dates/hours and the next-event summary; Más filtros allows changing it, and organizer times remain a separate reference. Events are included by duration overlap, so a multi-day event can appear in consecutive periods. Primary and organizer schedules show the end date when it differs from the start date in that zone. URL fields view/date/tz preserve a concrete period and zone, while legacy from/to links normalize to the week of their first valid date. Switching views keeps the reference date; month navigation clamps to the last valid day when necessary. Supported reference dates span Gregorian years 0001 through 9999. The arrow that would leave that range is disabled. History restores period/zone/filters without restoring checkbox state, and clearing filters keeps period/zone. An empty period does not clear valid filters or jump elsewhere. Links between agendas carry period/zone and explicit attendance/location/community filters; destination country or mode is an editable default. Explicit empty query fields can clear those defaults. Without JavaScript, every public route event remains in the HTML with its original links and organizer schedule; the notice explains that interactive period selection requires JavaScript. Past cards use Ver evento and integrate their recording link instead of a separate archive. Published recordings remain in Aprender. Every public event ID has its own .ics download, including past and co-host IDs; each file preserves the row's own UID/dates/URL. The download is not a subscription. Fragment links reveal past/co-host cards and release incompatible filters, opening their start period in the selected zone when necessary and using the global agenda when a route default is incompatible. Groups from Spanish-speaking Latin American countries remain on automatic sync even if an occasional event is in English; those exceptions are accepted editorially.

Attendance filters use physical location: Solo online includes online and hybrid remote access globally; Solo presencial includes physical and hybrid local access; Presencial + online combines both without duplicating hybrids. Country and city stay selected but disabled in Solo online. City identity ignores accents, case and repeated whitespace within the same country; equivalent options appear once and legacy city spellings resolve to that option without editing catalog facts. Community is an exact independent published ID. The three primary controls appear on every agenda, with community and zone in Más filtros. Every route carries the full public catalog; its static selection follows editable country/mode defaults, and the browser applies the requested week/month. A query overriding a default uses neutral visible heading/intro/title. Canonical/social metadata stay route-based, without promising filtered previews.

Strong registration identity keeps query parameters except the catalog's attribution keys `source` and `ref`; keys such as `id`, their values and order remain significant. This prevents distinct query-based registrations from being collapsed while preserving the independent title/start/venue grouping of co-hosts. Original URLs remain unchanged in cards, copied text and calendar downloads.

Compartir opens one native dropdown on every agenda. X and LinkedIn receive prepared, editable posts through native links; Copiar immediately writes the complete selection as plain text, with WhatsApp-style emphasis, full titles, original registration URLs, dates/hours in the selected zone, participation and ended labels, including occurrences beyond the twelve visible cards. LinkedIn lists every selected occurrence while its final body fits 3,000 UTF-16 units; above that it replaces the entire list with an explicit total and a link to the complete agenda. X uses the period, count, attendance/location context and agenda link, measured with twitter-text against 280 weighted characters including the trailing space observed in its editor. Only the city may be visibly abbreviated by grapheme; its exact value remains in the URL and in LinkedIn/Copiar. Each available native link sends the complete body and final agenda link through a single `text` parameter. A formatting failure removes that channel’s action for the current selection. Agenda navigation and the other available channels continue. LinkedIn text prefilling was observed in an authenticated web editor but has no public parameter contract found; fresh-login continuation and native mobile apps are not certified. Sharing builds a global `/eventos/` URL with concrete period/zone and effective attendance/location/community filters, dropping fragments, tracking and checkbox state. A recipient opens with ended events included, even if the sender excluded them, and later catalog changes can alter the selection. Copy reports success only after the browser confirms the write; a failure permits retry. The visitor confirms posting in the social network; previews retain the static global route metadata. The formatter imports the published but package-internal `dist/parseTweet.js` entry of pinned twitter-text 3.1.0 to avoid bundling unused exports; dependency upgrades need to preserve the Node and Astro import compatibility covered by the formatter tests and build.

Event `country` remains organizer country; optional `venueCountry` is the explicit physical country (two uppercase ASCII letters, independent of the organizer-country enum). Event `city` is explicit physical city; communities may expose a reviewed optional city. Effective location falls back to the organizer, borrowing a community city only when its country is compatible. Online events have no physical location. The derived fallback is not copied to DynamoDB, inferred from group names or labeled separately in the UI. Physical destinations follow the venue where a national route exists; remote events and unsupported venue routes use `/eventos/`. All three scan allowlists must admit venueCountry, and the publication package must include its public projection so edits affect the existing build fingerprint.

The Meetup writer checks the event fields it will store, including venue text and the time range after timestamps are serialized. An inconsistent reservation or uncertain event write is reported for the affected source and withholds its absence-based retractions. Other sources can still complete independently verified work. Only acknowledged changes count toward the publication trigger. Shared provider failures retain the run-level safeguards.

Package with `npm run package:meetup-events`, upload `dist/meetup-events.zip` to the private deployment artifacts bucket under a content-hashed key, and deploy `infra/meetup-events.yaml` as stack `donde-aprendo-aws-meetup-events`. Parameters are `CatalogTableName`, `ArtifactBucket`, `ArtifactKey`, `PublicationFunctionName=donde-aprendo-aws-publication`, and the existing publication `FailureTopicArn`. Confirm the CloudFormation change set before applying it. The sync Lambda invokes the publication checker after actual catalog changes; the original hourly publication check still handles manual approvals. Run `python3 scripts/import-meetup-events.py --dry-run` to audit the source file without AWS writes; the file-based dry run still requires at least one group. A non-dry-run manual sync reads approved sources from DynamoDB. A complete empty inventory is processed through the existing guarded source-removal path; failed or malformed inventory and event scans do not authorize removal.

The source locator is private and its backfill uses the existing catalog item. Prepare a restricted JSON file with reviewed `groups` entries containing the numeric-string source `id` and canonical `url`. For a changed public destination, include its exact observed `publicUrl` after verifying the prior association by ID. For a verified upstream rename, include a `renames` entry with `id`, current `fromUrl`, `fromVersion`, and new `url`. Use `node scripts/backfill-meetup-source-locators.mjs plan <reviewed.json> --table <table>` to prepare the read-only report. Resolve every blocked source before applying. Use `node scripts/backfill-meetup-source-locators.mjs apply <plan.json>` to apply the reviewed report. A stale row needs a fresh observation. A rename target must be free in the observed catalog, including locators retained by inactive sources. If another verified rename frees it, apply that change and prepare a fresh plan before reusing the locator. The command edits the private locator and resource version and preserves public URLs, reservations, and approval.

For the transition, use the locator-aware group importer for new inserts, hold the hourly rule, coordinate database-backed CLI use, and let admitted invocations finish. Backfill and strongly reread existing source membership and locators. Install the exact Lambda ZIP and scoped policy with the rule held. Verify both and the source coverage before restoring the normal schedule. Keep the reader locator-aware on rollback, or leave sync held while correcting the release. The source-file dry run remains available separately. Review CloudWatch for eligible source, feed and detail counts, unfinished source IDs and repeated work cutoff before changing scheduling limits.

When a new public event field is added, update the DynamoDB scan allowlists in the directory and publication stacks before a site build reads it. Deploy the Meetup role and Lambda artifact together, then run one sync to populate newly supported fields on existing events. Package and deploy the updated publication Lambda too, so its public-data hash includes the new field and the hourly check rebuilds after later edits. Confirm the build and publication Lambdas can scan the table before relying on the hourly schedule.

## Verification

GitHub Actions runs `npm run check`, `npm test`, the Chromium browser acceptance suite, the Meetup sync unit tests, all three Lambda packaging commands, a packaged submission-handler smoke call against a local DynamoDB stub, and an explicitly selected fixture build. Browser failures retain Playwright's report, traces and screenshots as a seven-day artifact. Amplify runs the site checks and builds from the live table. A successful fixture build does not prove that AWS access or live catalog publication works; verify the deployed directory, form, and database-change → fresh-build behavior as part of delivery.

See [directory behavior](docs/intent/directory.md), [creator page behavior](docs/intent/creator-pages.md), [account behavior](docs/intent/accounts.md), and [blog behavior](docs/intent/blog.md) for the content and publication rules.

See [site identity](docs/intent/identity.md) for the shared brand, visual system and owned Spanish voice.

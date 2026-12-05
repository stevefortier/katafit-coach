# Kata.fit Coach — standalone pilot

Member chat research can use several minutes across bounded calls. The earlier of the granted lease and request expiry always wins; shorter configured budgets remain effective. With a backend that offers them, the worker prepares its own greeting for a bare hello, reports real model steps to the member's chat, and abandons a question the moment the member stops it. See [member chat status, Stop and greeting](docs/protocol.md#member-chat-status-stop-and-greeting).

A local Node service with a browser studio for your Kata.fit connection, an explicit model provider, and saved coaching persona configs. No Hermes or OpenClaw dependency. One installation, one credential-authorized personal or Dojo scope. The background worker has no shell/filesystem tools or proactive scheduler. Native Operator Pi has an isolated ephemeral workspace and backend-authorized capabilities, never host access.

**Single-user pilot, not production-certified.** Negotiated v2 adds request-scoped read tools and opt-in original-image input; v1 remains text-only. Packed v2 proof uses real Pi, final-backend MCP and disposable MongoDB with synthetic users/storage. Bounded request-local media handles now avoid copying long backend references. The full-five-grant deterministic four-turn proof and one authorized live vision attempt both pass without increasing budgets or narrowing consent: the live model retrieved the original image and identified its color, with exact canonical reply persistence. Earlier failed runs remain documented. Independent review of this runtime delta is still required; PR #2 remains draft. No customer data or production Kata.fit credentials were used. See [request data access and proof](docs/request-data-access.md) and [bounded live results and limits](docs/evidence/data-final-integration.md).

The Coach's product and system design, shared with the Kata.fit backend, is in [regimen `docs/coach-design.md`](https://github.com/stevefortier/regimen/blob/main/docs/coach-design.md).

## Install on Linux (one line)

For the current user, with no admin rights and nothing to install first:

```sh
curl -fsSL https://raw.githubusercontent.com/stevefortier/katafit-coach/main/install.sh | sh
```

The installer downloads the latest release's self-contained archive (Node and
Coach) for x64 or arm64 Linux. It checks the archive against the digest GitHub
publishes for it, and verifies its build attestation before installing. It
then:

- installs it into `~/.local/share/katafit-coach`, with the `katafit-coach`
  command in `~/.local/bin`;
- keeps Coach's data in `~/.katafit-coach`;
- starts Coach as a systemd user service. If lingering is allowed, it runs at
  boot; otherwise at login, and the installer prints the one `sudo` command
  that makes it start at boot. Without systemd it uses cron `@reboot`.

A new installation runs Pi without Docker ([workspace mode](docs/workspace-sandbox.md)).
Rerunning the installer updates the runtime and keeps your data and settings.
Coach upgrades itself from Studio afterwards. At the end, the installer prints
Studio's address. Studio listens on `127.0.0.1` only; from another machine,
use an SSH tunnel.

## Install on Windows (one line)

In PowerShell, as your ordinary Windows user:

```powershell
& ([scriptblock]::Create((Invoke-WebRequest -UseBasicParsing https://raw.githubusercontent.com/stevefortier/katafit-coach/main/install.ps1).Content))
```

The x64 installer includes Node and Coach; no admin rights or Docker are needed.
It checks the release digest and build attestation, installs into
`%LOCALAPPDATA%\katafit-coach`, and keeps data in `%USERPROFILE%\.katafit-coach`.
It protects both folders with per-user access lists, starts Studio, and prints
its local address. Coach starts at login through a scheduled task, or the user's
Startup folder if task registration is restricted. Open a new terminal to use
`katafit-coach status`, `open`, or `stop`. Rerunning the installer keeps your
data and settings. Subsequent upgrades run from Studio.

The one-line command becomes available after this change is merged and a release
containing Windows support is published. See [Coach on Windows](docs/windows.md).

## Install from this repository

Requires **Node 26.10+ (major 26 only)**. Linux and Windows are tested platforms;
macOS can run the source in legacy mode. For Windows, use the installer above
for a managed installation. See [supported Node and CI qualification policy](docs/ci.md)
for the latest-patch policy and parallel gates.

```sh
git clone https://github.com/stevefortier/katafit-coach.git
cd katafit-coach
git checkout <reviewed-commit>
npm ci --ignore-scripts
npm test
npm run build
npm pack
npm install -g ./katafit-coach-0.1.0.tgz
katafit-coach start
katafit-coach open
```

The package is not published on npm; use the produced tarball from the reviewed commit. `start` starts the studio in the background and automatically starts a configured worker on every new application/service launch, including after reboot. A previous **Stop** pauses only the current application lifetime; it is not saved as a disable setting. An unconfigured installation remains available for setup. Failed startup exposes a fixed actionable error in Worker/Diagnostics and does not repeatedly restart; correct Settings, then Run or relaunch. `open` launches your local browser with a fragment-only admin credential, immediately removed from browser history by the page. It is not written to logs or sent in the URL to the server. On headless hosts, use a private SSH tunnel and the protected installation's `secrets.json` `admin` value in the login form. Never expose or reverse-proxy the studio publicly.

1. Create a connection credential in Kata.fit's external Coach settings for the intended identity/scope. Paste it in the studio. No MCP configuration is exposed to users.
2. Open **Settings → Models** and register a named OpenAI-compatible provider, its base URL and private API key. Add supported models with their **exact model IDs**, display names and vision capability. Select **Use after Save**, then **Save**. Later, choose any registered model and save without re-entering its endpoint or key. No model discovery, native arbitrary-provider protocols, silent provider fallback, or account/subscription OAuth support. The current Pi OpenAI transport requires an API key. Unauthenticated LM Studio is not supported yet; do not invent a dummy key.
3. Test the saved Kata.fit connection. This verifies credential acceptance, **not inference or a persisted reply**.
4. Under **Coach Settings → Persona**, choose a built-in Kata.fit persona or create/duplicate a custom one (name, voice, principles, examples, boundaries, verbosity, initiative, advanced Markdown), save it, then **Use this persona**. Preview uses the saved active persona. Preview calls the saved provider with the same system-instruction assembly as the worker, including freshly fetched backend instructions. If those instructions are unavailable/invalid, preview fails without inference. It never writes to Kata.fit and uses your sample question rather than canonical request context. The displayed instructions are a snapshot, not a guarantee about future backend changes.
5. A configured worker starts automatically on every new application launch. For initial setup in an already-open unconfigured Studio, or after Stop in this lifetime, click **Run Coach** (or relaunch). Ask a text question in Kata.fit. The worker claims it, reads server-authorized context, infers, publishes, then reads the request's completed state back. Ask a follow-up to exercise canonical history. Inspect the reply in Kata.fit for end-to-end acceptance.

Stop the worker **before** changing Kata.fit, Models or Persona settings. Kata.fit holds the origin/token/connection test separately from Models. Tab changes preserve drafts; the shared **Save** applies Kata.fit, Models and Model drafts. Persona actions save on their own and never commit those drafts. Browsing or editing the registry never contacts a provider, and the active badge continues to show the saved choice until Save succeeds. Old `/settings?section=connection` links still open Kata.fit.

Blank model API-key fields retain the saved key only for the same provider identity and base URL. Changing a keyed endpoint requires re-entering the intended key or selecting **Remove saved key**; a key is never silently carried to another endpoint. Removing the active provider/model requires selecting a replacement in the same save. Remove saved key removes that provider's current credential binding after Save, but does not revoke the key at its issuer; the previous revision's private key may remain available for legacy rollback. Secrets are never returned to the UI or included in export. See [registry API, migration and recovery](docs/model-providers.md).

Credential replacement is rejected if its value occurs in the new, current or previous configuration, or any saved persona config or retained legacy persona history. Saving clean fields does not erase history. If a credential has been pasted into persona text, revoke it and generate a fresh replacement that is absent from all retained settings. Unsafe legacy storage also fails closed on load and export; stop the service and recover a known-good protected backup rather than exporting unsafe configuration. Never paste real credentials into persona fields.

Clear-generation/anchor completion fencing remains backend-owned. v2 reads require technical credential scopes plus server-side data authority: existing Dojo Chief sharing for chief-managed dojo Coaches, or requester grants for personal credentials. A persona cannot grant access. Enable original-image input only for a known vision-capable provider. Preview has no claimed-request authority and exposes no data tools. Renewable leases remain unsupported. See the v2 contract and limitations below; earlier text-only receipts do not certify this expansion or its deployment.

## Coach and Settings

Studio opens on **Dojo**; the primary navigation is **Dojo**, **Activity**, **Server Settings** and **Coach Settings**, in that order. Server Settings contains **Kata.fit**, **Models**, **Updates**; Coach Settings contains **Persona**, **Preview**, **Skills**, **Memories**, **Worker**. Each group remembers its last section during navigation, and Arrow/Home/End keys stay within that group. Each page has a shareable path (`/dashboard`, `/diagnostics`, `/settings?section=…`) that reload and browser Back/Forward restore after unlock. Coach is a global pane opened from the header launcher named after the saved persona. On desktop it docks to the right and the page shrinks beside it; drag or use the arrow keys, Home and End on its divider to resize. **Expand** fills the workspace and **Restore** returns to the same page and scroll position; **Collapse** only hides the pane. Below 900px Coach opens full screen with a **Back to** control for the current page. Old `/chat/operator` and `/chat/member/<member_ref>` links open Coach expanded over Dojo (or the page already shown) without member reads. **Operator is native Pi only**, isolated in Docker with an ephemeral workspace and no host fallback. The first open after unlock attaches to the existing live Pi runtime or starts one; unlocking alone starts nothing. One terminal persists across navigation, collapse, expansion and viewport changes, and a collapsed launcher shows a subtle mark when new output arrives. A collapsed pane never reconnects on its own. A native Stop (Lock, or a confirmed settings change that closes the session) is never undone automatically: reopen Coach or choose **Start new session**. There are no conversation-history controls. The saved Coach persona is its primary identity; the operator is its manager and boss, not a trainee. Pi resolves targets and uses backend-authorized tools. A lost response to a write is not retried automatically; manual retries require checking canonical backend state first. Pi can send check-in photos or `/workspace` files to an **Attachments from Pi** panel next to the terminal for preview, enlargement and download. See [Operator attachments](docs/operator-attachments.md). Old Operator chat APIs and history rendering are removed, but saved history/configuration files are preserved and not read by this live-only console. **Server Settings** and **Coach Settings** retain the shared editors and Save controls; diagnostics remain under **Activity**. See [native Operator and conversation isolation](docs/studio-conversations.md).

Read-only member tabs show both member messages and Coach replies as chronological threads. Messages **to and from Coach** are baseline current-leader-readable through dojo membership—not gated on all five category settings or a separate external-agent permission. Expand authorized activities for workout sets, meal ingredients/nutrition, supported details and original pictures. Raw details/images still follow per-category Dojo Chief sharing plus technical scopes; a visible conversation never unlocks a private activity. Current chief, membership, source and Clear checks remain enforced. Protect installation credentials as chief access. Browsing member tabs does not automatically add their content to operator AI context. Deploy the companion chief-command/activity-read backend and upgrade Studio separately; unsupported tools fail closed.

To make instructions lasting, save and select a custom persona config under **Coach Settings → Persona**. Ordinary Operator chat never silently changes global behavior. See [conversation isolation, sharing and rollout](docs/studio-conversations.md).

### Skills

**Settings → Skills** offers three enabled starter workflows: activity review, member progress, and plan changes. Purpose and triggers are metadata that guide Operator matching; they do not guarantee semantic auto-selection. Background typed tasks use the default skill mapping, while member requests use fixed keyword relevance rules. Editing trigger text does not change background routing. Enabled state and the selected skill's saved instructions still apply. Skills are guidance, not permission: backend authorization, audience boundaries and offered tool schemas remain authoritative.

The additive `day_closure` task uses the existing member-progress skill without changing that skill's stock version. Its mandatory evidence-bounded closeout rules remain fixed at runtime even if the skill is disabled or customized. Roll out and verify this client before enabling backend day-closeout capture for it: per-kind negotiation preserves older task kinds, old clients ignore the unknown kind, and externally routed day closeouts do not fall back to hosted generation. See [typed-task compatibility, snapshot limits, and rollout](docs/typed-generation-tasks.md#compatibility-and-rollout).

Save or Restore default applies only the selected skill; drafts for other skills stay in this browser tab. If another tab saves first, the server rejects your stale write. Choose **Refresh saved skills** to load the new revision without discarding drafts, compare **Review latest saved skill (not your draft)**, then deliberately choose **Save skill** if you still want to apply your draft. Refresh never retries a write. Drafts are not durable across page reloads or locking Studio.

Keep only reusable guidance in Skills, never member evidence or credentials. Saves and restores append immutable revisions. Credential changes are checked against current and historical skill text; restoring clean defaults does not erase a credential from history.

### Memories

**Settings → Memories** manages backend-owned Coach memories with search,
pagination, explicit audiences, protected corrections, sources, history, Archive
and Forget (which first shows how many related memories it affects). Worker and
native recall require current backend authority. Native
sessions that already saw a corrected or revoked memory are terminated; a fresh
session can use the current revision. Automatic extraction uses the configured
model and durable backend recovery, with no local prose fallback. See
[Coach long-term memory](docs/coach-long-term-memory.md).

### Persona configs

Selecting a built-in persona shows all eight fields read-only. Its complete canonical instructions appear under **Additional instructions (Markdown)**; empty separate fields say **Not separately specified**, rather than inventing values from the instructions. This display does not change the saved active persona or its prompt.

The Coach's active persona is a reference to one saved config. The six built-in configs (Kata.fit default, Supportive mentor, Demanding coach, Drill Sergeant, Science educator, Casual workout buddy) are exact, read-only copies of Kata.fit's hosted presets; **Duplicate** one to customize it. Drill Sergeant is the most intense: short, forceful commands with minimal pep talk, still bounded by medical/recovery safety and respect for the operator. All six presets are pinned to canonical Kata.fit commit `014e081353774390c4cd9155630b5eefd35c168f` (`personaSource.committedExtension`); historical recovered wording and newly authored safeguards have separate provenance. Custom configs have a unique name (1–100 characters, case-insensitive) and the eight persona fields; up to 16 can be saved. **Use this persona**, **Save persona changes**, **Duplicate** and confirmed **Delete** each save a new revision immediately through the same apply/restart transition as Save, without committing unsaved Kata.fit, Models or Model drafts. An unsaved persona draft stays bound to the config it was edited for: it survives tab changes, the shared Save and a failed persona-list load (**Retry loading personas**), and is never moved to another config. If that config was deleted elsewhere, the draft stays until you **Save as new persona** or **Discard draft**. Locking the Studio clears it. The active config cannot be deleted. The header launcher shows the active config's coach name.

On upgrade, a customized legacy persona becomes the active custom config; the stock persona maps to **Kata.fit default**. Persona revision history and Restore are retired: their routes return 404, but existing protected history files are kept, not rewritten, and still screened for credentials. `config.json` also carries a read-only eight-field `persona` view for older releases. If an older release saves, only that view survives; on re-upgrade it maps back to a matching builtin or becomes one migrated custom config, and other custom configs are lost unless restored from a backup. Root configuration stays below 3 MiB (`CONFIG_TOO_LARGE`). Back up the entire protected Coach home.

## Studio source updates

After one bootstrap install of this updater-capable build, managed **Linux** installs can check and upgrade from **05 Source updates** in Studio. It checks only `stevefortier/katafit-coach` `main`, shows exact Git revisions (not npm `0.1.0`), and requires explicit confirmation of the displayed SHA. Pause the worker and finish preview first. The stable launcher stages pinned source/lockfile dependencies, probes an isolated runtime, replaces its child on the same port, and rolls back startup failure. Config, credentials and user data remain in the existing home; the worker stays stopped. macOS keeps legacy Studio serving but does not apply source upgrades.

Source changes execute trusted repository code on your machine. This is not an npm update, an arbitrary URL installer, or a promise that immutable containers can rewrite themselves. See [source upgrades, bootstrap, safety limits and recovery](docs/source-updates.md) and the [managed nonroot Docker recipe](docs/docker.md).

Successful Studio login now keeps the admin key in per-origin **sessionStorage** so this tab can reload after upgrades. Once an upgrade is installed, every open Studio page shows a floating **Studio update ready** notice; **Refresh** loads the new version (unsaved edits block it until saved or reverted). **Lock studio** clears it without stopping the service/worker. Lock and close Studio on shared browsers; it is not stored in localStorage.

## Service commands

```sh
katafit-coach status  # authenticated health, no conversation or credentials
katafit-coach run     # enable request worker
katafit-coach pause   # cancel worker; keep studio open
katafit-coach stop    # cancel work and stop studio
katafit-coach serve   # foreground, suitable for a service supervisor
```

Default studio: `http://127.0.0.1:4317`. Data: `~/.katafit-coach` (directory 0700, files 0600). `KATAFIT_COACH_HOME` and `KATAFIT_COACH_PORT` override these. A lock prevents duplicate service ownership of the same installation. Start does not install a login/boot service; the documented installer provides that separately. Each new application/service launch automatically starts the configured worker, regardless of an earlier Stop. Stop remains effective until Run or a new application launch. A laptop asleep/offline means an offline Coach. The backend owns retries and request deadlines.

Local runtime does **not** mean local inference. Server-authorized context and opt-in original images go to your configured provider. Private-file storage is a documented server-secret mechanism, not an OS keychain or encryption-at-rest claim. Protect/back up the directory as credentials; persona export intentionally omits secrets.

## Private diagnostics and request budgets

Studio's **Diagnostics** tab shows request stages, byte/turn budgets and fixed actionable error hints. It retains and displays up to **5,000 entries**, including **Verbose** timing receipts for every Kata.fit backend call. Receipts identify the safe operation, outcome, elapsed milliseconds, HTTP status when available, response bytes and wire budget without recording backend request/response bodies or credentials. Failures remain visible under Warning/Error; existing deadlines and retries are unchanged. For invalid typed-task JSON/schema/semantics it also records the full rejected candidate and exact validation reason in protected local logs; these may contain private meal or health details, so review before copying/downloading/sharing. Credential-shaped and oversized outputs are not recorded. Logs are authenticated, bounded, private and retained across restart subject to byte-based file rotation in the data directory. Live polling pauses when the log view closes or the tab is hidden; Refresh, level filtering and JSON copy/download are available. The serialized provider input limit is now **1 MiB per turn / 24 MiB per request**, distinct from provider context windows. Image validation, access grants, turn/tool/output/time budgets and fenced publication remain intact. See [budgets, error codes, retention/privacy and secure headless/Docker access](docs/diagnostics.md).

## Development and proof

```sh
npm ci --ignore-scripts
npm test
npm run build
npm run format:check
npm run test:package
npm run test:updates-package # actual packed CLI upgrade/rollback; synthetic trusted Git
npm run test:updates-browser # source UI + synthetic GitHub; desktop/mobile evidence
npm run test:coach-browser # operator/member tabs; synthetic local inference/read fixtures
npx tsx scripts/preview-browser-smoke.ts # preview beside running/stopped Coach and native sessions
npm run test:browser   # requires /usr/bin/google-chrome, or CHROME_PATH
```

Tests exercise real Node HTTP, the actual embedded Pi agent, request fencing, canonical follow-up, ambiguous publication, cancellation and transport cleanup, authenticated origin-checked admin APIs, configuration revision/rollback, and actual CLI lifecycle. Browser proof uses actual UI + Pi + a **synthetic streaming provider**, not a pretend live model.

- [Pi spike and adapter decision](docs/pi-spike.md)
- [Architecture and security](docs/architecture.md)
- [Wire protocol and app changes needed](docs/protocol.md)
- [Verification and limitations](docs/verification.md)

![Local synthetic studio preview](docs/evidence/studio-desktop.png)

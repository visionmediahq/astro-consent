# @visionmediahq/astro-consent

Consent banner, click-to-load embeds and a consent script API for Vision Media's Astro sites.

- Swedish, themed by the site's own DaisyUI theme.
- Nothing from a registered third-party service (Google Maps, Google Analytics, Google Ads, Meta
  Pixel) loads before the visitor agrees, with or without JavaScript.
- No server: the visitor's choice is stored in their browser.
- Sites with no registered services show a short notice with an OK button instead of a consent prompt.

Requires Astro 6 or 7, Tailwind 4 and DaisyUI 5.

## Install

```json
"dependencies": {
  "@visionmediahq/astro-consent": "github:visionmediahq/astro-consent#semver:^1.0.0"
}
```

Run `npm install` on a machine with git, and **commit `package-lock.json`**. Coolify builds run in an
image without git: `npm ci` with a lockfile downloads the package as a tarball, while an install
without a lockfile fails.

## Wire a site

Five edits. (`ci/wire-starter.ts` in this repo applies them to an astro-starter checkout; it is a
repo tool and is not part of the installed package.)

1. `astro.config.ts`

   ```ts
   import consent from '@visionmediahq/astro-consent'

   export default defineConfig({
     integrations: [consent(), sitemap()],
   })
   ```

2. `src/styles/global.css`, after the Tailwind imports, so Tailwind generates the banner's classes:

   ```css
   @source "../../node_modules/@visionmediahq/astro-consent/src";
   ```

3. The layout, once per page, before the footer:

   ```astro
   ---
   import ConsentBanner from '@visionmediahq/astro-consent/components/ConsentBanner.astro'
   ---
   <ConsentBanner />
   ```

4. The footer (in the starter, the `VisionFooter` aside, which is always dark):

   ```astro
   ---
   import PrivacyLinks from '@visionmediahq/astro-consent/components/PrivacyLinks.astro'
   ---
   <PrivacyLinks class="text-white/70" />
   ```

5. `src/data/privacy.json`

   ```json
   { "services": ["google-maps"], "policy_url": "https://kund.se/integritet" }
   ```

## `src/data/privacy.json`

| Field | Required | Meaning |
|---|---|---|
| `services` | yes | Registry slugs the site uses: `google-maps`, `google-calendar`, `youtube` (ConsentEmbed), `elfsight` (ConsentWidget), `google-analytics`, `google-ads`, `meta-pixel`. An empty list gives notice mode. |
| `policy_url` | no | Absolute http(s) URL of the site's privacy policy. Without it there is no "Läs mer" / "Integritetspolicy" link, except on English pages where `policy_urls.en` still gives one. |
| `policy_urls` | no | `{ "en": "https://kund.se/en/privacy", "de": "https://kund.se/de/datenschutz", "nb": "https://kund.se/no/personvern" }`: the privacy policy page the English, German or Norwegian banner's "Read more" links to. Without it they link to `policy_url`. Only `en`, `de` and `nb` are accepted. |
| `log_endpoint` | no | Absolute https URL. When set, every choice is sent there with `navigator.sendBeacon`. Requires Astro's `site` to be set to the real domain. |

Unknown keys, unknown slugs and invalid URLs fail the build with a message naming the field.

## Languages

The banner, the embed and widget placeholders and the privacy links are Swedish by default and
also come in English, German and Norwegian (Bokmål). The four public components take `lang`: `<ConsentBanner lang="en" />`,
`<ConsentEmbed lang="en" … />`, `<ConsentWidget lang="en" … />`, `<PrivacyLinks lang="en" />`.
`EmbedPlaceholder` is internal and gets its language from `ConsentEmbed` and `ConsentWidget`.

`lang` resolves in this order: the prop when given (`en` and `en-GB` both give English, `de` and
`de-AT` German; `nb`, `nb-NO`, `no` and `nn` all give Norwegian Bokmål); else
`Astro.currentLocale` when it is a supported language, so a site with Astro's i18n needs no
wiring; else Swedish. An unsupported value such as `fr` gives Swedish and never breaks a page.
The banner container, the `PrivacyLinks` root and each embed or widget placeholder carry the
language of their text as `lang` whenever it can differ from the page's: `lang="en"` on English
text, `lang="nb"` on Norwegian text (also on a `no` or `nn` page, whose text is Bokmål), and `lang="sv"` on the Swedish fallback for an unsupported language, so a screen reader does
not read Swedish with a French voice. Swedish text on a Swedish page, or with no language given,
carries none. An embed's own box gets no `lang`: after consent it holds the provider's content.

The English "Read more" and privacy link go to `policy_urls.en` in `privacy.json`, the German ones
to `policy_urls.de`, the Norwegian ones to `policy_urls.nb` (the key is `nb`, never `no`), else to `policy_url`. A stored choice does not depend on language: a choice made on an English page holds
on a Swedish one, and `CONSENT_VERSION` is the same for both.

A site passes `lang` itself (layout to `ConsentBanner` and `PrivacyLinks`; English, German or Norwegian pages
to `ConsentEmbed` and `ConsentWidget`), or lets the rollout tool wire it: `wire` does on a site
with `/en`, `/de` or `/no` pages, and `run.ts lang` on a site whose banner is live (see "Rollout tool").

## Components

### `<ConsentBanner />`

Optional `lang` (see Languages). Hidden until the runtime decides to show it; never takes focus on its own.

### `<ConsentEmbed>`

```astro
---
import ConsentEmbed from '@visionmediahq/astro-consent/components/ConsentEmbed.astro'
---
<ConsentEmbed
  service="google-maps"
  src="https://www.google.com/maps/embed?pb=…"
  href="https://www.google.com/maps/search/?api=1&query=…"
  title="Karta till oss"
>
  <Fragment slot="placeholder"><p>Storgatan 1, 831 30 Östersund</p></Fragment>
</ConsentEmbed>
```

| Prop | Meaning |
|---|---|
| `service` | Registry slug. Must be listed in `privacy.json`, or the build fails — also when the component is imported under another name. |
| `src` | The embed URL, exactly as the provider gives it. Its host must be the service's (a `match` pattern in `src/services.ts`, e.g. `www.google.com/maps` or `maps.google.com`): otherwise the box shows "… kan inte visas." instead of the embed, loads nothing, and the build or server log says which page, service and host (#107). A URL from a CMS field that holds another site's address is caught here; the build-time scan cannot see it. |
| `href` | Optional link to open the content at the provider. Defaults to a link built from `src`: "Embed a map" URLs (`/maps/embed?pb=…`) become a Maps search for the place name in `pb`, or its coordinates when it has no name; classic `output=embed` URLs are de-embedded; Maps Embed API URLs (`/maps/embed/v1/…`) are rebuilt from their parameters without the API key. |
| `title` | Used for the iframe title and the "Visa …" button. |
| `aspect` | CSS aspect-ratio; defaults to the service's own, else `16 / 9`. Not applied by default when `class` gives the box a definite height at every width (`h-80`, `h-[22rem]`, `min-h-64`, `size-96`, `h-screen`): the class sizes the box. A height that does not hold at every width (`md:h-[420px]` alone, `max-h-*`, `h-auto`, `h-full`) keeps the default aspect: after consent the placeholder is gone, and the box would have no height. |
| `class` | Optional classes on the box, merged with its own. To size it per breakpoint: `class="h-80 md:h-[420px]"`, no wrapper needed. The placeholder and, after consent, the iframe fill the box. |
| `lang` | Optional language of the placeholder (`sv`, `en`, `de` or `nb`; `no` and `nn` give `nb`); see Languages. |
| `poster` | Optional image of the site's own behind the placeholder, instead of a grey box: an imported image (optimised through `astro:assets`) or a path to a file the site serves. See below. |
| `id` | Optional element id. |

The iframe stays inert until the visitor clicks "Visa" or has granted the service. **Do not put a
`<script>` in its slots**: Astro runs it regardless. Load scripts through `onConsent` instead. Do not
add preconnect hints or static map images for the provider; they would contact it before consent.

#### Poster

```astro
---
import poster from '../assets/traning.jpg'
---
<ConsentEmbed service="youtube" src="https://youtu.be/…" title="Så tränar vi" poster={poster} />
<ConsentEmbed service="google-maps" src="…" title="Hitta hit" poster="/images/karta.jpg" />
```

The image covers the box behind the controls, darkened, with white text over it: white on the
darkening keeps WCAG AA (4.5:1) over any image, even a white one (about 7:1), and so do the
checkbox's tick and focus ring, which are white too (controls need 3:1). It has `alt=""`,
because the info text already names the title, and it goes away with the placeholder when the embed
loads. It works for every service. Content in the `placeholder` slot sits on the same dark
background and inherits the white: do not give it a dark text colour. The rollout tool's contrast
check sees the darkening but not the image under it.

The poster is requested before consent, so it must be the site's own image. A poster URL that
matches a registry pattern (a `match` entry in `src/services.ts`: a host such as `i.ytimg.com`, or a
host and path such as `google.com/maps`), like a YouTube thumbnail or a Maps static image, throws at
render: the build fails on a prerendered page, and an SSR page answers 500. The message names the
page, the poster and its host. Matching works as for an embed's `src` (#107): a path on the site's
own domain passes whatever it is called, and so does a URL outside the registry, such as the site's
own CDN.

#### YouTube

```astro
<ConsentEmbed service="youtube" src="https://www.youtube.com/watch?v=…" title="Så tränar vi" />
```

`src` is the URL the editor has; any of these forms works:

- `https://www.youtube.com/watch?v=<id>` (also `youtube.com` and `m.youtube.com`);
- `https://youtu.be/<id>` (a share link, `?si=…` and all);
- `https://www.youtube.com/shorts/<id>`: the box defaults to `9 / 16` instead of `16 / 9`;
- `https://www.youtube.com/live/<id>` (a stream or its recording, as YouTube's share button gives
  it);
- `https://www.youtube.com/embed/<id>` or `https://www.youtube-nocookie.com/embed/<id>`.

A start time (`t=90`, `t=90s`, `t=1m30s`, `t=1h2m3s` or `start=90`) and a playlist (`list=…`) next
to the video id are kept. The iframe always loads `https://www.youtube-nocookie.com/embed/<id>`
(with `start` in seconds and `list`) and gets `allow="autoplay; encrypted-media; picture-in-picture;
fullscreen"`; "Öppna i YouTube" links to `https://www.youtube.com/watch?v=<id>` (with `t` and
`list`). A URL with no video id, such as a channel or a bare playlist page, shows "… kan inte visas."
and a warning in the build or server log, and never fails the build. A `src` on another host gets
the #107 handling above.

Consent is the same as for a map: "Visa YouTube" shows that one video and stores nothing, "Visa
alltid innehåll från YouTube" stores a `youtube` grant, and the banner's "Externt innehåll" covers
it. Adding `youtube` to a site's `privacy.json` gives the site a new consent version, so its
visitors are asked again; other sites are not affected.

A video plays only when the visitor asks for it: clicking "Visa YouTube" (with or without "Visa
alltid") starts that video (`autoplay=1` is added to its player URL) and moves keyboard focus into
the player. Nothing else autoplays or moves focus: not a video loaded from a stored grant on page
load, not the banner's "Acceptera alla" or "Externt innehåll", not a grant given in another tab, and
not the page's other videos that "Visa alltid" loads. Maps and calendars never autoplay or take focus.

Hosts: the page frames `https://www.youtube-nocookie.com`, so a site with a Content-Security-Policy
adds it to `frame-src`. The player then fetches the video from `https://*.googlevideo.com` and its
images from `https://i.ytimg.com`. Those requests come from YouTube's own frame, so the site's CSP
does not cover them, but a network allowlist must let them through.

A line for the site's privacy policy:

> Vi visar videor från YouTube (Google Ireland Ltd). En video hämtas först när du klickar på "Visa
> YouTube" eller har gett ditt samtycke till externt innehåll. Då skickas din IP-adress till Google,
> tillsammans med uppgifter om din webbläsare och vilken sida videon finns på, och YouTube kan sätta
> cookies eller spara uppgifter i din webbläsare.

In English:

> We show videos from YouTube (Google Ireland Ltd). A video is loaded only when you click "Show
> YouTube" or have consented to external content. Your IP address is then sent to Google, together
> with details of your browser and the page the video is on, and YouTube may set cookies or store
> data in your browser.

### `<ConsentWidget>`

Click-to-load for widgets that need a `<script>` (Elfsight). Same placeholder, one-off "Visa" and
"Visa alltid innehåll från …" as `<ConsentEmbed>`; the script is requested only once the visitor activates the
widget, and only once per page.

```astro
---
import ConsentWidget from '@visionmediahq/astro-consent/components/ConsentWidget.astro'
---
<ConsentWidget service="elfsight" script="https://elfsightcdn.com/platform.js" title="Vårt Instagramflöde">
  <div class="elfsight-app-<id>" data-elfsight-app-lazy></div>
</ConsentWidget>
```

- `script` must be `https:` on the service's own host, or the build fails.
- Do not put a `<script>` in the slot (the build fails); pass its URL as `script`.
- `id` is an optional element id.
- `minHeight` (default `12rem`) sizes the placeholder only.
- `lang` is the optional language of the placeholder (`sv`, `en`, `de` or `nb`; `no` and `nn` give `nb`); see Languages.
- The checks fail the build on prerendered pages. On SSR pages they cannot, so the request fails with a 500.
- Google Calendar is a `<ConsentEmbed>` (service `google-calendar`); its button reads "Visa Google Kalender".

### `<PrivacyLinks class="…" />`

A "Cookie-inställningar" button that reopens the banner, and an "Integritetspolicy" link when
`policy_url` is set (on English pages `policy_urls.en` also gives one). Pass the text colour through `class`.
Optional `lang` (see Languages).

The links are centred. To align them, pass a `justify-*` class: `class="justify-start"`, or
`class="justify-start md:justify-end"` for a split footer. The component then sets no alignment of
its own, so no `!` is needed. With a breakpoint-only class (`md:justify-end`) they sit at the start
below it.

## Script API

For anything that is not an iframe, such as analytics or the Maps JavaScript API:

```ts
import { hasConsent, onConsent, openSettings } from '@visionmediahq/astro-consent/client'

onConsent('google-analytics', () => {
  // load gtag here
})
```

- `onConsent(target, fn)` runs `fn` now if `target` is granted, otherwise once when it becomes
  granted. Never twice.
- `hasConsent(target)` returns a boolean. Use `onConsent` to load a service; when you gate on
  `hasConsent` instead, the target is still treated as loaded, so a later withdrawal reloads the page
  and clears its cookies.
- A callback that throws does not affect the banner or other callbacks; its error is reported
  asynchronously.
- `openSettings()` shows the banner's settings view.
- `target` is a service slug or a category: `necessary`, `external`, `statistics`, `marketing`.
  It must be one the site declares in `privacy.json` (a listed service, or the category of one).
  Anything else can never be granted: the call logs one console warning and does nothing.

The same functions are on `window.__vmConsent`.

Importing the script API brings its own types: `window.__vmConsent` and `window.umami` are declared,
and the package's source type-checks inside a site's `tsc` or `astro check` without extra setup.

## Events and the stored record

Both events are `CustomEvent`s on `window` with `detail.record`:

| Event | When |
|---|---|
| `vm:consent-ready` | Every page load, once the stored record has been read. `record` is `null` when there is no valid choice. |
| `vm:consent-changed` | After every save. |

When the visitor ticks "Visa alltid" and clicks "Visa", the clicked embed is already shown when
`vm:consent-changed` fires (and umami and `onConsent` callbacks run); the service's other embeds on
the page are shown right after, by the saved grant. A listener that counts `[data-active]` embeds
sees only the clicked one.

The record is stored in `localStorage` under `vm_consent`:

```json
{
  "id": "6f1c0c1e-…",
  "version": "1:a3f9c2",
  "saved_at": "2026-10-02T09:12:00.000Z",
  "choice": "custom",
  "categories": ["necessary", "statistics"],
  "services": ["google-maps"]
}
```

- `choice` is what the visitor answered in the banner: `all`, `none`, `custom`, `notice_ok`, or `null`
  when only an embed's "Visa alltid" has been saved. The banner is shown while it is `null`.
- `services` holds services granted one at a time through an embed's "Visa alltid" checkbox.
- `version` changes when the site's service list or the banner wording changes; a record with another
  version, or older than 12 months, is ignored and the banner asks again.
- With `log_endpoint` set, the beacon body is this record plus `"site": "<hostname>"`.

Each choice also calls `window.umami?.track('consent', { choice })`.

## Behaviour worth knowing

- **Umami is not gated.** It is cookie-free and first-party; the banner text says so.
- **Not handled by this package:** scripts from jsdelivr and reCAPTCHA still load on sites that
  use them. Google Fonts are not the banner's job either: the rollout tool self-hosts them on the
  site itself (`wire` does by default, `fonts` for a site already live; see "Rollout tool"). The
  same goes for Sentry's browser bundle behind GlitchTip error reporting (`wire` self-hosts it).
- **A one-off "Visa"** loads that one embed for that page view and stores nothing. Declining in the
  banner afterwards keeps it on screen and loads nothing else.
- **Only a click autoplays.** A video whose "Visa" the visitor clicked starts playing and takes
  focus; videos loaded any other way (stored grant, banner, another tab) stay still and leave focus
  where it is.
- **Withdrawing** something that is loaded deletes its first-party cookies (`_ga*`, `_gid`, `_gcl_*`,
  `_fbp`) and reloads the page once. Other open tabs reload too.
- **A page without `<ConsentBanner />`** still gets working embeds and the script API.
- **Not supported:** Astro view transitions (`<ClientRouter />`). The runtime sets up the banner and
  embeds once per full page load.
- In `astro dev`, a `<ConsentEmbed>` with an unlisted service is reported in the dev server's
  terminal and the page returns an error.

## Development

See `CLAUDE.md` for the rules and the test commands.

## Rollout tool

`ci/rollout/` is the repo tool that wires a Vision Media site to this package and takes it through
review, merge and a live check. It is **not shipped**: `package.json` `files` is
`["src", "services.json"]`, so sites never install it, and it is not part of any release. Run it
from a checkout of this repo with `npx tsx`:

```bash
npx tsx ci/rollout/run.ts detect <site dir> --domain <host> [--domain <host>]...
npx tsx ci/rollout/run.ts wire   <site dir> [--dry-run] [--no-fonts] [--no-sentry]
npx tsx ci/rollout/run.ts fonts  <site dir> [--dry-run]   # Google Fonts alone, on branch fonts-selfhost
npx tsx ci/rollout/run.ts fonts-files <site dir> --url <css/css2 url> [--entry <css file>] [--dry-run]   # files only, see below
npx tsx ci/rollout/run.ts update <site dir>               # the lockfile on the latest release, branch astro-consent-update
npx tsx ci/rollout/run.ts sentry <site dir> [--dry-run]   # Sentry's bundle alone, on branch sentry-selfhost
npx tsx ci/rollout/run.ts lang   <site dir> [--dry-run]   # the banner in the site's other languages, branch site-language
npx tsx ci/rollout/run.ts verify <site dir>
npx tsx ci/rollout/run.ts verify --demo <dist dir>      # a built demo, no git/npm/Docker
npx tsx ci/rollout/run.ts pr     <site dir> --shots-dir <path> --shots-base <url> [--issue <url>]...
npx tsx ci/rollout/run.ts live   <site dir> baseline | post-merge [--sha <merge commit>]
npx tsx ci/rollout/run.ts merge  <site dir> <pr number>
npx tsx ci/rollout/run.ts help
```

- `detect` reads the site and writes the report; `wire` plans every edit and either prints the
  diff (`--dry-run`, writes nothing) or applies it all on branch `consent-banner`: one commit for
  the banner and, when the site loads Google Fonts the tool can self-host, a second one for them
  (`--no-fonts` skips it; below), then, when it loads Sentry's bundle from a CDN, one that
  self-hosts it (`--no-sentry` skips it; below);
  `verify` runs the build and browser checks; `pr` opens the PR (rerun on the tool's own open PR,
  it replaces the body with this run's and says so); `live baseline` records the live
  site before the merge; `merge` re-verifies if `main` moved, merges, waits for Coolify and runs
  `live post-merge`.
- **Flows.** `verify`, `pr`, `merge` and `live` read the clone's current branch and run its flow
  (`FLOWS` in `ci/rollout/flows.ts`); any other branch is refused. `consent-banner` (from `wire`):
  the banner, plus the fonts commit unless `--no-fonts`. `fonts-selfhost` (from `fonts`): the
  Google Fonts commit alone, for a site whose banner is live. `astro-consent-update` (from
  `update`): the site's lockfile on the latest release, for a site whose banner is live.
  `sentry-selfhost` (from `sentry`): the Sentry bundle commit alone, for a site whose banner is
  live. `site-language` (from `lang`): the site's other languages for a site whose banner is live
  (below). Each flow has its PR title and body (`pr-body.sv.md`, `pr-body.fonts.sv.md`,
  `pr-body.update.sv.md`, `pr-body.sentry.sv.md`, `pr-body.lang.sv.md`) and its verify steps. One flow at a time per
  site: `wire`, `fonts`, `update`, `sentry` and `lang` each refuse while origin has a branch of any other
  flow that main does not contain or an open PR from one, and `pr` and `merge` refuse the same
  (`others` in `FLOWS`).
- **Updating a live site (`update`).** A site does not upgrade on its own: its `package.json`
  allows a semver range, but Docker runs `npm ci`, which installs the commit the lockfile pins.
  `update <site dir>` branches `astro-consent-update` from origin/main (the same checks as
  `fonts`: a clean checkout at origin/main, no such branch locally or on origin) and runs
  `npm install --package-lock-only --ignore-scripts` of
  `github:visionmediahq/astro-consent#semver:^<release>`, the release being this checkout's
  `package.json` version, so the range gets the release as its new floor. It commits only
  `package.json` and `package-lock.json` (`chore: astro-consent <old> → <new>`) and prints whether
  every visitor is asked again (`CONSENT_VERSION` read at both installed commits from this
  checkout's git history). Refused (exit 3) with nothing left behind: main without the package or
  already on the release, or an install that changed the lockfile beyond the package's own entry
  and the root's dependency on it (`diffLock`, the same rules as verify step 1; npm-version churn
  such as re-added `optional` entries counts), or did not move the version up. Then the branch is
  deleted and the checkout is back where it was. Verify runs every banner step on it (the banner
  changes with the package), and step 1 also requires that only the two package files changed and
  the version moved up. The PR body lists the `CHANGELOG.md` entries in between and says plainly
  when every visitor will be asked again; `pr` refuses when that cannot be read. Do not update a
  site with an open `fonts-selfhost` PR: that PR's verify requires main's lockfile, so the update
  waits until it is merged.
- **Languages (#156).** `detect` records `report.languages`: the codes of the site's routes under
  another language's folder (`/en`, `/en/…`, `/de/…`; `src/pages/en.astro` counts), whether
  `astro.config` has an `i18n` key, and per language the package speaks (`en`, `de`) its policy page,
  ranked like `policyPage` over that folder's routes (German also by `datenschutz…`). `wire` and
  `lang` then edit the package's tags in place (`ci/rollout/wire/lang.ts`): a tag in a page under
  `/en/` or `/de/` gets `lang="en"` or `lang="de"`; a tag in a layout, footer or component gets
  `lang={lang}` when the file declares `lang` (from `Astro.props` or a frontmatter `const`/`let`)
  and pages of another language render it, the literal when only one language's pages render it, and
  nothing when only Swedish pages do; anything else is refused with the file named (needs-human).
  A site with Astro's `i18n` gets no tag edits (the components read `Astro.currentLocale`).
  `privacy.json` gains `policy_urls.<lang>` (`https://<first domain><policy page>`) where the
  language has a policy page, inserted in place; a language without one is noted and links to
  `policy_url`. `wire` applies this to its own output, so a multilingual site gets its languages in
  the banner PR. `lang <site dir> [--dry-run]` does it for a live site on branch `site-language`
  from origin/main: the edits, plus the release (`npm install --package-lock-only` as `update`
  does) when main is behind it, one commit (`feat: samtyckesbannern på sajtens språk
  (astro-consent)`). Refused (exit 3, nothing written) without English or German pages, without the
  package on main, while another flow is open, while main loads Sentry from a CDN, when a tag
  cannot be wired, when there is nothing to do, or when the install changes the lockfile beyond
  the package (rolled back). Verify step 1 on `site-language` allows only `package.json`,
  `package-lock.json`, `src/data/privacy.json` and `.astro` files, and the package not moved down.
  The PR body names the languages, the policy links and every embed tag with `lang` and a `title`
  the site wrote, which verify does not read. Not followed: `.md`/`.mdx` pages' `layout:` and
  imports through path aliases: on a site with aliased `.astro` imports every shared file with a
  package tag is refused, since the pages that render it are unknown. A region folder (`/en-gb/`)
  counts as its language (`en`); a page under a `[lang]`-style route parameter is a needs-human
  reason in detect unless the site uses Astro's i18n.
- **State** lives in `<site dir>/.rollout/`: `report.json`, and per flow `verify.json`,
  `pushed.txt`, `evidence/`, `shots/`, `pr-body.md`, `live-baseline.txt`,
  `live-baseline-hosts.json`, `apps.json` and `live-<mode>.json`. `consent-banner` uses exactly
  these names (the operator's scripts read them); every other flow adds its branch to each
  (`verify-fonts-selfhost.json`, `evidence-sentry-selfhost/`, …), so a fonts run never reads or
  overwrites the banner's. `detect` adds `.rollout/` to the checkout's `.git/info/exclude`, so
  stages can be rerun one at a time and nothing of it is committed. `verify --demo` writes to a
  temp folder.
- **Tool commit.** `report.json`, every `verify*.json` and every `live-*.json` record `tool:
  { sha, dirty }`: the HEAD of the astro-consent checkout the tool ran from, and whether its
  tracked files had uncommitted changes (both `null` when git failed; untracked files are ignored).
  `verify` and `live` print it first (`tool: astro-consent @ <short sha>`), each evidence file
  starts with that line, the PR body names it under "Kontroller", and `merge` prints the one of the
  verify it merged on.
- **Exit codes:** `0` ok (for `live baseline` also the expected RED), `1` error, a failed verify
  step or a live/merge STOP, `2` usage, `3` the wire (or fonts) plan was refused (dry run or not; nothing was
  written).
- If `wire` fails after it switched to `consent-banner`, it leaves the checkout uncommitted and
  says how to retry: `git reset --hard && git clean -fd && git switch main && git branch -D
  consent-banner`, or re-clone. It also refuses to commit when anything besides the planned files,
  `package.json` and `package-lock.json` changed.
- After its `npm install`, `wire` puts back the lockfile entries npm pruned that main had and
  nothing requires: marked `optional` (or `devOptional`) on main, and nothing outside them lists
  them as a dependency or a non-optional peer (vite 8 sites still had esbuild 0.28.2 and its
  `@esbuild/*` builds, which vite lists only as an optional peer). It prints what it kept. Any
  other removal is left to `verify` step 1, which refuses it.
- `verify` checks the working tree but records the result for `HEAD`, so it refuses uncommitted
  or untracked files: commit, then rerun. If its own `npm ci` or build leaves files behind, it
  fails a final `clean` step: add them to the site's `.gitignore` on the branch. It never pushes over a `consent-banner` on GitHub that it
  did not push itself, and `wire` refuses to start when origin already has that branch; `pr`
  refuses an open PR from it with another title. Find out whose it is and clean up by hand.
- `verify` step 1 allows only astro-consent's own lockfile entries, the root's dependency on it and
  the `ALLOWLIST` in `ci/rollout/lib/lockfile.ts`. Root fields npm copies from `package.json`
  (`name`, `version`, `engines`, `license`, `bin`, `funding`) may change only to exactly the branch
  `package.json`'s value: main's lockfile was stale (another `engines`, astro-starter's `name`) and
  npm resynced it. For the same reason the `dev`, `optional` and `devOptional` flags may change on
  any entry whose version and resolved URL do not, and nothing else in it does (#105). daisyUI 5 (`REQUIRED`) may be added to `dependencies` where main had none: the
  banner needs it, so a site without it gets it in its own commit (a client site). daisyUI's base
  styles then reach the whole site, so add it like this, with the primary set to the site's colour:

  ```css
  @plugin "daisyui" { themes: light --default; exclude: scrollbar; }
  @plugin "daisyui/theme" {
    name: "light";
    default: true;
    --color-primary: #1B4070;
    --color-primary-content: #FFFFFF;
  }
  /* daisyUI paints :root with --root-bg (white); keep the site background */
  :root { --root-bg: var(--color-surface-0); }
  ```

  `exclude: scrollbar` keeps daisyUI's `scrollbar-color` off `:root`, which restyles every
  scrollbar on Windows and Linux. `--root-bg` takes the variable behind the site's own page background.
- A site that loads daisyUI with an `include:` list must name `button, card, toggle, badge, link`
  (and `checkbox` when it has an embed), and an `exclude:` list must leave them out. Otherwise the
  banner ships half-styled: no card padding, Neka and Acceptera alla touching, bare checkboxes for the
  category switches (#101). `wire` adds the missing parts to the `include:` list, or takes them out
  of the `exclude:` list, of the site's one `@plugin "daisyui"` (`ci/rollout/wire/daisyui.ts`).
  `detect` makes the site needs-human when wire can't: daisyUI installed but no `@plugin "daisyui"`
  at all, more than one, or a site that uses a missing part's class itself (a `.card` rule in its
  CSS or a component `<style>`, or `class="card"` in its markup under `src/`). Such a site needs the
  part scoped to the banner instead, since daisyUI's would restyle the site's own cards. `verify`
  step 2 looks for each part in the built CSS (`ci/rollout/lib/daisyui.ts`).
- For server output, `verify` finds pages by crawling links from `/` and the sitemap. A linked path
  that answers 2xx with anything but HTML (an endpoint serving a PDF without an extension) is a
  file, not a page. A broken link is still checked. Links under `/cdn-cgi/` are skipped: Cloudflare answers
  those itself (email obfuscation), so they never have the banner.
- The browser checks open each page up to its `load` event, then wait up to 10 s for the network to
  go quiet. A looping background video, polling or a websocket never lets it, so the checks carry on.
- `verify` step 5 also hit-tests every visible banner button at each width: if something else is on
  top of it (a site's fixed mobile call bar), the button is reported as covered.
- `verify` step 5 also reports a banner or embed button (with the embed's "Visa alltid" and "Öppna
  i") that an ancestor cuts off, and which part: every ancestor with `overflow: hidden`/`clip` or
  `contain: paint` on its containing-block chain (an axis that scrolls is not counted), and every
  ancestor with a `clip-path`. An `inset()` clip-path is measured; other shapes are hit-tested, so
  only what is inside the viewport is seen.
- `verify` step 5 also compares the computed `scrollbar-color`, `scrollbar-width`,
  `scrollbar-gutter` and `background-color` of `html`, and `body`'s background, on `/` with main. Any
  difference fails: it shows on every page, and the screenshots cannot show a scrollbar (a client site).
  A page that scrolls sideways fails only if it is wider than on main at that width, so a site's
  own overflow is noted with main's width, not blamed on the banner.
- `verify` step 5 also measures each embed placeholder against the registry iframe it replaced on
  main, paired per service in page order, at 360 and 1280 px: a placeholder more than 10 % shorter
  fails (a client site: an in-flow wrapper in a padding-ratio box left the map 320px tall with an
  empty band below). Where main and the branch have different counts of a service on a page (a map
  main built in a script) that service is noted, not compared.
- `verify` step 6 measures the placeholder of every embed that has not loaded too: its info text,
  Visa button, "Visa alltid" label and "Öppna i" link. A dark theme that sets `--color-base-content`
  but not `--color-base-200` leaves light text on the light placeholder (a client site, about 1.2:1).
  `live post-merge` runs the same contrast check, so live sites are measured as well.
- A background that is one gradient of colours (a client footer: two brand blues) is
  measured, not reported indeterminate. Each segment between two stops is searched for its worst
  point (a grid, refined around every local minimum), alpha composited over what is beneath:
  `5.25:1 ok (gradient, worst stop)`. sRGB segments are interpolated by the tool; any other method
  (`in oklch`, `in hsl longer hue`, the oklab default for oklch stops) is mixed by the page with
  `color-mix()` in the same method, and the line names it. Several gradients that show
  (a faint radial glow over a dark linear gradient, seen on a client footer) are bounded:
  bottom-up, per channel, the lowest and highest value each layer can composite to over the range
  below it (its stops; in another method, the extremes of the page's mixes, found by the same
  sampled search; and the range below wherever the layer has translucent stops or may not cover
  the box), then the text against the worst point of that range. Each layer other than an opaque
  colour or an opaque sRGB gradient that covers the box widens the range by one 8-bit level past
  rounding outward: the canvas reads colours back in 8 bits (alpha 0.15 as 38/255 = 0.149) and the
  page rounds each layer it paints. That client footer's lightest point is 8.70:1; its line reads
  `8.50:1 ok (2 gradients, bound over all stops)`. Compositing and luminance only grow with each
  channel, so with sRGB layers the bound is not above any pixel the page paints; with another
  method it is as good as the sampled search for each segment's extremes. A brute-force unit test
  checks it against random stacks. A `url()` image that shows, or a stop or mix the page cannot
  resolve stays indeterminate. One gradient and plain colours report the worst point as read,
  which is exact for opaque text on opaque colours. Chromium dithers a gradient per channel, a level
  off the mix between two stops (never outside their range), and rounds each translucent layer or
  text it blends, so the painted pixel can be a level or more past that point (near 4.5, about 0.1
  in the ratio with several layers). So `ok`
  allows for that (#96): the point is widened by a level per translucent layer and one for a
  gradient, translucent text's own blend by one more (over several gradients too), and text that
  passes only without that margin reads `4.53:1 FAIL (within the 8-bit margin of 4.5)`. The ratio
  and colours shown do not move. The margin is strict: most rows it fails at 4.50–4.62 paint just
  above 4.5.
- Effects the colours do not show are indeterminate: `background-blend-mode`, `background-clip:
  text`, `opacity` on an element with a background or above it, `mix-blend-mode` or a filter that
  changes something (`grayscale(0)` does not) on the text or any ancestor, and `backdrop-filter`
  below the first opaque background. Opacity on the text or a background-less wrapper (`opacity-70`
  on the links) fades the text colour and is measured.
- A positioned `::before`/`::after` that paints (a background colour or image, a visible border, or a
  `backdrop-filter`), on the text or any ancestor, counts only when its box overlaps the text's
  (a client footer's 1px hairline and a width-0 link underline do not). A `box-shadow` with a
  visible colour (Tailwind's resting `0 0 #0000` is not), an outline, a filter that changes
  something (drop-shadow, blur) or any `content` other than `""` (text, glyphs, a url() image)
  reaches outside the box and always counts. A fixed one counts on any horizontal overlap, wherever
  the text is scrolled. Its box is computed when its containing block is its own element
  (positioned, not scrolled, not an inline element broken over lines, and neither it nor any
  ancestor scaled, rotated, zoomed or on an `offset-path`) or the viewport (fixed, no ancestor with a
  transform, `translate`, `scale`, `rotate`, `zoom`, `offset-path`, any filter, `preserve-3d`,
  `contain`, `content-visibility` or a matching `will-change` capturing it); any other containing
  block, a transform, individual transform property, `zoom` or `offset-path` on the pseudo-element,
  or `direction: rtl` on it is indeterminate.
- Pseudo-elements that do not count: faint feTurbulence grain (a client site's fixed `body::after`: an SVG
  whose every shape is drawn through a filter, with no other paint), while the grain opacities on a
  row's path add up to 0.2 or less; and a negative z-index above the opaque background with no
  z-index on or between them, which paints beneath it. The grain exemption is a bounded error, not
  proof: up to 0.2 of white grain over a background can lift or lower a borderline ratio (white text
  on #767676 measures 4.54:1 ok under 0.2 white grain that brightens it), so a row within a few
  hundredths of 4.5 on a grain site deserves a look at the screenshot. A higher z-index around the text is not taken as proof that it paints above a
  pseudo-element: a solid fixed overlay counts even under the z-99 banner. Scrolling elsewhere is
  already in both boxes; the pseudo-element's own element scrolled is indeterminate.
- Faint colour layers are composited, not given up on (#122: a client footer's ruled texture, a
  repeating `currentColor` line on a z-index -1 `::before` at opacity 0.018, measures 17.12:1 on the
  plain background and 16.52:1 on a line). A positioned pseudo-element over the text that paints
  only colours (its `background-color` and colour gradients; no `url()`, visible border, shadow,
  outline, filter, backdrop-filter or blend mode, `content: ""`) at opacity 0.2 or less, not animated
  in opacity, on the element with the row's innermost background or one inside it, is a veil: every
  colour it can paint (its background colour, every gradient stop and points between them,
  `currentColor` resolved), alpha × its opacity, is composited onto the measured background, and
  onto the text as well unless a negative z-index in its element's own stacking context keeps it
  below. The worst point counts, noted as `faint ::before layer, worst point`. Veils on one row
  adding up past 0.2, a veil over several gradients, a negative z-index outside the element's own
  stacking context, and anything above 0.2 or with a `url()` image stay indeterminate.
- The contrast step scrolls each page through and back (as step 3 does) and waits for finite
  animations to finish: the starter's `[data-animate]` is `opacity: 0` until Motion's `inView` fades
  it in, and about 25 sites wrap an embed in one. An opacity animation still running on the text or
  an ancestor gets one more wait (5 s) and a second reading; after that the row is `animation not
  settled`.
- `verify` stops before any step when the disk holding the site has less than 15 GB free
  (`ROLLOUT_MIN_FREE_GB` changes the threshold; demo mode skips it). Each verify runs `npm ci` and a
  build twice and builds a Docker image, and Docker failed with I/O errors at 2.5 GB free during the
  expansion. After a passing `live post-merge` (which `merge` runs), the tool deletes the clone's
  `node_modules` and `dist`; a stop keeps them for the next verify.
- `verify` serves on three local ports: the Docker container on 4397, main's preview on 4398, the
  branch's on 4399. `ROLLOUT_PORT_BASE` moves all three (e.g. `4417` → 4417–4419), so two verifies
  can run on one machine at once with bases at least 3 apart. A value that is not a port from 1024 to
  65533 stops verify before any step rather than falling back to 4397. The two runs still share CPU
  and disk: each needs the free space above. A verify takes a lock for its base in the OS temp dir
  (`rollout-verify-<base>.lock`, a killed run's lock is taken over) and checks that none of its
  three ports answers yet. Either one taken stops it before the push and the builds with exit code 4,
  naming the other process or the port, so a batch can log it as the machine's problem and rerun
  (#87).
- Every flow with a Docker step asks `docker info` before the push. Docker Desktop does not start on
  its own after a reboot, and step 9 used to find that out after both builds. A failed `docker info`
  stops verify before any step with exit code 4, like taken ports (#124).
- If main's local preview stops answering mid-step (a dropped connection, and nothing answers on
  its port), `verify` restarts it once and checks main again. The step output, the verify file
  (`restarts`) and the summary say so. A second drop, any other error, or a crash of the branch's
  preview fails the step: a branch crash may be the wiring's doing.
- Docker I/O errors (`input/output error`, `unable to lease content`): free disk first, then restart
  Docker fully (`docker desktop restart`, or quit Docker Desktop from its menu and start it again).
  No image or volume purge is needed. If a pull still fails, `docker pull` the base image by
  hand once, then rerun verify.
- `verify` step 9 builds the site's Dockerfile with `--build-arg SITE_URL=https://<first domain>`,
  as Coolify passes it: a Dockerfile with `ENV SITE_URL=$SITE_URL` otherwise builds with an empty one.
  Every other place Coolify sets it gets `SITE_URL=https://<first domain>` too: step 1's two
  `npm ci`, step 2's two `npm run build`, both previews (SSR servers and `astro preview` read it),
  and the container in step 9 (`-e`). An `astro.config` that throws without it failed step 2 on two
  sites (#90 §6). The tool's value wins over a `SITE_URL` in your shell, so a run is reproducible; a
  site whose Coolify app uses another URL (e.g. `www.`) is verified with the bare domain.
- `live baseline` covers `report.domains` and every host of the Coolify apps that follow `main`,
  and records them in `live-baseline-hosts.json`. If `merge` stops because an app that follows
  `main` serves a host the baseline did not record (an app started following `main` since), rerun
  `live <site dir> baseline` and then `merge`. Never re-run `detect` on the wired branch.
- Every check browser answers Umami (any `script[data-website-id]` src, any `/api/send` and any
  non-page URL with `umami` in its host or path) with an empty 204, live included, so the tool
  creates no pageviews or events.
- Coolify is only read, with `COOLIFY_READ_TOKEN` and `COOLIFY_URL` from `~/sites/vision-books/.env`.
- CI runs `verify --demo demo/dist-consent` after the consent demo build, which covers the browser
  checks with every registry and log host stubbed. These checks run in the `rollout` job on `main`,
  release tags and manual runs, not on pull requests.
- **Classification and services.** `detect` classifies a site `consent`, `notice` or `needs-human`
  (older stored reports with `maps` still load as `consent`) and lists what it found in
  `report.services` (resolved iframe services such as maps and google-calendar, and elfsight; never trackers, which are a needs-human reason, though a registry service the batch does not wire may appear while the site is needs-human) and `report.widgets`. `wire` writes
  `src/data/privacy.json` from `report.services`; an existing `privacy.json` that lacks one of them
  is refused. Pool rows without `services` are re-detected, and `select` strata are
  `consent`/`notice`.
- **Verify on the flows.** The steps keep their numbers in every flow: 1 lockfile, 2 build,
  3 requests, 4 consent-paths, 5 clip, 6 contrast, 7 screenshots, 8 fonts, 9 docker, 10 language
  (#156; after docker, so no number moved). Step 10 runs on `consent-banner`,
  `astro-consent-update` and `site-language` when `report.languages` has `en` or `de` (else it is
  skipped, "no English or German pages"): the first five built pages of each language and every one
  with an embed, each in a fresh context at 1280 px, settings view opened; a page fails when the
  visible text or an `aria-label` of the banner, an embed placeholder or the privacy links holds a
  piece of `sv.json` (`swedishFragments`: each string cut at its `{placeholders}`, trimmed, whole
  strings from 4 characters and cut pieces from 5, minus any the page's own language also has, such
  as German "Statistik") or a service's Swedish name or description that the page's language does
  not share (`swedishServiceFragments`, "Google Kalender" on an English page). The site's own text
  in a placeholder is not checked; the PR body lists it. A page where no banner, placeholder or
  privacy links were read fails too (NOTHING READ). Detect's languages with none of their pages
  built fail the step. Step 5 also measures the first
  page of each language, and step 4 already covers every embed page, those of each language
  included. On
  `fonts-selfhost`, 4, 6 and 10 (banner only) are recorded as skipped; step 1 requires `package.json`
  and `package-lock.json` to be exactly main's and allows only the files the fonts commit writes or
  edits (`src/styles/fonts.css`, `public/fonts/**`, the CSS entry, and the files `report.fonts`
  found the loads and CSPs in). A site without the banner on main expects no banner, skips 5,
  and in step 3 notes the registry requests main makes on the same page instead of failing them
  (they are the site's own; any other still fails). `sentry-selfhost` works the same way with its
  own files (`public/js/sentry-8.55.2.min.js` and the files `report.sentry` found the loads in),
  also skips 8 unless main self-hosts the fonts, and fails step 2 without the committed bundle.
  Step 8 runs on `fonts-selfhost`, and on `consent-banner` whenever the branch has the tool's
  `src/styles/fonts.css` (else it is skipped):
  - no `fonts.googleapis.com` / `fonts.gstatic.com` anywhere in the built `dist/` outside CSS
    and HTML comments (fonts.css's own header names the css2 URL);
  - every page at 360 and 1280 px with every Google Fonts request aborted and counted: none may be
    attempted, and every `/fonts/*.woff2` must answer 200. A CMS admin shell (`/admin`,
    `/admin/…`) is left out and listed as skipped, here, in step 9 and live: its editor (Sveltia
    CMS from unpkg on a client site) loads Google Fonts for its own UI, which visitors never get;
  - every family of fonts.css a visible element renders with has the face CSS font matching picks
    for its weight and style loaded in `document.fonts` (compared with fonts.css, not main: main
    cannot load its fonts with Google blocked);
  - every character the pages show in a family of fonts.css (DOM text, hidden elements included)
    falls in that family's kept unicode-ranges. Verify asks Google's css2 URL (from the header, by
    the tool, not the browser) which ranges Google has: a character no face of Google's has is
    noted, not failed (main showed a fallback too). If that request fails, every uncovered
    character fails. The failure lists the characters and the family. Characters in the strings
    of the shipped JS and JSON (checked in `/`'s body family) are only noted: a library string
    may never be shown, and wire could not change it.
  Step 9 also runs step 8's request check at 1280 px against the container.
  `tests/unit/rollout/fonts-fixtures.demo.ts` (CI rollout job) holds the browser negative controls.
- **Live with the fonts.** `live post-merge` checks, when the merged main has the tool's fonts.css,
  every page of every domain at 360 and 1280 px for zero Google Fonts requests (counted, never
  blocked live), every `/fonts/*.woff2` 200 and every face used loaded, on top of the banner
  checks. On `fonts-selfhost` the banner checks run when main has the package, otherwise only the
  fonts and console errors are checked. `live baseline` checks the fonts too when origin/main
  already has them, and stops if a host fails. `merge` works the same on both flows (the flow's
  verify file, apps recorded per flow, squash, branch deleted, live post-merge).
- **Fonts for a generated site (`fonts-files`).** site-factory's Builder generates new sites, so
  there is no detect report, git branch or markup to cut. `fonts-files <site dir> --url <css or
  css2 URL> [--entry <css file>] [--dry-run]` runs only the fetching half of the plan above and
  writes `public/fonts/*.woff2`, the licences and `src/styles/fonts.css`, byte for byte what `wire`
  writes for the same URL and site text. With `--entry` it adds `@import "./fonts.css";` after
  `@import "tailwindcss"` in that stylesheet; nothing else is edited. An old `css?family=A:400|B`
  URL works as well as `css2`. Refusals (not a Google Fonts URL, `fonts.css` or `public/fonts/`
  already there, a failed request, a requested family missing from Google's answer, a missing licence, an entry without exactly one
  `@import "tailwindcss"`, an `--entry` that is absolute or contains `..`) exit 3 and write nothing.
  An IO error (read-only folder or entry, full disk) exits 1 and also leaves nothing behind: the
  font and licence files are written first, `fonts.css` and the entry last, and on any failure
  every file and folder the run created is removed and the entry restored byte for byte, so a
  rerun is never blocked by "already exists". It is also runnable alone:
  `npx tsx ci/rollout/fonts-files.ts ...`. Its imports are node built-ins and relative files only
  (`wire/fonts-host.ts`, `wire/css-imports.ts`, `wire/fonts-css.ts`, `lib/site-files.ts`,
  `wire/engine.ts`, `lib/is-entry.ts`), so a checkout of this repo plus `tsx` is enough, with no `npm install` here;
  `tests/unit/rollout/fonts-files.test.ts` pins that list. Do not add a package import to those files.
- **Self-hosting Google Fonts (`wire`, `fonts`).** When `report.fonts.status` is `wire`, `wire`
  adds a second commit on `consent-banner` ("feat: Google Fonts från sajten själv (self-hosted)")
  unless `--no-fonts`, and a refused fonts plan refuses the whole wire (`--no-fonts` wires the
  banner alone). For a
  site whose banner is already live, `fonts <site dir>` makes the same commit alone on a new branch
  `fonts-selfhost` from origin/main (same checks as `wire`: clean checkout at origin/main, no such
  branch locally or on origin). It also refuses while origin has a `consent-banner` branch that
  main does not contain, or an open `consent-banner` PR: the two would conflict. Everything is
  planned before anything is written. A fresh detect must reproduce `report.fonts` exactly (the
  edits cut at its offsets), otherwise: run `detect` again. A failed request, an unexpected answer,
  an existing `src/styles/fonts.css` or `public/fonts/`, or an edited file that changed on disk
  since planning refuses the whole plan (exit 3). What it does:
  - fetches the css2 URL once with a pinned Chrome User-Agent (`CHROME_UA` in `wire/fonts.ts`),
    so Google answers with woff2 and a unicode-range per subset; anything else is refused;
  - refuses when a `family=` in the URL has no face in the answer (`Google returned no faces for
    Noto Serif (ital,opsz,wght): check the axes in the URL`): Google answers 200 and silently
    leaves out a family whose axes it cannot serve, and the site never showed that font. Fixing
    the URL (and the site's look) or dropping the family is a decision per site;
  - keeps `latin` and `latin-ext`, plus any other subset whose unicode-range covers a character in
    the site's `src/` (literal, HTML entity, JS or CSS escape) that the same family's latin and
    latin-ext do not:
    the only faces a browser could have fetched from Google (an arrow `→` keeps Open Sans
    `symbols` and `math`);
  - writes each woff2 once (a variable font serves several weights) as
    `public/fonts/<family>-<style>-<weight>-<subset>-<sha256:8>.woff2`, each family's licence as
    `public/fonts/LICENSE-<family>.txt` (google/fonts' `ofl/<family>/OFL.txt`, else
    `apache/…/LICENSE.txt` or `ufl/…/UFL.txt`, copyright line included), and
    `src/styles/fonts.css`: a header naming the URL, the date, the subsets and the licences, then
    Google's `@font-face` blocks verbatim with local urls (`font-display: swap` added where absent);
  - adds `@import "./fonts.css";` right after `@import "tailwindcss"` in `report.css.entry`;
  - removes every location as whole lines, leaving no double blank line. A one-line comment right
    above that starts with a fonts phrase ("Google Fonts", "Fonts: …", "Typography: …",
    "Typsnitt"; HTML, or `//` above the const) goes with it; a multi-line comment or one that only
    mentions fonts stays. A `// note` after the const on its line goes with the const;
  - cuts `fonts.googleapis.com` / `fonts.gstatic.com` source tokens from each CSP, refusing if a
    directive (split on `;`, then whitespace) would be left with no source.
- **Self-hosting Sentry's bundle (`wire`, #93).** The layouts load Sentry's browser bundle for
  GlitchTip error reporting, behind `PUBLIC_GLITCHTIP_DSN`: from jsDelivr
  (`@sentry/browser@8/build/bundle.min.js`, a 404: the npm package ships no browser bundle) or from
  `browser.sentry-cdn.com`, which a visitor's browser then asks before any consent. GlitchTip is not
  a consent service (no category, no `CONSENT_VERSION` change); the bundle is served from the site
  instead, like the fonts.
  - `detect` writes `report.sentry` (`detect/sentry.ts`): `wire` when every load is one of two
    shapes in an `.astro` file, a `<script src>` with the plain major-8 `bundle.min.js` of either
    CDN (any other attributes), or an inline script that sets `x.src = '<that URL>'` itself (with
    optional `x.integrity = …` and `x.crossOrigin = …` lines). `self-hosted` when a `<script>`
    loads a root-relative src with `sentry` in it and no CDN, `none` when neither. Anything else is
    `needs-human` with reasons, and those are classification reasons too: another major or bundle
    (`bundle.tracing.min.js`, the Loader's `js.sentry-cdn.com`), an expression `src` or
    `integrity`, a URL in a const, a `fetch` or a non-`.astro` file, a file that names a CDN and
    does not parse, a CDN load beside a local copy, a `<script src>` without `is:inline` (Astro would
    process the local src). A mention with a path after the host counts wherever it is, except in
    HTML comments and in JS comments (frontmatter, scripts, `{/* … */}`); a bare origin in text (a
    CSP's `https://browser.sentry-cdn.com`) does not. Resource hints connect before consent too: a
    `<link rel="preconnect">` or `rel="dns-prefetch"` to a Sentry CDN host goes with the loads
    (`report.sentry.hints`; one client layout has one inside its GlitchTip block), and so does one to
    `cdn.jsdelivr.net` when nothing but Sentry comes from jsDelivr (another has one outside the
    block). Any other element whose attribute is a Sentry CDN URL (a preload, bare origin
    included; a CSP `<meta>` excepted), or a hint with no CDN load beside it, is a reason.
    `initBeforeBundle` marks a loader with `async` or `defer` whose `Sentry.init` runs in an inline
    script at once: error reporting stays off there even with a DSN (11 clones, one of them live on
    Sentry's CDN). wire notes it and leaves the order as it is; the PR body says so. Sentry's own bundle files are
    skipped. The two hosts are no longer agreed script hosts: the plain bundle is left to
    `report.sentry`, every other script from them is an `unregistered script host`. On the 229
    clones this changes no classification: 205 `wire` (183 jsDelivr and 18 Sentry CDN
    `<script src>`, 4 inline scripts), 3 `self-hosted`, 21 `none`.
  - **Stored reports.** A `report.json` written before this (no `report.sentry`, or one without
    `hints`) makes `wire` refuse ("run detect again") unless `--no-sentry`: batch scripts must
    rerun `detect` before `wire`.
  - `wire` (unless `--no-sentry`) adds a last commit on `consent-banner` ("feat: Sentry-bundlen för
    felrapportering från sajten själv (self-hosted)"). It fetches
    `https://browser.sentry-cdn.com/8.55.2/bundle.min.js` once and refuses it unless it hashes to
    the SRI Sentry publishes for that file (`SENTRY_SRI` in `ci/rollout/lib/sentry.ts`, from
    getsentry/sentry-release-registry), writes it byte for byte to `public/js/sentry-8.55.2.min.js`,
    points each load at `/js/sentry-8.55.2.min.js`, cuts its `integrity` and `crossorigin`
    (attributes or lines) and cuts the hints, as whole lines. Every other attribute stays (`defer`, `async`, `onload`, `data-dsn`), so
    `Sentry.init` runs after the bundle as before. 8.55.2 is the newest 8.x: the sites load 8.55.0,
    8.55.2 or jsDelivr's floating `@8`. A refused plan (a failed or mismatching download, the file
    already there, a stale report, a report stored before Sentry detection) refuses the whole wire
    (exit 3); `--no-sentry` wires without it. A CSP is not edited: every one seen allows `'self'`
    for scripts. `pr` adds a paragraph and a test step to the banner body when the branch adds the
    bundle, saying what it replaced (Sentry's US CDN before any choice, or jsDelivr's 404).
  - For a site whose banner is already live, `sentry <site dir> [--dry-run]` makes the same commit
    alone on a new branch `sentry-selfhost` from origin/main (the same checks as `fonts`: a clean
    checkout at origin/main, no such branch locally or on origin, no other flow's open PR or
    unmerged branch). Its PR body (`pr-body.sentry.sv.md`) says in plain Swedish what the commit
    replaced and that nothing visible changes; `pr` refuses a branch without the bundle. `live`
    checks the banner when main has it, and console errors only when it does not, as on
    `fonts-selfhost`. `live post-merge` (any flow) also GETs `/js/sentry-8.55.2.min.js` on every
    domain when the merged main has the bundle, and requires 200 and the recorded SRI.
  - **Order on live sites: `sentry` first.** Once the CDN hosts count before consent, a site whose
    main still loads Sentry from a CDN would STOP at `live post-merge` of any other flow (five live
    sites load it from Sentry's CDN; a jsDelivr load with a DSN set would too). So `update` and
    `fonts` refuse (exit 3, nothing written) while the checkout of main still loads either CDN, and
    say to run `run.ts sentry` first; merge that, then run them.
  - What the checks can see: `verify` builds without the DSN, so the block never renders locally.
    Step 2 reads the branch's source instead (`checks/sentry.ts`): with the bundle committed, it
    must hash to the SRI, `detect` must find no CDN load left and `/js/sentry-8.55.2.min.js`
    loaded, and no file may name a Sentry CDN host at all (bare origin included) outside comments
    and CSP lines; without it, a CDN load is noted, not failed (`--no-sentry`). Step 3 (and steps 4 and 9)
    count a request to either CDN as one before consent, as `live` does on the deployed site, where
    the DSN may be set: there it is a failure on every page that makes it. Locally both are stubbed
    with the registry. Not seen: whether the deployed bundle answers 200 (a 404 shows only as a
    console error, and only where the DSN is set), and `lazyLoadIntegration`, with which the bundle
    itself could fetch more from the CDN (no site calls it).
- **Google Fonts detection.** `detect` also writes `report.fonts`, separate from the
  banner: it never changes `classification` or `reasons`. `status` is `wire` for literal `fonts.googleapis.com/css2` URLs loaded
  only by `<link rel="stylesheet">`, `<link rel="preload" as="style">` (any attribute order, split
  over lines, `media="print" onload`), a `<noscript>` holding only such links, a frontmatter
  `const` used only as their `href`, or a CSS `@import`, plus preconnect/dns-prefetch links;
  `locations` lists each element or statement with its offsets, `url` the URL. Several URLs (a
  page with its own `<link>`, say) become one when `mergeCss2` can join them: the same `display`
  and other parameters, and per family the same axes (a family without `ital` joins one with it as
  `ital` 0), its tuples unioned and sorted, a range only beside the same range; a URL that is
  not `https://fonts.googleapis.com/css2` is not joined; `urls` keeps
  every URL found. `csp` lists every
  CSP that mentions the Google hosts (a `<meta http-equiv>`, a `_headers` line, a module's directive
  strings). `self-hosted`: no Google reference but local font files, `@font-face`, `@fontsource` or
  the Astro `fonts` config; `none`: neither. Everything else is `needs-human` with `reasons`: an
  expression or env-built URL, several URLs that cannot be joined, the css v1 or icon APIs, `text=`, any other mention
  outside comments (a module string that is not a bare CSP source token, a `<script>`, a data
  file, `public/`, `.env*`, and `.astro`/CSS/module files anywhere outside `node_modules`,
  `dist`, `.astro`, `.rollout` and `scout/`, and `.md`/`.mdx` under `src/` or `public/`, or
  elsewhere when the site can build them: their top folder (a root file: its name) is a
  `glob()` loader's base or is named anywhere in the files read (an import, a path), or a glob
  may reach the project root (loader options not written inline, a computed or `${…}` base,
  base `.` or none with a pattern not starting in a folder, `glob` imported under another name;
  an `import.meta.glob` (type argument or not) whose one literal pattern does not resolve inside
  `src/` or that has a `base` option; `..` anywhere in a loader's options, or a computed pattern),
  or a built `.mdx` (read whole) names it.
  So `docs/`, `README.md` or `CLAUDE.md` that nothing builds are not read. Not seen: a loader
  called under another variable name, or code walking the project itself (`fast-glob`,
  `readdirSync`); verify's request check still covers the built pages), the Web Font Loader (its script or
  `WebFont.load`) or a font-loading dependency (`webfontloader`, `unplugin-fonts`, `astro-font`,
  `*google-fonts*`), an Astro `fonts` config, an existing `src/styles/fonts.css` or `public/fonts/`,
  a CSP whose `font-src` or `style-src` (or `default-src`) lacks `'self'`, or a file with a
  stylesheet location whose relative value imports (followed through `.astro` files and
  modules; not aliases, not `import type`) never reach the Tailwind entry, the Web Font Loader by `WebFontConfig` or its script from any CDN, and
  an `@import` after another rule (browsers ignore it). Every CSP found (meta, `_headers`, each
  module directive string on its own) is checked for `'self'` in `font-src` and `style-src` (else
  `default-src`), whether it names Google or not; `*.googleapis.com`/`*.gstatic.com` count as
  mentions. A file with a NUL byte is binary and skipped, unless it names a Google host (a reason).
  Not read: CSPs in `netlify.toml`, `vercel.json` or nginx config; HTML-entity-encoded hosts;
  symlinks; `dist/` and `.astro/` at any depth; `.html`, `.json`, `.yaml` and `.scss` files outside
  `src/` and `public/`. A `<link>` inside a `<template>` is treated like any other.
- **Script-built embeds.** A Maps or Calendar embed URL (`/maps/embed…`, `/maps/d/embed`,
  `output=embed`, `/calendar/embed`, `/calendar/u/0/embed`) outside an `<iframe>`, in a `<script>`
  or in an HTML element's attribute (``data-map-src={`…&output=embed`}``; not `href`, not a
  component prop), is a home-made click-to-load that ignores the banner: the site is needs-human
  with `script-built embed google-maps in <file> (<attribute> | script)`, for a person to rewire as
  a `ConsentEmbed` (two client sites). When the URL comes through a variable
  (`data-src={mapSrc}`), a `.astro` file whose `<script>` calls `createElement('iframe')` gets
  `(createElement)` if a Maps or Calendar host and an embed marker appear anywhere in the file
  (outside literal `<iframe>` tags) or in a relative non-`.astro` module it imports, even split
  over several literals (two client sites). Other registry URLs in a script stay
  `tracker <service>`.
- **YouTube outside `ConsentEmbed`** (#173). `wire` does not convert YouTube; the site is
  needs-human for a person to rewire each video as `<ConsentEmbed service="youtube">`.
  - **What is a load.** Every URL on a YouTube host (`youtube.com` and its subdomains,
    `youtube-nocookie.com`, `ytimg.com`, `googlevideo.com`) is a load: the player, its scripts,
    oEmbed, a thumbnail on `i.ytimg.com` or `img.youtube.com`, a preconnect. The exceptions are the
    link forms: any `youtu.be` URL, and these pages on `www.`, `m.` or bare `youtube.com`: the
    home page, `watch`, `/shorts/`, `/live/`, `playlist`, `results`, and channel pages (`@…`,
    `channel/`, `c/`, `user/`, plus `feed/`, `hashtag/` and `post/`). An unknown path counts as a
    load.
  - **Reasons.**
    - A literal `<iframe>` gives `youtube iframe in <file>: rewire as <ConsentEmbed
      service="youtube">`. One in Markdown or another non-`.astro` file gives `unresolved iframe
      src in <file>`, as for any iframe there.
    - A load outside an `<iframe>` gives `script-built embed youtube in <file> (<where>)`. In an
      `.astro` file, `<where>` is the attribute that holds it (`<link href>` included), `script`
      (a `<script>`'s `src`, body or import), or `createElement` (a player URL in the file or a
      module it imports, with the iframe made in a script), by the same rules as a script-built
      map. That covers a home-made click-to-load: a poster and a play button whose script swaps
      in the player.
    - A load passed as a prop to a site component (`<Lazy src="…/embed/…">`) is reported in the
      file that passes it. The package's own components are left out.
    - A load in a file outside `.astro` that can make the page request it (`.js`, `.ts`, `.jsx`,
      `.tsx`, `.vue`, `.svelte`, `.html`, `.md`, `.mdx`) gives `(script)`. A Markdown image
      `![…](https://i.ytimg.com/…)` counts.
    - A package that renders a YouTube player or poster itself (a dependency or import whose
      name contains `youtube`, or `astro-embed`) gives `(dependency <name>)` in `package.json`
      and `(import <name>)` in each `.astro` file that imports it. Only package names count: a
      site's own `YouTubeLink.astro`, imported by a relative path or an alias (`@/`, `~/`, `#`),
      is read like any other site file.
  - **What is not a hit.** A link form anywhere; any `<a>`/`<area>` `href`, even to `/embed/`; a
    Markdown link `[…](…)`; a `ConsentEmbed`'s `src`; an HTML comment; JSON-LD; and anything in
    `.json` or `.yaml` data. A `.ts` data module holding player URLs is a hit, so keep `watch?v=`
    URLs there: `ConsentEmbed` accepts them.
  - **Trackers.** A YouTube or Google Calendar URL in a script body is never `tracker
    <service>`: neither service has a tracker script, so mentioning its host is not a load. A
    `<script src>` or remote import from a Calendar host is still `tracker google-calendar`.
- **Elfsight.** Recognised only as one loader `<script>` (`https://elfsightcdn.com/platform.js` or
  `https://static.elfsight.com/platform/platform.js`; other attributes only `async` and `is:inline`)
  plus one or more empty `<div class="elfsight-app-<uuid>">` (other attribute only
  `data-elfsight-app-lazy`) in the same `.astro` file. `wire` wraps each div in `<ConsentWidget
  service="elfsight" script=… title="Innehållet">`, removes the site's loader script, and installs
  `^1.1.2`. A `Content-Security-Policy` line in `public/_headers` is not a load and is left alone.
- **Refused as `needs-human`.** Every other Elfsight occurrence: a second loader, an inline script,
  an import or package, an env-built class name, a CSS rule, or a mention in any other file under `src/`, `public/` or `astro.config.*` (plus package dependencies and imports). The tool
  strips nothing it cannot prove is a plain widget, because a leftover loader would request Elfsight
  before consent.
- **Calendar iframes.** Google Calendar iframes whose `src` resolves (a literal, a constant, a data
  file, call sites that agree) are wrapped in `<ConsentEmbed service="google-calendar">` like maps;
  a `.map()` or otherwise unresolved `src` sends the site to a human (needs-human, 'unresolved
  iframe src').
- `pr` names each service from `privacy.json` in the PR body, with its "Visa <name>" step. `verify`
  maps each route to the service of the first iframe on it that has a CSS filter, consent-paths measures the filter on the first embed of that service on the page (clicking it after the one-off check when it is not the first embed), and widget pages count as embed pages.
- `ci/rollout/pool.ts` and `ci/rollout/select.ts` scan the site pool and draw the rollout batch;
  their output holds client data and is never committed. `ci/rollout/exclusions.json` lists the
  repos the pool leaves out by numeric GitHub repo ID (`gh api repositories/<id>` names one), so
  that the public repo names no client. The scan resumes where it stopped and
  skips rows it already has; `--rescan` detects every row again (a site can change after its
  scan) and checks again that each repo is Astro. Every row is saved as it is done, but an
  interrupted `--rescan` starts over from the first repo. `select` refuses a pool.json with rows scanned before `Report.services`, naming them: run
  the scan first.

## Releasing

CI green on `main` **including the `starter-install` job** (repo variable `STARTER_INSTALL=true` and
secret `STARTER_READ_TOKEN`), then tag `vX.Y.Z` and push the tag. A pushed tag is live for every site
on `semver:^1.0.0` at its next install. Raise `CONSENT_VERSION` in `src/config.ts`
when the banner wording or an existing service's category, vendor or purpose changes, so every
visitor is asked again. Adding a service needs no bump; `tests/unit/consent-terms.test.ts` says
which. Never add a script named `prepare`, `preinstall`, `install`, `postinstall`, `prepack` or
`build`, or a `workspaces` field, to `package.json`.

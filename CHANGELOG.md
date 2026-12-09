# Changelog

## 1.5.0

- New: Norwegian (Bokmål). The banner, the settings, the embed and widget placeholders and the
  privacy links speak Norwegian on pages with `lang="nb"`, `no` or `nn` (or `Astro.currentLocale` of
  one of them; region variants such as `nb-NO` too), instead of the Swedish fallback
  (`src/text/nb.json`), with Norwegian descriptions for the services. The package language is `nb`:
  `no` and `nn` are aliases for it, and the text carries `lang="nb"`. `privacy.json` accepts
  `policy_urls.nb`. The wording is pinned in `tests/unit/consent-terms.nb.json`.
  `CONSENT_VERSION` is unchanged: no visitor is asked again. The Norwegian text was written without
  a native speaker's review.
- Rollout tool (this repo only): `/no`, `/nb` and `/nn` folders count as Norwegian pages for `wire`,
  `lang` and verify step 10, and `personvern…` pages are found as the Norwegian privacy policy.

## 1.4.0

- New: German. The banner, the settings, the embed and widget placeholders and the privacy links
  speak German on pages with `lang="de"` or `Astro.currentLocale` `de` (`src/text/de.json`), with
  German names and descriptions for the services. `privacy.json` accepts `policy_urls.de`. The
  wording is pinned in `tests/unit/consent-terms.de.json`. `CONSENT_VERSION` is unchanged: no
  visitor is asked again. The German text was written without a native speaker's review (#163).
- The banner's titles ("Så mäter vi besök", "Vi använder cookies…", "Inställningar") are a bold
  16px paragraph, not an `h2`: the banner adds no heading to the page's outline, and a site whose
  theme gives headings a display font no longer draws the banner's title in it (#161). Markup only:
  the `CONSENT_VERSION` hash is unchanged.
- `PrivacyLinks`: a `justify-*` class from the host aligns the links (`class="justify-start
  md:justify-end"`); the component then sets none itself, so `justify-start!` is no longer needed.
  Without one they stay centred (#18).
- `ConsentEmbed` takes `class`, merged onto the box: `class="h-80 md:h-[420px]"` sizes it per
  breakpoint without a wrapper. A class that gives the box a definite height at every width
  (`h-80`, `min-h-64`, `h-[22rem]`) drops the default `16 / 9`, which would set the width from the
  height; `max-h-*`, `h-auto`, `h-full` or a breakpoint-only height keep it, so the box never loses
  its height once the placeholder is gone. An `aspect` the site passes is kept (#16).
- `lang` attributes: Swedish fallback text on a page in an unsupported language carries
  `lang="sv"` (banner, privacy links, placeholders), and English placeholders carry `lang="en"`, so
  screen readers use the right voice. An embed's own box gets none (#156, component part).
- Note for sites that style the banner: its titles are no longer `h2`, so a site rule such as
  `[data-consent-banner] h2` no longer matches them. They carry `[data-consent-title]`.
- Rollout tool (this repo only; not part of what sites install), #192:
  - `pr`: the test steps tick "Visa alltid" before "Visa", and a rerun on the tool's own open PR
    replaces its body (#143).
  - verify step 1 allows npm's `dev`/`optional`/`devOptional` resync on lockfile entries whose
    version and resolved URL are unchanged (#105).
  - fonts: refused when Google's css2 answer leaves out a requested family (#98).
  - wire adds the banner's daisyUI parts to a site's `include:`/`exclude:` list, refusing when the
    site uses one of those class names itself (#101, #90 §2).
  - wire: a map parent sized by an inline `aspect-ratio` is replaced like an `aspect-*` class, and a
    wrapper's `filter`/`opacity` moves onto the iframe (#90 §3, §4).
  - Screenshots wait for finite animations to end (#21); the one-off Visa check counts the page's
    iframes (#29); the "Visa alltid" check opens only pages known to have the service (#30); step 5
    finds clipping by any ancestor and says which part is cut (#32).
  - Languages (#156): detect finds a site's English and German pages (region folders included),
    `wire` and the new `run.ts lang` flow add `lang` to existing tags and `policy_urls.<lang>`, and
    verify step 10 fails an English or German page that shows the package's Swedish text. Step 10
    also runs in the update flow, so a site with `/en` pages whose shared layout has no `lang` will
    need it wired before its next update passes.

## 1.3.0

- New: a `youtube` service (category `external`, vendor Google Ireland Ltd).
  `<ConsentEmbed service="youtube" src="…" title="…" />` takes the URL an editor has: `watch?v=`
  (also `youtube.com` and `m.youtube.com`), `youtu.be/` (`?si=…` and all), `/shorts/`, `/live/`, or
  `/embed/` on `youtube.com` or `youtube-nocookie.com`. The iframe always loads
  `https://www.youtube-nocookie.com/embed/<id>` with the player's `allow` list, a start time
  (`t=90`, `t=1m30s`, `start=`) and a playlist (`list=`) are kept, and "Öppna i YouTube" links to the
  watch page. Shorts default to `9 / 16`. A URL with no video id (a channel, a bare playlist) shows
  "… kan inte visas." and a warning in the build or server log, and never fails the build.
- Consent works as for a map: "Visa YouTube" shows that one video and stores nothing, "Visa alltid
  innehåll från YouTube" stores a `youtube` grant, and the banner's "Externt innehåll" covers it.
  No new strings: the existing embed texts name the service.
- A video plays only when the visitor asks for it. Clicking "Visa YouTube" (with or without "Visa
  alltid") starts that video and moves keyboard focus into the player. A stored grant on page load,
  the banner, a grant from another tab, and the other videos "Visa alltid" loads neither autoplay
  nor take focus. Maps and calendars never do.
- New: an optional `poster` on every `ConsentEmbed`, the site's own image behind the placeholder
  instead of a grey box: an imported image (optimised through `astro:assets`) or a path to a file
  the site serves. It is darkened under white text, which keeps WCAG AA over any image, and has
  `alt=""`. A poster URL that matches a registry pattern (a YouTube thumbnail on `i.ytimg.com`, a
  Maps static image) would be requested before consent, so it throws at render: the build fails on a
  prerendered page, and an SSR page answers 500. The message names the page, the poster and its host.
- README: the accepted URL forms, the hosts a Content-Security-Policy or network allowlist needs
  (`www.youtube-nocookie.com` in `frame-src`; the player then fetches from `*.googlevideo.com` and
  `i.ytimg.com`), and a line for the site's privacy policy in Swedish and English.
- Consent terms: adding a service no longer needs a `CONSENT_VERSION` bump. Each entry in
  `consent-terms.json` and `consent-terms.en.json` is now `{ texts, services: { <slug>: <hash> } }`;
  changing the banner wording or an existing service's category, vendor or purpose still needs a
  bump. `CONSENT_VERSION` is unchanged (2), so no visitor on an existing site is asked again. A site
  that adds `youtube` to `privacy.json` gets a new consent version of its own (it hashes the listed
  services), so its visitors are asked once.
- Sites that do not use YouTube or `poster` are unchanged: Maps and Calendar embeds render the same
  iframe, open link and box as before, with no `allow` attribute. An explicit `href` or `aspect`
  prop still wins over the service's default.
- Rollout tool (this repo only; not part of what sites install): `detect` marks a site
  `needs-human` when it embeds YouTube outside `ConsentEmbed`, with a YouTube reason naming the file
  (a literal iframe, a script-built player, a thumbnail, a YouTube embed package). Links to YouTube
  are not hits; before this, any YouTube host, a footer link to a channel included, gave
  `tracker youtube`. `wire` does not convert YouTube.

## 1.2.2

- Fix: on a phone (under `sm`) the banner's text and buttons are 16px, not 14px and 12px: the notice
  and consent paragraphs, the buttons, the settings view's category and service rows. From `sm` up the
  sizes are as before. In consent mode "Avvisa" and "Acceptera alla" sit side by side and "Inställningar"
  spans the row below, so the banner stays at about 314px tall at 390px wide (294px before). The notice
  bar grows from 137px to about 177px. Classes only: the `CONSENT_VERSION` hash is unchanged.

## 1.2.1

- Fix: the notice banner's policy link said only "Läs mer" ("Read more" in English). Lighthouse's
  SEO audit `link-text` fails that phrase, which cost every page of a notice-mode site 8 SEO points
  (92 instead of 100). It now reads "Läs mer i integritetspolicyn" ("Read more in the privacy
  policy"). A unit test keeps it off Lighthouse's generic-phrase list.
- The consent banner's "Läs mer" (consent mode) is unchanged: its wording is part of the
  `CONSENT_VERSION` hash, and changing it would ask every visitor again.

## 1.2.0

- New: the banner, the embed and widget placeholders and the privacy links speak English. The four
  public components (ConsentBanner, ConsentEmbed, ConsentWidget, PrivacyLinks) take an optional
  `lang` prop; EmbedPlaceholder is internal and gets it from ConsentEmbed/ConsentWidget (`<ConsentBanner lang="en" />`; `en` and `en-GB` both
  give English). Resolution: the prop when given, else `Astro.currentLocale` when it is a supported
  language (sites with Astro's i18n need no wiring), else Swedish. An unsupported value such as
  `de` falls back to Swedish and never breaks a page.
- English text lives in `src/text/en.json` (same keys as `sv.json`), with English names and
  descriptions for the services. The banner's container carries `lang="en"` on English pages so
  screen readers switch voice; the privacy links root does the same.
- `privacy.json`: optional `policy_urls: { "en": "https://kund.se/en/privacy" }`. The English
  banner's "Read more" and the English privacy link use it, and fall back to `policy_url`.
  Validated like `policy_url`; only `en` is accepted.
- The English wording is pinned in `tests/unit/consent-terms.en.json`, the way the Swedish one is.
  `CONSENT_VERSION` is unchanged: no visitor is asked again, and a choice made on an English page
  holds on a Swedish one.
- Swedish-only sites are unchanged: no new config, and the markup and strings are unchanged (the client script carries the English texts too).
- Sites with English pages pass `lang` themselves for now; wiring by the rollout tool follows later.

## 1.1.7

- Fix: on Astro 6 (Vite 7), `astro dev` on a site failed with "Could not resolve
  virtual:astro-consent/config" as soon as a browser loaded a page. Vite pre-bundled the client
  script with esbuild, which can't see the integration's virtual module. The integration now
  excludes the package from `optimizeDeps`, so sites need no workaround (remove a site-level
  exclude once updated). Astro 7 (Vite 8) never had the error; there the package is now served as
  source instead of pre-bundled. Builds were never affected.
- `test:pack` now starts `astro dev` from the installed tarball, loads the page's scripts, and
  fails on a pre-bundling error, on any module that doesn't answer 200, or if the walk never
  reaches `virtual:astro-consent/config` (which only loads with the client script). The demo
  links the package, so the build tests could not see this. It passes `--ignore-lock` so Astro 7
  doesn't move the server to the background when an AI agent runs the script.

- Fix: `ConsentEmbed` checks that `src` belongs to its service, by host (#107). A `src` on another
  host (a CMS field holding another site's URL) used to load that site under the service's name
  after consent. It now renders "{title} kan inte visas." instead: no iframe, no "Visa", no link,
  nothing loaded. The build or server log names the page, service and host. Every map URL found on
  client sites (`www.google.com/maps/embed`, `www.google.com/maps`, `maps.google.com/maps`)
  passes.
- New string `embed.unavailable`. It is not part of the consent terms: `CONSENT_VERSION` is
  unchanged and no visitor is asked again.
- The package's zod range is `^4.3.6` (was `^4.6.5`), the floor Astro 6 itself depends on (#17).
  Installing or updating the package no longer lifts a site's zod as well, so its lockfile diff
  holds only the package. A unit test runs the `privacy.json` schema against exactly zod 4.3.6.
- `privacy.json`: `policy_url` must start with `http://` or `https://`, and `log_endpoint` with
  `https://`, checked by the package itself. zod 4.3.6 alone accepts `https:/kund.se`. A mistyped
  URL like that now fails the build on every zod version instead of shipping a broken link.

## 1.1.6

- Fix: on a phone (below `sm`) the notice banner is a bar flush with the bottom edge instead of a
  floating card: no side or bottom inset, no shadow, no radius, a top border only, tighter padding
  and room for `env(safe-area-inset-bottom)`. On the demo it covers 177px of a 390×844 screen
  instead of 210px (the card plus its 16px gap). The card hid content under a client site's hero
  (#131). "OK" stays full width (#116). The consent banner and every width from `sm` up are
  unchanged.
- Shorter notice text, on every width: "Vi mäter besök anonymt med Umami, utan cookies och utan
  personuppgifter. Ditt val sparas i webbläsaren." (was two longer sentences, four lines on a
  phone). With the bar layout the notice is 137px at 390px and 157px at 360px, down from 210px.
  The notice text is not part of the consent terms: `CONSENT_VERSION` is unchanged and no visitor
  is asked again.

## 1.1.5

- Fix: on a phone (below `sm`) the banner's actions are full width (`max-sm:w-full`), and stack.
  astro-starter's mobile full-width rule leaves `.btn-sm` out on purpose, so the notice banner's
  "OK" was 45px wide, a site-factory QA finding on every page of every site (#116). "Neka" and
  "Acceptera alla" keep identical classes.
- Fix: the embed placeholder's "Visa" button is full width below `sm` too, and its info text,
  "Visa alltid" label and "Öppna i" link are `text-base` (16px) there, `text-sm`/`text-xs` from
  `sm` up as before (#117). The box grows in normal flow on a phone, as before.
- Fix: `ConsentEmbed` with `aspect="auto"` renders no `style` attribute (`aspect-ratio: auto` is
  the browser default). A strict CSP that allows no style attributes (Astro's `experimental.csp`)
  blocked it and logged an error on every embed page (#103). Other ratios still render
  `style="aspect-ratio: …"`.
- No wording change: `CONSENT_VERSION` is unchanged and no visitor is asked again.

## 1.1.4

- Fix: the banner's settings toggles have an explicit boundary, `border-base-content/60` unchecked
  (like the placeholder checkbox since 1.1.3) and full `base-content` checked (as DaisyUI's
  uncoloured toggle has it). DaisyUI paints a checked `toggle-primary`'s boundary in the primary
  colour, which on a pale primary is under WCAG 1.4.11's 3:1 against the banner (1.6:1 for
  `#f5c518`). 1.1.3's toggle test measured the unchecked state only; it now measures both states
  on a pale primary (#52).
- Test: the fixed-bar test uses a placeholder phone number, not one copied from a client site.
- README: the contrast notes say z-99 for the banner, as it has been since 1.1.3.
- No wording change: `CONSENT_VERSION` is unchanged and no visitor is asked again.

## 1.1.3

- Fix: the banner's width is `max-w-[42rem]` instead of `max-w-2xl`. Tailwind 4 resolves
  `max-w-2xl` through a site's `--spacing-2xl` when the site defines one, which made the banner
  64px wide on a client site (#64).
- The banner is `z-[99]` instead of `z-50`, so a fixed site bar at z-index 50–98 (a mobile call
  bar on two client sites) no longer covers its buttons (#64). It stays below 100, so
  client sites' focused skip link (`focus:z-[100]`, ahead of the banner in the DOM) is still on
  top when a tall banner reaches the top of a small phone.
- The placeholder's "Öppna i …" link and the banner's "Läs mer" links are `text-base-content`, so
  a site's `a { color }` in `@layer base` can't lower their contrast (a client site, #64). This
  covers a link colour in `@layer base` only: unlayered site CSS still wins over the package's
  utilities. `PrivacyLinks` keeps following the site's footer colour on purpose.
- The placeholder's "Visa alltid" checkbox border is `border-base-content/60`, for WCAG 1.4.11
  (3:1 for a control's boundary). DaisyUI's default measured 1.5:1 on `bg-base-200` in the demo.
  The banner's settings toggles already passed 3:1 and are unchanged; e2e now measures both (#52).
- No wording change: `CONSENT_VERSION` is unchanged and no visitor is asked again.

## 1.1.2

- Fix: on Astro 6, `<ConsentWidget>` rendered its placeholder inside the inert `<template>`, so the
  page showed an empty box with no "Visa" button (the self-closed `<template … />` was left open;
  Astro 7 closed it). The template is now closed explicitly. Found by the rollout tool's `verify` on
  the first Elfsight site; `test:pack` now asserts on both Astro majors that the "Visa" button is
  live markup outside the template. `CONSENT_VERSION` is unchanged: no visitor is asked again.
- Test: pack-install proves the no-`<script>` slot check on Astro 6 and 7 (#27).

## 1.1.1

- A granted embed or widget inside another widget's slot now activates with it, on a grant or a
  one-off "Visa" on the outer one, instead of staying a placeholder until the next change (#28).

## 1.1.0

- New services `google-calendar` (ConsentEmbed; the open link is the embed URL) and `elfsight`
  (vendor Elfsight, SL).
- New `<ConsentWidget>`: same placeholder, one-off "Visa" and remember as ConsentEmbed; the script
  loads once per page. The build fails on an unlisted service, a foreign script host, an empty slot
  or a `<script>` in the slot (on SSR pages the request fails with a 500).
- `CONSENT_VERSION` 2: every visitor on every site is asked again after the site's next install
  (#19, #24).

## Unreleased: repo tool

Not part of the package (`files` is unchanged) and not a release.

- `ci/rollout/`: the rollout tool, `tsx ci/rollout/run.ts detect | wire | verify | pr | live |
  merge`, with its state in `<site dir>/.rollout/`. Exit codes: 0 ok, 1 error or STOP, 2 usage, 3
  a refused wire plan. See README, "Rollout tool".
- `wire` stops uncommitted, with recovery steps, when anything fails after the branch switch or
  when the install changed paths outside the plan, `package.json` and `package-lock.json`.
- `merge` reads the last 50 Coolify deployments per app and stops before merging when an app that
  follows `main` serves a host that is not in the report's domains (it has no live baseline).
- `detect` classifies `consent`, `notice` or `needs-human` (was `maps`; stored reports with `maps`
  still load) and records `services` and `widgets`. Elfsight is a service, recognised as one loader
  script plus empty `elfsight-app-<uuid>` divs in the same `.astro` file; every other Elfsight
  occurrence is a `needs-human` reason. Google Calendar iframes whose `src` resolves (a literal, a constant, a data file, call sites that agree) no longer block a site; a `.map()` or otherwise unresolved `src` is needs-human, 'unresolved iframe src' (#24).
- `wire` wraps Elfsight divs in `<ConsentWidget service="elfsight">`, removes the loader script,
  writes `privacy.json` from `report.services` (an existing one missing a service is refused),
  installs `^1.1.2` (1.1.0 and 1.1.1 render ConsentWidget wrongly on Astro 6), and wraps
  resolvable Google Calendar iframes like maps (#24).
- `pr` names each service in the PR body with its "Visa <name>" step. `verify` maps each route to the
  service of the first iframe on it with a CSS filter, measures the filter on the first embed of that
  service on the page (clicking it after the one-off check if it is not the first), and counts widget pages as embed pages.
- `verify` step 4 (consent-paths) checks "Visa alltid" per service: remembering S must activate S's
  embeds on another page (or a reload when no other page has S) and leave other services inactive.
  The one-off Visa check uses `[data-active]`, so it covers widgets. Maps-only sites behave as before.
- `verify` step 4 (and `live`, which runs the same check) also fails a one-off "Visa" whose loaded
  iframe's layout box is under 100 px wide or tall; widgets are not measured. `wire` refuses a map
  whose grid wrapper keeps a class with a scoped rule setting a `display` other than grid/none or a
  height that is not definite (a client site: `display: block` left the loaded map 0px tall).
- CI: the `e2e` job runs `verify --demo demo/dist-consent` after the consent demo build.
- `wire` self-hosts Sentry's browser bundle (GlitchTip error reporting, #93) in a last commit on
  `consent-banner` (`--no-sentry` skips it): `https://browser.sentry-cdn.com/8.55.2/bundle.min.js`,
  refused unless it hashes to the SRI Sentry publishes, written to `public/js/sentry-8.55.2.min.js`;
  each layout's jsDelivr URL (a 404) or Sentry CDN URL points there, its `integrity` and
  `crossorigin` cut. `detect` writes `report.sentry`; a load it cannot rewrite is a needs-human
  reason. browser.sentry-cdn.com and jsDelivr's `/npm/@sentry/` are no longer agreed script hosts.
  `verify` step 2 checks the committed bundle's hash and that no source still loads a CDN, and
  steps 3, 4, 9 and `live` count requests to either CDN before consent. The banner PR body says
  what the Sentry commit replaced. A preconnect or dns-prefetch link to the CDNs is cut with the
  loads, a `<script src>` without `is:inline` is refused, and an `async`/`defer` bundle whose
  `Sentry.init` runs first is noted (`initBeforeBundle`), not changed. A stored `report.json` from
  before needs `detect` again.
- `sentry <site dir>`: a fourth flow, `sentry-selfhost`, self-hosts Sentry's bundle alone on a
  site whose banner is live (the commit `wire` makes last), with its own PR body, state files and
  verify steps (1, 2, 3, 5, 7, 9; 8 when main self-hosts the fonts). Every flow refuses the others'
  open PRs and unmerged branches. `update` and `fonts` refuse while main still loads Sentry from a
  CDN (run `sentry` first), and `live post-merge` checks the deployed bundle (200 and the SRI) when
  main has it.
- `update <site dir>`: a third flow, `astro-consent-update`, moves a live site's lockfile to the
  latest release (only `package.json` and `package-lock.json`, one commit). It and the other two
  flows refuse each other's open PRs and unmerged branches (`others` in `FLOWS`); verify runs every
  banner step on it; the PR body lists the changelog entries in between and says when every
  visitor is asked again (`CONSENT_VERSION` changed).

## 1.0.2

- Fix: the banner and map buttons failed WCAG AA contrast on light or saturated primary colours
  (seen on three pilot sites). Inside the banner and `<ConsentEmbed>` only, `.btn-primary` text is
  now black or white, whichever the primary's WCAG relative luminance calls for (black above 0.1791,
  where black and white contrast equally; checked against every daisyUI theme and the pilot and
  pool themes, all AA). Browsers without relative-colour support keep the
  theme's own colour. Neka and Acceptera alla stay identical.
- Change: the map button reads "Visa {name}" (e.g. "Visa Google Maps") instead of repeating the
  embed's title, may wrap, and is described by the placeholder text through `aria-describedby`.
- Test: a consent-terms guard ties the banner and category wording and each service's category,
  vendor and description to `CONSENT_VERSION`. `CONSENT_VERSION` is unchanged (1): no visitor is
  asked again.

## 1.0.1

- Fix: the "Öppna i Google Maps" link for "Embed a map" URLs (`/maps/embed?pb=…`) opened the
  visitor's own location, because Google ignores `pb=` outside an iframe. It now searches for the
  place name in `pb` (`!1m2!1s…!2s<name>`), falls back to its coordinates (`!3d`/`!2d`), and to
  plain Google Maps when it has neither. Found in the live pilot, where most embeds use `pb=`.

## 1.0.0

First release.

- `consent()` Astro integration: validates `src/data/privacy.json`, serves it to components and the
  browser through one virtual module, injects the runtime once per page, and fails the build when a
  `<ConsentEmbed>` names a service that is not listed.
- `<ConsentBanner />`: Swedish, themed by the site's DaisyUI theme. Consent mode (Acceptera alla /
  Neka / Inställningar) when the site uses registry services, notice mode (OK) when it uses none.
- `<ConsentEmbed>`: click-to-load iframe with a placeholder, a per-service "Visa alltid" choice and a
  link that works without JavaScript.
  The link for Maps Embed API URLs is rebuilt from their parameters and never carries the API key.
- `<PrivacyLinks />`: footer link that reopens the settings, plus the policy link when configured.
- Script API: `hasConsent`, `onConsent`, `openSettings`; events `vm:consent-ready` and
  `vm:consent-changed`. A target the site has not declared in `privacy.json` logs one warning and is
  never granted. A service read through `hasConsent` counts as loaded, so withdrawing it reloads the
  page. The script API type-checks inside a site's own `tsc` / `astro check`.
- The build-time check follows embeds imported under another name and reads live markup only, so a
  commented-out embed does not fail a build.
- Service registry: Google Maps, Google Analytics, Google Ads, Meta Pixel.
- Withdrawal deletes the withdrawn services' first-party cookies and reloads once; other tabs follow.
- Optional `log_endpoint` beacon for a future central consent log.

Not supported: Astro view transitions (`<ClientRouter />`).

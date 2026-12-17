# Changelog

All notable changes to Drive Time are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the versions follow
[Semantic Versioning](https://semver.org) loosely while the project is 0.x.

## [Unreleased]

### Changed

- The app now lives at drive-time.opal42.com. The old drive-time.unit42.fr address keeps working.
- Error messages now say what went wrong: "offline" only when the device has no connection, and
  separate messages when the traffic service cannot be reached, answers with a server error, or
  refuses the request.

## [0.9.0] - 2026-12-04

### Changed

- Place suggestions come from TomTom's Orbis Places Search API instead of the previous-generation
  Search API, which raises the free monthly quota from 2,500 to 10,000 suggestions. The coordinates
  are fetched when you pick a suggestion, so a pick is briefly pending and a failure shows its
  message in the list. Category shortcuts such as "Restaurant" are no longer offered. The TomTom key
  needs the Places Search API product enabled.
- Everyone moves to the new default window (2 hours every 15 minutes), including people who had
  already saved settings in 0.7 or earlier. Their language is kept; the look-ahead and step go back
  to the default once and can be changed again in Settings.

### Security

- Development dependencies updated to clear all 19 Dependabot alerts (Vite 6.4, Vitest 5, Wrangler
  4.171, plus patched transitive packages: cross-spawn, ws, terser, minimatch, glob, tinypool). The
  shipped app and Worker code are unchanged; the affected packages only run during build and test.

## [0.8.0] - 2026-12-04

### Changed

- The default window is now 2 hours every 15 minutes (9 rows, down from 19). That halves the
  routing requests per refresh, so the free TomTom quota lasts about 2,200 refreshes a month
  instead of about 1,000, and the list fills in about 4 seconds. Settings still offer up to 4 hours
  and down to 5 minutes. People who already saved settings keep their window.

### Fixed

- TomTom QPS breaches no longer blank the whole list: the Worker retries a rejected request twice
  with a short jittered delay, and the browser spaces routing requests 400 ms apart instead of 250,
  because the free Routing limit (5 QPS) is shared by every visitor.
- The release workflow now extracts the changelog section without a regular expression, and
  Dependabot leaves major version bumps to deliberate upgrades.

## [0.7.0] - 2026-11-16

First public release.

### Added

- Public repository files: MIT licence, README with screenshots, changelog, contributing guide,
  security policy, code of conduct, issue and pull request templates, Dependabot, and a CI
  workflow that type-checks, tests, builds and checks formatting on every push.
- A release workflow that publishes a GitHub release from the matching changelog section when a
  `v*` tag is pushed.

### Changed

- The package is named `drive-time` and the Worker route is only `drive-time.unit42.fr`; the former
  `home-timer.unit42.fr` host is no longer attached.
- `PRODUCT.md` describes the Worker proxy instead of a user-supplied key.

## [0.6.0] - 2026-11-15

### Added

- Look-ahead (2, 3 or 4 hours) and step (5, 10, 15 or 30 minutes) in Settings, defaulting to 3
  hours every 10 minutes, capped at 25 rows.
- Live-traffic adjustment: rows are rescaled by the ratio of live to typical travel time, fading
  over about an hour, and the footer says when it is on.
- Tap a row to restart the list at that time, sticky column labels and Refresh, a "Go to best
  time" link, and a refresh when you return to the tab after more than 5 minutes.

### Changed

- The app is renamed Drive Time (it was Home Timer): UI, manifest, page metadata, social image,
  sitemap and robots.
- The answer, legend and footer reserve their height so nothing shifts when the best time
  appears, and the BEST and PEAK tags stay off the Min column.

## [0.5.0] - 2026-11-11

### Added

- Edit a saved Home or Work from the place shortcut list: a pencil button (or ArrowRight) reopens
  the search dialog titled "Change Home".

### Changed

- The traffic overhang animates in instead of flashing, and bars ease to the new shared scale when
  a slower trip arrives.

## [0.4.0] - 2026-11-11

### Changed

- Redesign with the Tarmac palette: neutral near-black, acid lime for actions and the best slot,
  red for the minutes traffic adds. Light theme follows the system.
- New type: Instrument Serif for the wordmark, answer and sheet titles, Schibsted Grotesk for the
  rest.
- Home and Work moved into the From and To dropdowns.
- "Leave at" opens a styled picker (day strip, hour and minute columns, past times disabled)
  instead of the native `datetime-local` input.

### Added

- New favicon, app and maskable icons, manifest colours, SEO metadata, social preview image,
  `robots.txt` and `sitemap.xml`.

## [0.3.0] - 2026-11-11

### Changed

- TomTom calls go through the Worker, so the API key is a Worker secret and never reaches the
  browser. The proxy forwards only the two calls the app makes, requires same-origin browser
  requests and rate limits per IP.
- Sample data shows until both places are chosen, instead of until a key is set.
- A bad or missing key now shows one "service unavailable" error with a retry action.

### Removed

- The API key field in Settings and its on-device storage.

## [0.2.0] - 2026-11-11

### Added

- Deployment to Cloudflare Workers with static assets and a custom domain, a `deploy` script and
  Workers Builds instructions.

## [0.1.0] - 2026-11-10

### Added

- Installable PWA that compares car travel time for nine departure times (a start time, then every
  15 minutes for two hours) using TomTom Routing with a future `departAt`, and calls out the best
  time to leave.
- Origin from device location or place search, destination search, Home and Work saved on the
  device, and a "Now" or "Leave at" start time.
- Night-first UI with cased road bars and an automatic light theme, in English and French.
- Paced, cached requests that fit the TomTom free tier.

[Unreleased]: https://github.com/LightSeek3r/drive-time/compare/v0.9.0...HEAD
[0.9.0]: https://github.com/LightSeek3r/drive-time/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/LightSeek3r/drive-time/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/LightSeek3r/drive-time/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/LightSeek3r/drive-time/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/LightSeek3r/drive-time/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/LightSeek3r/drive-time/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/LightSeek3r/drive-time/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/LightSeek3r/drive-time/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/LightSeek3r/drive-time/releases/tag/v0.1.0

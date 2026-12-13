# SWebNext library design

## Scope and direction

React web interface for browsing a self-hosted Usenet library. Keep scan-friendly
columns and full-library filters, but give content a readable, quiet presentation.
The MKVibe identity stays in the existing mark and restrained lime active states.
The library is the focal point; the marketing heading, description and promotional
card were removed at the user's request. No extra font or animation was added.

Reviewed with the apple-design skill. Apple foundations apply here; native macOS
navigation conventions do not. The user-requested theme toggle is retained.

## Findings and changes

- **High — readability:** the original compact list used 12px text and inherited
  smaller numeric styles. Titles/body are now 15px; numeric data, column headers
  and filters use 14px or larger. Regular and semibold weights carry hierarchy.
  `typography.md › Ensuring legibility`: “Use font sizes that most people can read easily.”
- **High — contrast:** muted text and actions now use explicit semantic colors in
  both themes, with measured ratios below. Read posts use a solid secondary color
  instead of opacity. Download status also has a checkmark, not only color.
  `accessibility.md › Vision`: “Convey information with more than color alone.”
- **Medium — hierarchy:** native disclosure holds advanced filters; sortable
  headings remain visible. Active-filter count is visible while collapsed.
  `layout.md › Visual hierarchy`: “Use progressive disclosure to make layouts cleaner and easier to interact with.”
- **Medium — controls:** bookmark and send controls use consistent 34px targets on
  desktop, 44px with coarse pointers; labelled checkboxes remain keyboard usable.
  All columns remain reachable through horizontal scrolling on narrow screens.
- **Craft:** replace orange stars, bright blue links and strong striping with
  bookmark outlines, bordered NZB actions and quiet row dividers. Removing the
  promotional card dedicates the space to the user's library and sync status.

## Tokens and measurements

Contrast calculated from sRGB relative luminance, not estimated from screenshots.

| Role | Light | Contrast on white | Dark | Contrast on #182438 |
| --- | --- | --- | --- | --- |
| Content | #202d3a | 14.02:1 | #eef3f8 | 13.95:1 |
| Secondary | #526277 | 6.23:1 | #bdc9d9 | 9.29:1 |
| Active accent | #476222 | 6.91:1 | #d1f377 | 12.46:1 |
| Control outline | #78869b | 3.70:1 | #6d7e95 | 3.76:1 |
| Surface | #ffffff | — | #182438 | — |
| Canvas | #f5f6f8 | — | #0d1624 | — |

Dark secondary text remains 7.81:1 on the hover surface #223149. These are token
pair checks, not a claim of a complete WCAG audit. Increased-contrast preferences
strengthen secondary text/dividers. Reduced-motion preferences remove transitions.
Typography retains DM Sans for content and Manrope for restrained display headings.
Browser zoom is supported; data columns scroll rather than disappear.

Regular width: sidebar | refresh / library count + exact sync / search / results.
Compact width: navigation / refresh / stacked count + sync / search / results.
Filters expand as an adaptive grid; the data table scrolls horizontally.

## Sources inspected

Local HIG references: accessibility, layout, typography, color, designing-for-macos,
lists-and-tables, buttons, dark-mode, cross-platform translation and design resources.
The official Apple Design Resources index was checked on 2026-11-08; it listed
macOS 27 UI kits and SF font resources. No Apple kit or font was downloaded or
embedded: the app keeps its own fonts and simple inline SVG icons.
https://developer.apple.com/design/resources/

Tradeoff: 52px rows show fewer posts at once than the former 28px rows, while
improving reading and pointer targets. Core sorting, filtering and NZB functions
remain intact. Full small-screen/200% zoom and screen-reader testing is not yet a
completed accessibility certification.

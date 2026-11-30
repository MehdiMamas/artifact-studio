# Screens and design handoff (read before building any screen, components or design frame)

Sources, all fetched 2026-11-30: Figma handoff handbook https://www.figma.com/blog/the-designers-handbook-for-developer-handoff/ ; Figma annotations https://www.figma.com/blog/annotations-in-dev-mode/ ; Miro https://miro.com/prototyping/design-hand-off/ ; Smashing https://smashingmagazine.com/2023/05/designing-better-design-handoff-file-figma ; https://justfigma.com/how-to-organize-a-figma-file-so-it-scales/ ; https://mantlr.com/blog/figma-file-structure-senior-designers ; https://www.designsystemscollective.com/shape-to-system-a-practical-figma-file-structure-for-building-a-design-system-from-scratch-63e1f1b72369 ; https://forum.figma.com/ask-the-community-7/why-is-figma-s-default-desktop-frame-1440px-which-one-should-we-choose-for-development-7340

## Sizes (CSS px viewports, never screen resolutions)
- Phone 414x896. Source: StatCounter mobile, fetched 2026-11-30, https://gs.statcounter.com/screen-resolution-stats/mobile/worldwide
- Desktop 1920x920. Source: ScreenSize.net 2026 viewport report, fetched 2026-11-30, https://zeli.app/story/49693226. 1920x1080 is a screen resolution, not a viewport: not used.
- Another device only when the product targets it, at its exact published viewport, declared on the design page (`data-device`, `data-viewport`, `data-source` https link). Never invented or rounded sizes.
- Every app screen exists as a Desktop frame and a Phone frame. A frame is exactly one viewport; a long screen scrolls inside it (fixed device frame, scrolling content), it is never a taller frame.

## Names
- Frame title: `Journey / Screen / State / Device`, four parts split by " / ", Device = Phone or Desktop. No pixels in names. Layer and element names are the names used in code.

## Screens page
- Journeys stacked vertically, one row per journey, a header frame first in each row (journey name, entry, exit, who). Phone and Desktop of a screen sit side by side.

## Components page
- Page `components` (or a frame with `data-components` on a one-page canvas): every component with each variant state labelled default, hover, focus, pressed, disabled, error, loading. Screens reuse these, never restyle.

## Tokens (design page)
- Three layers named as in code: primitive (raw values) -> semantic (role, e.g. text-muted) -> component (button-bg). Each with value, use, reason, contrast.
- Layout grid (columns, gutter, margin) and a 4/8pt spacing scale listed on the design page; the grid is toggleable on screens (a `data-grid` overlay a reader can switch on, off by default).

## Annotations
- Numbered pins in an overlay frame placed beside each screen (never on the screen frame itself). Few, meaningful: behaviour, rule, data source, a11y.

## Logic layer
- Per journey, a frame listing entry and exit, permissions, business rules, and responsive behaviour (what changes Desktop to Phone).

## Real-content stress states
- Each list or profile screen also exists with: long names, missing image, half-filled profile, many items, zero items.

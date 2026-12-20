---
name: Vesper
description: A one-person brief in a menu-bar panel. A watch dial's chapter ring, unrolled into a day.
colors:
  ground-dark: "#15171A"
  band-dark: "#1F2226"
  ink-dark: "#E9EAEC"
  ink-2-dark: "#A0A5AD"
  hair-dark: "#34383E"
  edge-dark: "#4B5058"
  index-dark: "#C6CAD0"
  hand-dark: "#8FB1E8"
  hover-dark: "#23272B"
  ground-light: "#EDEEF0"
  band-light: "#F9F9FA"
  ink-light: "#1A1C20"
  ink-2-light: "#555A62"
  hair-light: "#CDD0D5"
  edge-light: "#A9AEB6"
  index-light: "#3B3F46"
  hand-light: "#2D5BA6"
  hover-light: "#E2E4E7"
typography:
  headline:
    fontFamily: "-apple-system, \"SF Pro Text\", \"Helvetica Neue\", sans-serif"
    fontSize: "15.5px"
    fontWeight: 600
    lineHeight: 1.35
    letterSpacing: "-0.005em"
    fontFeature: "\"tnum\""
  body-lg:
    fontFamily: "-apple-system, \"SF Pro Text\", \"Helvetica Neue\", sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.45
    fontFeature: "\"tnum\""
  body:
    fontFamily: "-apple-system, \"SF Pro Text\", \"Helvetica Neue\", sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.45
    fontFeature: "\"tnum\""
  body-strong:
    fontFamily: "-apple-system, \"SF Pro Text\", \"Helvetica Neue\", sans-serif"
    fontSize: "13px"
    fontWeight: 600
    lineHeight: 1.45
    fontFeature: "\"tnum\""
  control:
    fontFamily: "-apple-system, \"SF Pro Text\", \"Helvetica Neue\", sans-serif"
    fontSize: "13px"
    fontWeight: 500
    lineHeight: 1.45
    fontFeature: "\"tnum\""
  title:
    fontFamily: "-apple-system, \"SF Pro Text\", \"Helvetica Neue\", sans-serif"
    fontSize: "13px"
    fontWeight: 600
    lineHeight: 1.45
    letterSpacing: "0.02em"
    fontFeature: "\"tnum\""
  label:
    fontFamily: "-apple-system, \"SF Pro Text\", \"Helvetica Neue\", sans-serif"
    fontSize: "11px"
    fontWeight: 600
    lineHeight: 1.45
    letterSpacing: "0.08em"
    fontFeature: "\"tnum\""
  caption:
    fontFamily: "-apple-system, \"SF Pro Text\", \"Helvetica Neue\", sans-serif"
    fontSize: "11.5px"
    fontWeight: 400
    lineHeight: 1.45
    fontFeature: "\"tnum\""
  scale:
    fontFamily: "-apple-system, \"Helvetica Neue\", sans-serif"
    fontSize: "11px"
    fontWeight: 500
    fontFeature: "\"tnum\""
rounded:
  panel: "12px"
  control: "6px"
  row: "5px"
spacing:
  xxs: "2px"
  xs: "4px"
  sm: "6px"
  md: "8px"
  lg: "12px"
  xl: "14px"
  inset: "18px"
components:
  panel:
    backgroundColor: "{colors.ground-dark}"
    textColor: "{colors.ink-dark}"
    rounded: "{rounded.panel}"
    typography: "{typography.body}"
    padding: "14px 0 12px"
    width: "420px"
    height: "568px"
  panel-light:
    backgroundColor: "{colors.ground-light}"
    textColor: "{colors.ink-light}"
  first-band:
    backgroundColor: "{colors.band-dark}"
    padding: "12px 18px 14px"
  first-band-light:
    backgroundColor: "{colors.band-light}"
  button-default:
    backgroundColor: "{colors.ink-dark}"
    textColor: "{colors.ground-dark}"
    typography: "{typography.control}"
    rounded: "{rounded.control}"
    padding: "0 14px"
    height: "28px"
  button-default-light:
    backgroundColor: "{colors.ink-light}"
    textColor: "{colors.ground-light}"
  button:
    backgroundColor: "transparent"
    textColor: "{colors.ink-dark}"
    typography: "{typography.control}"
    rounded: "{rounded.control}"
    padding: "0 14px"
    height: "28px"
  button-hover:
    backgroundColor: "{colors.hover-dark}"
  button-hover-light:
    backgroundColor: "{colors.hover-light}"
  row:
    backgroundColor: "transparent"
    typography: "{typography.body}"
    rounded: "{rounded.row}"
    padding: "4px 6px"
  row-hover:
    backgroundColor: "{colors.hover-dark}"
  row-hover-light:
    backgroundColor: "{colors.hover-light}"
  count-button:
    typography: "{typography.control}"
    padding: "9px 18px"
  field:
    backgroundColor: "transparent"
    textColor: "{colors.ink-dark}"
    typography: "{typography.body}"
    rounded: "{rounded.control}"
    padding: "0 8px"
    height: "28px"
---

# Design System: Vesper

Recorded from the chosen mockup, `ui/mockups/direction-c.html` (Direction C · Day scale, chosen by the owner on 2026-12-15). Every value here is read from that page as drawn. Where the page does not settle something, the rule below is marked **(decided)**. It is the only mockup kept; the two rejected directions and the comparison page are in commit 51ac0d5's history.

## Overview

**Creative North Star: "The Day Scale"**

A watch dial's chapter ring, unrolled into one straight scale from 07:00 to 19:00 that never changes length. Today's events stand on it as applied markers and a thin blued hand marks now, so the shape of the day reads before any words. Everything else is a quiet anthracite dial face: silver ink, one band for the one thing first, hairlines where a watchmaker would put a step in the case.

It is an Operate surface, opened many times a day, mid-task. Precision and restraint carry the brand: one typeface (the Mac's own), one accent (blued steel) used only for the hand, the focus ring and text selection, no shadows inside the panel, no colour for counts. Designed for the dark appearance; light is a silvered dial with the same structure. **(decided)** The panel follows the Mac's appearance setting (`prefers-color-scheme`); there is no in-app switch.

**Key Characteristics:**
- Fixed 420 × 568 pt panel, 12 pt corners, the same shape every time.
- One band (the First item) is the only raised surface; everything else sits on the ground.
- The day scale is a picture of the Today list, hidden from VoiceOver. The list is the source of truth.
- Blued steel appears in exactly three places: the now hand, the focus ring, text selection.
- Tabular figures everywhere.

## Colors

Anthracite and silver with one blued-steel accent; the light appearance is the same dial silvered.

| Role | CSS variable (as in the mockup) | Dark (designed for) | Light (supported) | Use |
|---|---|---|---|---|
| Ground | `--ground` | `#15171A` Anthracite | `#EDEEF0` Silvered Dial | Panel background; text on the default button |
| Band | `--band` | `#1F2226` Raised Band | `#F9F9FA` Raised Band | The First item's band only |
| Ink | `--ink` | `#E9EAEC` Silver Ink | `#1A1C20` Dial Ink | All primary text; the default button's fill |
| Second ink | `--ink-2` | `#A0A5AD` Brushed Ink | `#555A62` Brushed Ink | Date, section labels, "why" line, row meta, source line |
| Hairline | `--hair` | `#34383E` Case Step | `#CDD0D5` Case Step | 1 px rules: band edges, counts strip edges and divider |
| Edge | `--edge` | `#4B5058` Control Edge | `#A9AEB6` Control Edge | 1 px inset ring of non-default buttons |
| Index | `--index` | `#C6CAD0` Applied Index | `#3B3F46` Applied Index | The day scale: line, ticks, markers, hour numerals |
| Hand | `--hand` | `#8FB1E8` Blued Steel | `#2D5BA6` Blued Steel | Now hand, focus ring, selection background |
| Hover | `--hover` | `#23272B` Hover | `#E2E4E7` Hover | Hover fill on rows, non-default buttons, count buttons |

Text selection: background Hand, text Ground.

Contrast (WCAG 2 ratio from the hex values above, every text pair including hover): all pass AA. The lowest in each appearance is Second ink on the Hover fill, which is the row meta ("in 2 h 18") on a hovered row: 5.45:1 in light, 6.07:1 in dark.

### Named Rules

**The Blued Steel Rule.** The hand colour is used for the now hand, the voice bubble's thinking hand, the focus ring and selection, and nothing else. No links, badges, icons or counts in it.

**The No Alarm Rule.** No red, amber or green anywhere. Counts, failing sources and deadlines are plain ink. A failing source shows in the menu-bar icon's shape, not a colour.

## Typography

**Body Font:** SF Pro via the system stack `-apple-system, "SF Pro Text", "Helvetica Neue", sans-serif`. One family for everything.

**Character:** The Mac's own face, set small and exact, with tabular figures (`font-variant-numeric: tabular-nums`) on the whole panel so times and counts line up like a dial's numerals.

### Hierarchy

| Role (token) | Size / weight / line height | Tracking | Colour | Where |
|---|---|---|---|---|
| headline | 15.5 px / 600 / 1.35 | -0.005em | Ink | The First item's one line ("Reply to the venue…") |
| body-lg | 14 px / 400 / 1.45 | normal | Ink | The summary under the top line |
| body | 13 px / 400 / 1.45 | normal | Ink | Rows, "why" line (in Second ink) |
| body-strong | 13 px / 600 / 1.45 | normal | Ink | Event times in Today, area names in Needs you |
| control | 13 px / 500 / 1.45 | normal | Ink | Buttons, count buttons, the date (in Second ink) |
| title | 13 px / 600 / 1.45 | 0.02em | Ink | "Vesper" in the top line |
| label | 11 px / 600 / 1.45, uppercase | 0.08em | Second ink | Section labels: First, Today, Needs you · 3 (uppercase by CSS, written in sentence case) |
| caption | 11.5 px / 400 / 1.45 | normal | Second ink | The source line at the bottom |
| scale | 11 px / 500 | normal | Index | The day scale's hour numerals (SVG) |

### Named Rules

**The One Face Rule.** No second family, no italics, no sizes outside this table. Hierarchy comes from weight and the Second ink.

## Layout

The panel is a single column, 420 px wide (pt and CSS px are 1:1 in the web view). Content sits on an 18 px inset each side, so the text column is 384 px. Two parts run full bleed: the First band and the counts strip.

**Panel size (for the Mac shell):** **420 × 568 pt, corner radius 12 pt.** **(decided)** The window is fixed at that size. When content is taller (five Needs you rows, a long summary, alerts), the panel scrolls vertically inside the window with the system overlay scroll bar; nothing is cut, shrunk or reflowed. **(decided)** With a classic scroll bar (shown when a mouse is connected) the layout stays 420 wide: the bar sits over the right inset, and nothing scrolls sideways.

Vertical recipe, top to bottom, as drawn:

| Part | Values |
|---|---|
| Panel | padding 14 px top, 12 px bottom, 0 sides |
| Top line | inset 18; "Vesper" left, date right, baseline-aligned |
| Alerts **(decided)** | inset 18; margin-top 8 px; `body` in Ink, one per line, below the top line and above the summary. A lost connection to the core is the first line |
| Summary | inset 18; margin 8 px top, 12 px bottom |
| First band | full bleed; padding 12 px top, 18 px sides, 14 px bottom; 1 px Hairline top and bottom |
| Section label | margin 0 0 6 px |
| "Why" line | margin-top 2 px |
| Action row | margin-top 12 px; gap 8 px |
| Section (Today, Needs you) | inset 18; margin-top 14 px |
| Day scale | 384 × 36 px; margin 2 px top, 4 px bottom |
| Row | padding 4 px 6 px, pulled 6 px into the gutter each side (text stays on the 18 px inset); row height about 27 px |
| Today row grid | columns 46 px · 1fr · auto (time · title · meta) |
| Needs you row grid | columns 70 px · 1fr (area · line) |
| Counts strip | full bleed; margin-top 14 px; two equal columns; 1 px Hairline top, bottom and between; each button padding 9 px 18 px, text centred |
| Source line | inset 18; margin-top 10 px |

## Elevation & Depth

Flat inside. Depth comes from one tonal step (Ground to Band) and hairlines, never from shadows. The only shadow in the mockup is the panel's own, standing in for the window:

- Dark: `box-shadow: 0 14px 34px rgba(0,0,0,.45), 0 0 0 .5px rgba(255,255,255,.14)`
- Light: `box-shadow: 0 14px 34px rgba(0,0,0,.22), 0 0 0 .5px rgba(0,0,0,.25)`

**(decided)** In the app, the native window draws the drop shadow and clips the 12 pt corners; the web view fills the window and draws no outer shadow. The 0.5 px edge ring is drawn by the page as an inset ring on the panel root: `box-shadow: inset 0 0 0 .5px rgba(255,255,255,.14)` (dark) or `rgba(0,0,0,.25)` (light).

**The One Band Rule.** Only the First item sits on Band. No other card, box or raised surface in the panel.

## Shapes

Three radii, nothing else: the panel at 12 px, buttons at 6 px, row hover fills at 5 px. Rules are 1 px Hairline, full bleed. The day scale's markers are square-ended 4 px bars; the now hand is a 1.5 px line with a 2 px-radius round head.

## Components

### Buttons

Quiet, exact, with one default that is visibly the default.

- **Shape:** 28 px tall, padding 0 14 px, 6 px radius, `control` type.
- **Default** (first in every action row, triggered by Return): fill Ink, text Ground, no ring. Hover does not change it.
- **Other actions:** transparent, text Ink, 1 px inset ring in Edge (`box-shadow: inset 0 0 0 1px var(--edge)`). Hover: fill Hover.
- **Cursor:** `cursor: default` (the arrow), never the pointing hand. The same on rows and count buttons. This is a native Mac panel, not a web page.
- **(decided)** No pressed style and no disabled style; the mockup draws neither.
- **(decided)** Tab reaches every button, in document order, with the Mac's default keyboard setting: each button sets `tabIndex={0}`, because WebKit's Tab otherwise skips buttons.
- **Order:** default first, left to right, at most three. The layout per surface is code: `ui/src/actions.ts`.

### Rows (Today, Needs you, and every list)

- Needs you and list rows: the whole row is one button, `cursor: default`. Hover: fill Hover, 5 px radius. No dividers between rows.
- **(decided)** Today rows are plain rows, not buttons, with the same grid and padding and no hover, because a calendar event opens nothing.
- Today: time in `body-strong`, title in `body`, meta ("in 2 h 18") in Second ink, right-aligned. **(decided)** The minutes are always two digits: "in 3 h 05".
- **(decided)** An item whose subject is empty or only white space is titled `(No subject)` (the core sets it in the view; the stored subject is unchanged).
- Needs you: area in `body-strong`, line in `body`.

### Counts strip

Two equal buttons, "Handled · 41" and "Can wait · 17", `control` type, centred, divided by a Hairline. Hover: fill Hover. The numbers are plain Ink.

### Focus ring

`outline: 2px solid var(--hand); outline-offset: 2px;` on `:focus-visible`, plain CSS, never animated, never removed. As drawn, the First item's default action (Open) holds focus and shows the ring when the panel opens.

### Opened item and lists **(decided)**

The opened mail or task, and the Handled and Can wait lists, are not drawn in the mockup. They reuse the parts above (section label, rows, action row with the default first) on the same Ground, inside the same 420 × 568 window. Nothing new is introduced for them, except one control: a `Back` button at the left of the top line, in `control` type with no ring, Hover fill and a 5 px radius, pulled 6 px into the gutter like a row. Escape does the same.

### Ask **(decided)**

Not drawn in the mockup. One box asks about mail, calendar, TodoHD, Truth and Dynasty, and one screen shows the answers. Both are built from the parts above; nothing new is introduced.

- **The box.** A Field (see Form controls) across the main panel's 18 px inset, 14 px under the counts strip, with the source line and Settings 10 px under it; it is there before the view has loaded too. No label and no button: the placeholder `Ask about mail, calendar, TodoHD, Truth or Dynasty`, in Second ink, is also its name for VoiceOver. Return asks and opens the ask screen. The field refuses an empty question or one of only spaces, and takes at most 2000 characters. Opening the panel leaves focus on First's default action, not on the box.
- **Type-to-ask.** A printable key pressed on the main panel goes into the box, which takes focus with the caret at the end. It does not when focus is in a text field, text area, select or editable text, during input-method composition, with Command, Control or Option held, or for Space and any key that is not one character (Return, Escape, Tab, the arrows), so those keep their jobs. A focused button does not stop it.
- **The screen** (`#/ask`). Back at the left of the top line, and Escape, go to the main panel. Each question and its answer are a block on the 18 px inset with 14 px above it: the question in `body` Second ink; 4 px under it the answer in `body-lg` Ink, or a failed answer (a sentence such as "I could not reach Truth.") in `body` Ink; then the source line in `caption` Second ink ("From your mail and Truth", "From Dynasty"); then up to three mails the answer names, as Needs you rows that open the mail. While a question runs, its block shows the question and `Looking it up.` in `body` Ink, a `role="status"` line. The newest block scrolls to the top of the panel at once, with no scroll animation.
- **The follow-up box** is the same Field at the foot, 14 px above it, with the placeholder `Ask a follow-up`. While a question runs it is inert (`aria-disabled`, no visual change). A question that was answered empties it, unless other text was typed while it ran, and the box takes focus when the answer arrives, without scrolling the answer away. A question that could not be sent (the core is answering another, or cannot be reached) shows its sentence under the box in `body` Ink and keeps the text.
- **A prepared change.** When the owner asks for a change, Vesper prepares it and shows it in the same block, between the answer and the source line, with nothing new drawn: the change's sentence, 8 px under the answer, in `body` `font-semibold` Ink (the app's own words, never the model's); the hint `Say yes to do it, or no to leave it.` 4 px under it, in `caption` Second ink; then the buttons, 12 px under, in a row 8 px apart that wraps. The hint shows only on the newest block, while no question is pending and the change is waiting, because only then does a spoken or typed yes count. Two buttons show while the change is waiting, including on an older block: the default button (`btn-default`) with the change's own action as its label (`Assign task`), then `Not now` (`btn`). A long action label wraps inside its button, which grows past the usual 28 px height, and a long row wraps below the first button; the Ground and Ink stay as for every button. While a question or a decision is running both buttons are `aria-disabled` and look the same. Once the change is done, left, replaced or failed, or its conversation has ended, the sentence stays and the buttons and hint go. Pressing a button, or saying or typing yes or no, adds a block: the question line shows what was pressed or said, and the answer is the result. A done or left result reads as any answer, in `body-lg` Ink; a failed result is in `body` Ink, and the sentence for a change that is no longer waiting shows under the box like any refused question. After the press the box takes focus again, without scrolling, since the button that had it has left the page. If the question was spoken, the answer, the sentence and the hint are spoken as they show.
- **Motion:** the newest answer arriving, a change card with it, runs `enter`. The first load, the running question and older answers never move, and neither do the buttons. Under Reduce Motion nothing animates.
- **Voice.** While Control-Option-Space is held, the heard words fill the visible box, which is `readonly` for that time. A `role="status"` line under the box says `Listening.` in `body` Ink, or one of the five voice sentences (the form status-line pattern: always present, no space while empty; typing clears a sentence). On any screen other than the ask screen, the panel returns to the main panel. Nothing moves, and nothing sounds. This is for a hold with the panel open. With the panel closed, the held key shows the voice bubble (below) and does not open the panel. **Hey Vesper.** Saying "Hey Vesper" starts the same question without the key, when Settings has `Listen for "Hey Vesper"` on and a voice registered. It looks as a hold does: with the panel open the words fill the box under the same `Listening.` line; with it closed the voice bubble shows. A voice that is not the registered one gets nothing: no sound, no bubble, no sentence. A hands-free question that fails leaves the bubble quietly and opens no page; the voice sentences above are for a held key.

### Draft **(decided)**

Not drawn in the mockup. A reply draft in the owner's way of writing: a section on the opened mail and a caption on its row. Built from the parts above; nothing new is introduced.

- **The section.** Under the last message, cut off like a message: margin-top 14 px, a full-bleed 1 px Hairline, 12 px above the label, on the 18 px inset. The section label `Draft` (a heading for VoiceOver), then the draft as it will go in `body` Ink, plain text with its line breaks kept and long words broken. It is shown without the signature and the quoted message that Put in Drafts adds.
- **The lines under it**, each 8 px below the one before: `This draft answers an earlier message in this conversation.` when a newer message from someone else has arrived since it was written, then `Fill in the parts in square brackets before you send.` when the draft holds anything in square brackets, both in `body` Second ink. Last, the section's one status line, a `role="status"` line in `body` Ink, always present and taking no space while empty: the answer to the last change asked from the box, else `In Drafts. Send it from your mail app.` once the draft is in Drafts.
- **No draft to show.** The section holds only its label and one sentence in `body` Second ink: `I could not write a draft for this mail.` or `I have reached this month's AI spend limit, so I wrote no draft.` A task, or a mail with no draft and nothing to say, has no section.
- **Where the actions sit.** While a draft waits (not yet in Drafts, older or not), the opened mail's action row leaves the top block and sits inside the section, 12 px under its last line: `Put in Drafts`, `Done`, `Later`, `Ignore`, with `Put in Drafts` the default, filled and focused when the mail opens. Otherwise (in Drafts, a sentence, or no section) the action row stays under the summary as on any opened mail: Done, Later, Add to TodoHD, Ignore. A newer draft brings `Put in Drafts` back. `Put in Drafts` keeps the mail open; a refusal shows its sentence under the buttons in `body` Ink. `Open in mail app` stays where it is.
- **The box.** The opened mail ends with the ask box (the Field from Ask), 14 px under the last part, with its own status line under it (`Looking it up.`, `Listening.` or a voice sentence) and any failure's sentence in `body` Ink. Its placeholder, also its name, is `Ask, or say how to change this draft` when the mail has a draft, otherwise the main panel's `Ask about mail, calendar, TodoHD, Truth or Dynasty`. A change to this draft keeps the mail open: the new draft replaces the old and the answer shows on the section's status line. Any other question opens the ask screen. Type-to-ask works here as on the main panel.
- **Draft ready.** The First item and a mail row whose draft waits for the newest message show `Draft ready` after the subject, 6 px after it, in `caption` Second ink (regular weight after the First item's headline), never broken across lines.
- **Motion.** A draft that arrives after the mail opened, or whose text changes, runs `enter` on the section. One already there when the mail opens arrives with the screen. Under Reduce Motion nothing moves.

### Weekly review **(decided)**

Not drawn in the mockup. What Vesper learned from the owner's corrections, with up to three suggested rules to answer. Built from the parts above; nothing new is introduced.

- **The section.** On the main panel after Needs you and before the Handled · Can wait strip: on the 18 px inset, 14 px above, the label `What I learned this week` (a heading for VoiceOver). Each line of the review in `body` Ink. It shows while a suggestion is open, and for 12 hours after the review was written.
- **A suggestion.** 8 px below the line before it: the question in `body-strong`, 2 px under it the evidence in `body` Second ink, then `Yes` and `No` as non-default buttons 8 px apart, 12 px under the evidence (the action row's gap). They are never filled: the one default stays with First. Each button is described by its own question. Buttons are inert while their answer is sent (`aria-disabled`).
- **The status line.** One `role="status"` line under the section in `body` Ink, always present and taking no space while empty, so it outlives the section the last answer removes: `Added. You can remove it in Settings.` after Yes, `I will not suggest it again.` after No, or a refusal such as `This suggestion is no longer open.`
- **Copy.** Counts: `Mistakes: {n} in {m} mails: {a} shown that did not need you, {b} hidden that did.`, then ` Last week: {n2} in {m2}.` when an earlier review exists. Otherwise one of `Not enough to learn from yet.`, `I have reached this month's AI spend limit, so I did not review this week.`, `I could not finish this week's review. I will try again next Sunday.`, `I found no rule worth suggesting this week.` The question is the rule with its final `.` made `?`; the evidence says how many corrections point to it and how it did on past mail (`Tested on {t} past mails: fixes {f}, breaks {b or "none"}.`).
- **Motion.** An answered suggestion runs `exit`, then goes. The section arriving on a panel that is already open runs `enter`; one there at first load does not move. Under Reduce Motion nothing moves.

### Voice bubble **(decided)**

Not drawn in the mockup beyond the bezel's look (`ui/mockups/bubble-look.html`, option A). A held Control-Option-Space with the panel closed shows a small round bezel under the menu-bar icon instead of the panel. It is built from parts above; no new colour or token.

- **The window.** Its own borderless window, 64 × 72 pt: the 64 pt bezel with an 8 pt clear margin above it, so the bezel sits 8 pt below the icon. It is centred under Vesper's icon on the icon's screen and placed by the panel's own rule; when the icon's frame cannot be used (a hidden menu bar, a full-screen Space) it takes the panel's top-right corner. The window draws a drop shadow, as the panel's does. It never becomes the key window and never brings Vesper forward, and a click on it works without first activating the app.
- **The drawing.** One inline SVG, 64 × 64 pt, in the Mac's appearance like the panel. A Ground disc with the panel's 0.5 px edge ring. A ring of 60 ticks in Index, every fifth (the hours) longer and heavier, so at rest it sits like a watch's chapter ring. A small Index dot at the centre. No new colour: Ground, Index, Hand and the 0.5 px edge ring are the panel's own.
- **The hand.** Hand colour, a thin line from the centre to the ring with a small round head, the same drawing as the day scale's now hand. It shows only while Thinking. This is the bubble's use of the Blued Steel Rule.
- **The voice.** Each tick has a short extension inside the ring and another outside it, both at zero length at rest. Listening grows the inner ones, Speaking the outer ones, each from the ring's edge. Every tick follows the same voice level times a slowly drifting per-tick factor, so the ring ripples rather than pulsing as one. They reach about a third of the radius at most. At most 30 level updates a second reach the page. The Mac's own voice gives no loudness, so its outer ticks breathe, a slow even swell and fall of about 2 s each way, for as long as it speaks.
- **The five states.**

| State | When | What it shows |
|---|---|---|
| Hidden | No spoken question in progress | Nothing |
| Listening | From the microphone coming on (not the press) until the owner lets go | The bezel enters. Ticks reach inward with the owner's voice |
| Thinking | From the final words until Vesper starts speaking | The ticks rest. The hand sweeps round like a chronograph's seconds hand. After 75 s with no answer it goes to Done |
| Speaking | From the first sound of the answer until the speaker is idle | Ticks reach outward with her voice. The hand is gone |
| Done | She finished, or the answer was not spoken (the speech gate refused it) | The ticks rest, still, for 6 s, then the bezel leaves |

- **Clicking it** shows the panel on its current page (it does not reload, so a question being answered is not cut off) and hides the bubble. It works in every state. The bubble then stays hidden until the next hold, even if Vesper starts speaking. Opening the panel any other way also hides it.
- **The key.** A tap with the panel closed opens the panel on key-up, never on key-down; a hold never opens it. A hold while she is speaking stops her and shows the bubble, and goes back to Listening.
- **No bubble.** None for a typed question, a notification, or a hold that begins with the panel already open (the panel is in front and the words fill its box). A voice sentence (`I did not hear anything.`, the microphone and speech-model sentences) hides the bubble and opens the panel with the sentence under the box.
- **The wake sound.** When "Hey Vesper" passes its first voice check, one soft sound plays: the macOS system sound Tink (no file of Vesper's), under 0.3 s, quiet, through the same output as her voice at the system volume. It plays once, as the bezel enters, and only while `Speak answers` is on, because a sound that leads to a silent answer would confuse. A refused voice gets no sound and no bubble. Apart from her voice it is the only sound Vesper makes, and it moves nothing.
- **Motion.** All Anime.js 5, opacity and transform only, no bounce, no spring.

| Moment | Motion |
|---|---|
| Enter (Listening begins) | `enter`: 200 ms `outQuart`, opacity 0 → 1, translateY 4 px → 0 |
| Leave (end of the linger, or a click) | `exit`: 140 ms `outCubic`, opacity 1 → 0 |
| A tick following the voice | Each new level animates the extension's `scaleY` over 90 ms, `outQuad` |
| The hand | Fades in over 200 ms `outQuart` and turns once every 2.4 s, linear, looping, from 12 o'clock when Thinking begins. It fades out over `settle` (240 ms `outQuart`) when Speaking or Done begins, not only stops |
| Extensions at rest | Return to zero over `settle`: 240 ms `outQuart` |

- **Reduce Motion.** Nothing moves. The bezel appears and leaves at once. Listening and Speaking show the ring at rest. Thinking shows the hand standing still at 12 o'clock, and it is gone at once in Speaking and Done.
- **Focus ring.** The focus ring is Hand, instant, as everywhere, but sits inside the bezel (2 px, round, `outline-offset: -2px`) because the 64 × 72 window clips anything drawn outside the bezel.
- **VoiceOver.** The bubble is one button named `Show the answer`. A `role="status"` line announces `Listening.`, `Thinking.` and `Speaking.` as each begins. Those words are announced only, never drawn.

### Settings **(decided)**

Not drawn in the mockup. The way in is a `Settings` button at the right of the panel's foot, on the source line's baseline: `control` type in Second ink, no ring, Hover fill, 5 px radius, pulled 6 px into the gutter like Back. It is always there, including before any source has been read, when the source line is empty. The screen has Back and Escape like the opened item, then "Settings" in `title` type, then twelve sections in this order, each with a section label and 18 px above it: AI key, Mailboxes, Areas, What matters now, Rules I learned, How you write, Times, TodoHD, Truth, Dynasty, Voice, Setup. How you write holds one block per mailbox, 8 px under the section label and 14 px apart: the mailbox's label in `body-strong`; 4 px under it Vesper's note in `body` Ink (read-only, its line breaks kept) with `Written ` and the date line (`Fri 18 Dec · 06:40`) under it in `caption` Second ink; when the mailbox has too little sent mail, `Not enough sent mail to learn from yet.` in `body` Ink, under any older note; nothing while a first note is still to come. Then one form: the label `Your own rules for this mailbox` across both columns, a four-row text area across both columns under it, the hint `I never change these, and they win over my note.` in `caption` Second ink, and `Save rules`. Truth holds two forms: its `Address` with `Save address`, and a six-digit `Link code` (a plain text field marked numeric, not a secret) with `Link Truth`, the hint "In Truth, open Settings, then Link Vesper, and type the code here." under it in `caption`; a good link shows `Linked.` where other forms show `Saved.` and empties the field, and the key Truth sends back goes only to the Keychain. Dynasty holds the same two forms as Truth, from one shared section: its `Address` with `Save address`, and a six-digit `Link code` with `Link Dynasty`, the hint "In Dynasty admin, open Settings, then Link Vesper, and type the code here." under it in `caption`, and the same `Linked.`; a key that cannot be saved shows "Dynasty gave me a key, but I could not save it. Get a new code in Dynasty admin and link again." Rules I learned lists the accepted learned rules as plain rows in `body` Ink, each with one `Remove` button at the right that takes the rule off at one tap (no question first); with none, `None yet. I suggest rules with the Sunday evening brief.` in `body` Ink; a failed load or removal shows its sentence under the section label. Its lists (mailboxes, areas) are plain rows with one `Remove` button at the right; a mailbox row uses the Needs you grid (area 70 px in `body-strong`, then the address), and under the address, on a second line, its one renewal button (`New password`, or `Sign in again` for a sign-in mailbox) with `Remove` at the right. `New password` opens a one-field form under the row; `Sign in again` opens the browser at once and shows its status line under the row. Voice holds one form: a `Voice` select (the Genesis voices by name when Genesis is running, the saved voice always, then `The Mac's voice`), the checkboxes `Speak answers` and `Speak notifications`, each with its hint under it in `caption` Second ink, the two "Hey Vesper" rows (below), and `Save voice settings`. Setup is a sentence and, until setup is finished, one non-default `Finish setup` button under it. It scrolls inside the panel like any long content.

- **"Hey Vesper" rows** (in the Voice form, after `Speak notifications`). `Your voice` is a plain `body` label; its field column holds buttons that act at once (they are not the form's one button and need no `Save voice settings`). With no voice: the non-default button `Register my voice`. With one: `Registered.` in `body` Ink, then `Record again` and `Remove my voice`, on one line, 8 px apart. Nothing shows in the field column until the Mac has answered. Its hint, in `caption` Second ink: `Only a registered voice can wake Vesper. The recording is used once to make a voice print, then deleted. The print stays on this Mac.` Registering takes the place of the buttons, with no new screen: `Sentence N of 5.` in `caption` Second ink, the sentence to read aloud under it in `body-strong` Ink, and under both a `role="status"` line in `body` Ink (the form status-line pattern) saying `Listening.` while the Mac records, or the Mac's refusal, `I did not hear enough. Read the sentence again.`, with two non-default buttons, `Try again` and `Cancel`, 8 px under it. Each sentence is recorded as soon as it shows and the next follows by itself; a refused one stays until `Try again`. After the fifth the voice is saved and the buttons return with `Registered.`. Focus moves to each sentence as it shows, and when registering ends to `Record again` or `Register my voice`. Nothing moves and nothing sounds. `Listen for "Hey Vesper"` is a checkbox like the others, native disabled (it is not drawn differently) until a voice is registered; `Remove my voice` also unticks it and saves it off. Its hint, in `caption` Second ink: `Vesper listens on this Mac's microphone, so the orange microphone dot stays on. Not during calls. On battery, she stops after 30 minutes away.` Under the hint, 4 px, a `role="status"` line in `body` Ink, with no space while empty (all is well), or one of three sentences: the microphone is not allowed, the Mac's own microphone cannot be used, listening stopped after repeated errors. Saving the form sends the box as `listenForWakePhrase` and reads the line again.
- **Removing a mailbox takes two steps.** The first `Remove` replaces the row's button with the sentence "This removes the mailbox and its mail from Vesper. Nothing changes in the mailbox itself." in `body` Ink and two non-default buttons, `Remove` and `Keep`, both described by the sentence (`aria-describedby`); focus moves to `Keep`. `Keep`, or Escape, puts the row back and does not leave Settings. Removing an area stays one tap.
- **Unsaved text is kept.** What was typed, chosen or ticked in a field and not saved is still there when Settings opens again, until it is saved or the app quits (memory only). Secret fields are never kept.
- **Mailbox kinds.** `Address and password` asks for Server, Port and Password. `Microsoft sign-in` asks for a `Client id` instead, and `Google sign-in` for a `Client id` and a `Client secret`; the client id is filled in from the settings. `Add mailbox` then opens the sign-in in the browser, and the status line under the button reads `Waiting for you to sign in in your browser.` while the button is inert. The sign-in runs on if Settings closes; Settings shows how it ended when it opens again.

### Form controls **(decided)**

Built only from the tokens above; nothing new in colour, type or radius.

- **Field** (text, password and number fields, the text area, the select): 28 px tall (the text area by its rows), padding 0 8 px (6 px top and bottom on the text area), 6 px radius, transparent on Ground, `body` type in Ink, a 1 px inset ring in Edge like a non-default button. No hover fill, no pressed or disabled style. Number fields show no spin buttons. The select is drawn as a field too, with its own up-and-down chevron (8 × 12 px, 1.25 px stroke in Second ink, 8 px from the right edge); its menu is drawn by the system.
- **Checkbox** (`Speak answers`, `Speak notifications`): a 16 × 16 px box, 6 px radius, transparent on Ground, the same 1 px inset Edge ring as a field. Ticked, it shows a check in Ink (a 1.5 px round-capped stroke in a 12 px square, centred); it appears at once, with no motion and no fill change. The label sits in the label column like any field's, and the box at the left of the field column; the whole label toggles the box, and Space does when it has focus. A hint under it is `caption` in Second ink, in the field column, tied by `aria-describedby`. The cursor is the arrow. No hover, pressed or disabled style. An unticked box is saved as `false`.
- **Focus:** the Focus ring above, on `:focus-visible`, instant.
- **Cursor:** the arrow on buttons, rows and the select. Text fields keep the text cursor, because they take typing.
- **Form layout:** a two-column grid, labels 148 px in `body` Ink, fields in the rest; 12 px between the columns, 8 px between rows. Short fields (times, counts, amounts) are sized to their content, 64 to 96 px. A unit or joining word ("rand", "to") follows in Second ink. A hint under a field is `caption` in Second ink.
- **One button per form**, a non-default button under the fields in the field column, named for what it does ("Save key", "Add mailbox"). Return in a field submits its form. None is filled: Settings has no single first thing, so the filled default stays with action rows.
- **Rhythm:** the first form after a section label starts 8 px below it; a form after another form or a list, 14 px.
- **While saving,** the button is inert (`aria-disabled`, no visual change). Under that button, in `body` Ink, a failure shows its sentence and a success shows `Saved.` (a `role="status"` line, always present and taking no space while empty); either goes when the form is edited again.
- **Not blank:** a field that must hold something refuses an empty value or only spaces through the browser's own validation (`required` and `pattern`), with no sentence of ours. A new area is trimmed, and one already listed is refused with "That area is already listed."
- **Secrets** (AI key, mailbox password, TodoHD token, Google client secret): `type="password"`, `autocomplete="off"`, empty when the screen opens and emptied once saved. The AI key and the token are trimmed and may not be blank; a mailbox password is sent exactly as typed, but never empty; the Google client secret is trimmed, and left empty it keeps the stored one. Settings never says whether a secret is stored, because the interface cannot read one.

### Day scale (signature component)

An inline SVG, `viewBox="0 0 384 36"`, drawn at 384 × 36 px in Index colour (`currentColor`), `aria-hidden="true"`. Fixed range **07:00 to 19:00**, 12 hours, **32 px per hour**.

Position of a time `t` (hours since 07:00, fractional): `x = 0.5 + 32 × t`.

| Part | Geometry |
|---|---|
| Base line | `M0 20.5H384`, 1 px, opacity 0.45 |
| Hour ticks (13) | at x = 0.5 + 32n for n = 0…11, and the 19:00 tick at x = 383.5 (pulled 1 px inside the box); from y 13 to y 20.5 (7.5 px), 1 px |
| Half-hour ticks (12) | at x = 16.5 + 32n; from y 17 to y 20.5 (3.5 px), 1 px, opacity 0.6 |
| Hour numerals | 08, 10, 12, 14, 16, 18 (two digits, no colon); `scale` type; centred on their tick; baseline y = 33 |
| Event marker | a 4 × 14.5 px bar, `y = 6`, centred on the event's start: `x = 0.5 + 32t − 2`; fill Index. One per timed event; it marks the start, not the length |
| Now hand | a line from y 3 to y 25 at the current time's x, stroke 1.5 px, Hand colour, plus a circle r = 2 at (x, 3) in Hand colour |

Example from the mockup: now 07:42 gives x = 22.9; a 10:00 event is a bar at x = 94.5, a 14:30 event a bar at x = 238.5.

Rules outside what the mockup shows, all **(decided)**:
- **Event before 07:00 or starting at or after 19:00:** not drawn on the scale. It still appears in the Today list, in time order. The scale never pins or squeezes an event to an end, because a marker at 07:00 would claim a time that is not true.
- **All-day event:** not drawn on the scale; it appears in the Today list.
- **Event at an edge:** an event starting between 07:00 and 19:00 is always drawn; its bar is clamped into the box, `x = clamp(0.5 + 32t − 2, 0, 380)`.
- **Events at nearly the same time:** bars may overlap; they are drawn on top of each other with no offset. The list shows both.
- **Current time before 07:00 or after 19:00:** the hand is not drawn. Between 07:00 and 19:00 inclusive it is drawn, its x clamped to 2…382 so the 2 px head stays inside the box.
- **Where "now" comes from:** the hand is placed from the view's `now` and moves when the view is read again. It jumps to its new place; it never animates along the scale.
- The evening brief uses the same 07:00 to 19:00 scale.

### Menu-bar icon (for the Mac shell)

The small mark: two lapels meeting at one button. 18 × 18 pt, one colour, template-image style: drawn in black, the shell sets the image as a template (`NSImage.isTemplate = true`) so macOS tints it for light and dark menu bars. The mark sits low and to the left, leaving the top right for the dot. The app draws it in code, in `mac/Sources/VesperKit/MenuBarIcon.swift`. Its clear gaps are clips, because AppKit renders SVG masks as a soft fade. `brand/menubar-*.svg` are matching references.

- **Resting** (`brand/menubar-resting.svg`): the mark. Label: "Vesper".
- **Something needs you** (`brand/menubar-needs-you.svg`): the mark and a dot, top right, cut free of it. Label: "Vesper, something needs you".
- **A source is failing** (`brand/menubar-failing.svg`): each lapel breaks across its middle and the button goes hollow. Label: "Vesper, a source is failing".

Failing changes the drawing, never the colour.

### Brand mark

Vesper's mark, the name and how to use them (clear space, minimum sizes, colourways, the app icon and the don'ts) are in `brand/README.md`.
The mark is always one colour from this file's palette. Blued steel never colours it.
Every brand file is generated by `bun brand/src/build.ts`.

### Motion

The mockup is static, so every motion value here is **(decided)**. Anime.js 5 named imports only (`import { animate } from "animejs"`), opacity and transform only, decelerating eases, no bounce, no spring, no stagger. Under Reduce Motion nothing animates: every change is immediate.

Tokens for `ui/src/motion.ts`:

| Token | Value | Used for |
|---|---|---|
| `exit` | 140 ms, ease `outCubic` | An acted-on item (Done, Later, This did not need me, This needed me) leaves: opacity 1 → 0 |
| `enter` | 200 ms, ease `outQuart` | New content arrives (the next First item, an opened item, a list): opacity 0 → 1 and translateY 4 px → 0 |
| `settle` | 240 ms, ease `outQuart` | Rows below a removed row move up into its place: translateY from the old offset to 0 |
| `distance` | 4 px | The only travel distance |

```ts
export const DURATION_MS = { exit: 140, enter: 200, settle: 240 } as const;
export const DISTANCE_PX = 4;
export const EASE = { exit: "outCubic", enter: "outQuart", settle: "outQuart" } as const;
```

What never moves: opening or closing the panel (the window appears as macOS shows it), the day scale and its hand, hover fills (instant, no transition), the focus ring (instant), counts (numbers change in place, no counting up). The voice bubble is the one exception: it moves with the voices (the owner's, then Vesper's), and only while a spoken question is in progress.

## Do's and Don'ts

### Do:
- **Do** keep the panel at 420 × 568 pt with 12 pt corners, and scroll inside it when content runs long.
- **Do** put the default action first in every action row, filled in Ink, and let Return trigger it.
- **Do** use Hand (`#8FB1E8` dark, `#2D5BA6` light) only for the now hand, the voice bubble's thinking hand, the focus ring and selection.
- **Do** set every number in tabular figures.
- **Do** give every button and row `cursor: default`; the pointing hand never appears.
- **Do** keep the day scale `aria-hidden` and the list beneath it complete.

### Don't:
- **Don't** add a HUD, sci-fi glow, scan lines, or anything from the Bond films.
- **Don't** colour a count, a deadline or a failing source red, amber or green.
- **Don't** add a second raised surface, card or shadow inside the panel.
- **Don't** animate anything but opacity and transform, and nothing at all under Reduce Motion.
- **Don't** animate focus rings or hover fills.
- **Don't** show more than three actions on anything.

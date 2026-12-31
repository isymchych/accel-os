---
name: presentations
description:
  Build or edit presentations and slide decks, including turning notes, documents, or code changes
  into slides. Use Marp when no other authoring format is specified or established. Also use for
  styling, exporting, or reviewing existing Marp decks.
---

# Presentations

## Build a presentation

Start from what the audience needs to understand, decide, or do. Use the brief and source material
to establish the audience and delivery setting. Ask only when a missing detail would change the
deck. For a live talk, leave supporting detail to the speaker. For a deck people read on their own,
put the explanation they need on the slide.

Draft the slide titles in sequence before filling in the body. Read them together: do they tell the
story, or just list topics? For example, replace "Performance" with "Where the time goes" for an
investigation or a specific finding when the data supports it. Keep claims and qualifications
grounded in the source material.

Choose the layout around the evidence. Align alternatives for comparison, show a process as a
sequence, or give a detailed figure most of the slide and use the title to explain what to notice.
Establish a consistent type hierarchy, spacing, and use of color on representative slides before
applying them across the deck.

## Author in Marp

Start a new Markdown file with YAML front matter. Leave a blank line before each slide separator so
Markdown doesn't interpret `---` as a heading underline.

```markdown
---
marp: true
theme: default
paginate: true
---

<!-- _paginate: false -->

# Where the time goes

---

![bg right:55% contain](assets/timing.svg)

## Which step takes longest?
```

- Use `![w:600 Timing breakdown](assets/timing.svg)` for an inline diagram. The split layout above
  reserves the right side for the image; `contain` keeps labels at the edges visible.
- Put recurring styles in the theme or front matter's `style: |` block. Pair a CSS selector such as
  `section.comparison` with `<!-- _class: comparison -->` on slides that need that layout.
- Use `<style scoped>` for a one-slide adjustment. The underscore in a directive such as `_paginate`
  also limits its effect to one slide; `paginate` continues onto following slides.

## Edit an existing deck

Read the target slides and their neighbors alongside the theme and referenced assets. Preserve the
deck's voice and layout conventions unless the request changes them. When moving slides, check which
directives they inherit and whether transitions or references still make sense.

If a slide feels crowded, remove repetition or separate distinct ideas before shrinking the type.
For a recurring layout problem, fix the shared style rather than adding overrides slide by slide.

## Iterate and deliver

Render after a coherent edit and open the affected slides as images. Check readability at the
intended viewing size, especially line breaks, clipping, and image placement. Fix concrete issues in
the Markdown or CSS and inspect the result again.

For a whole-deck review or a shared style change, start with a contact sheet. Look for inconsistent
spacing, shifts in alignment, or unusually dense slides, then inspect those slides at full size. Use
the project's render command to export the requested format. Review the actual deliverable: for a
PDF, inspect the exported pages rather than assuming the browser preview matches. Keep the editable
source and its assets together and tell the user where to find the result.

## PDF preview recipes

If the project has no render command, run this from the deck directory. Add `--theme theme.css` for
a custom theme and `--allow-local-files` only for trusted decks that need local assets.

```bash
preview=$(mktemp -d)
pnpm dlx @marp-team/marp-cli presentation.md --pdf -o "$preview/deck.pdf"
```

Inspect one slide (page numbers start at 1):

```bash
page=2
pdftoppm -f "$page" -l "$page" -singlefile -png -scale-to 1600 \
  "$preview/deck.pdf" "$preview/slide-$page"
```

Build a contact sheet in slide order. Use a fresh thumbnail directory so removed slides don't appear
in the next review.

```bash
thumbs=$(mktemp -d "$preview/thumbs.XXXXXX")
pdftoppm -png -scale-to 400 "$preview/deck.pdf" "$thumbs/page"
magick montage "$thumbs"/page-*.png -tile 3x -geometry +6+6 "$preview/overview.png"
```

Open `slide-2.png` or `overview.png` in the preview directory. Keep previews temporary and save the
requested deliverable separately.
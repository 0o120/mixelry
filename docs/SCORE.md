# Score editor

Select a MIDI clip and open **Score** in the lower dock. The score and piano roll share note IDs. Changing editor, clef, zoom or display precision preserves the stored performance. MIDI start tick, length, channel, release velocity, probability and expression remain untouched until an explicit edit.

## Editing

- Click a note to select it. Ctrl-click, Command-click or Shift-click toggles that note in the selection. Any tied fragment selects the same underlying performance. Keyboard users can focus a note and press Enter or Space with the same modifiers.
- Drag selected notes horizontally by the display grid, or vertically by diatonic steps in the local key. **Shift-drag** a selected note to change the group’s pitch while keeping every original onset and duration fixed. A Shift-drag on an unselected head moves that note alone. Escape cancels the drag. A finished edit undoes in one step.
- With Score open, Ctrl-drag either edge of a MIDI clip in the timeline to change its duration. The selection follows the same note IDs through the tempo map. Clips with up to 1,024 notes show a live notation preview. Larger scores update after release. The Tick and Length fields show the selected performance to five decimal places. Changing display resolution leaves its underlying precision intact.
- Notes on the same pitch with the same displayed start and end share a single head. Select that head and use **Unison** in the lower controls to cycle through the individual performances. The position, length, velocity and MIDI channel correspond to the selected member. Changing one note leaves the others intact.
- Double-click the staff to add a note. **Draw** enables single-click entry. The staff uses the active key. Alt supplies a flat and Ctrl supplies a sharp. For precise input, choose pitch, tick, velocity and duration in the controls. **Note** enters at the cursor. **Dot** multiplies the selected entry length by 1.5.
- **Rest** removes the selected notes. Gaps are engraved automatically. **Tie** joins selected matching MIDI pitches on the same channel. The display keeps an attack in its original measure and ties its continuation into the next, even when both ends round to the same barline. A note ending exactly on the barline has no continuation.
- Set the display resolution independently of the recorded data. Choose treble, bass or a grand staff. Auto chooses a layout based on the pitch range. Changing the key signature edits the song key at the selected measure's start. Use the main time dialog to change meter.
- With keyboard focus in the score, use the left or right arrow to move in time and the up or down arrow to transpose by semitone. Shift changes transposition to octaves. Alt with a horizontal arrow navigates notes. Insert adds, Delete or Backspace removes, Ctrl+A selects all, and Escape clears selection. Home and End jump to the first or last measure.
- **Print** prepares this clip's complete score. **Print range** selects inclusive measure numbers. Large parts prepare up to eight systems per animation frame and can be canceled before browser printing begins. A very wide measure continues on the next system. The continuation repeats the active signature and ties across held notes. The browser's printer or PDF destination handles final output.

## Data and limits

The score model in `src/score/notation.ts` reads absolute project ticks through the shared meter map. Each clip is indexed independently. Simultaneous same-duration notes become chords. Other overlaps receive separate rhythmic voices. A note can have multiple visible fragments linked to one stored ID. Staves reset accidental state by octave, bar and key. The renderer uses the locally bundled [Bravura font](https://github.com/steinbergmedia/bravura) and [SMuFL glyph names](https://github.com/w3c/smufl/blob/gh-pages/metadata/glyphnames.json). The font is from @fontsource/bravura 6.0.0 under SIL OFL 1.1.

Two priority queues reuse available voices after the previous chord ends. The score keeps an index of original note IDs for selection. Coincident performances retain independent IDs even when the display combines their heads. Within a staff each onset reserves space for adjacent seconds, opposing stems, dots, shared accidental columns and separate rests. Simultaneous chromatic spellings on the same staff line show both alterations and a reminder on the following note. A key change interrupts beams. Sixteenth triplets can form two groups per quarter. The sticky clef and key area follows changes within a horizontally scrolling measure.

Screen rendering decomposes only visible, selected or newly requested measures plus a short overscan. The caches hold up to 32 measures and 20 time transforms. A page-local table of up to 1,024 measures reserves additional space only where the visible notation needs it. The same invertible spacing transform controls drawing, note entry, dragging and playback. Jump directly with the Bar field. Extremely dense measures stop expanding at 8,192 drawing units and display a warning. A coarser grid can reduce congestion.

Printing uses the same SVG symbols and spacing and omits hit targets and playhead indicators. Up to four complete measures share a system when they fit. If one measure is wider than the print system, the planner looks first for a beat boundary and then for a smaller display subdivision. It re-engraves both pieces, including notes that span the break. Partial lines have no final barline until the measure ends.

This is clip-level editing. Multi-part orchestral layout, lyrics, MusicXML, percussion-specific noteheads, manual enharmonic overrides, free engraving and arbitrary tuplets remain outside this implementation. Exact MIDI timing remains available even where the nearest written duration approximates an irregular boundary. Highly chromatic clusters, unusual meters and crossing voices may need a different grid or clef. A single onset wider than the printable area can still reduce that system’s scale. Print preview retains the requested systems in memory, so use shorter ranges for very large parts.

## Checks

```powershell
npx tsx --test tests/score.test.ts tests/score-edge.test.ts
npm run build
npx playwright test tests/e2e/score.spec.ts tests/e2e/score-edge.spec.ts --project=chrome --project=msedge --project=firefox --project=webkit
```

On 2026-12-26, fifteen unit tests passed on Windows. They cover all MIDI pitches and key signatures, accidental resets and collisions, chords, overlapping voices, beams, cross-measure and cross-system ties, partial and compound meters, sixteenth and eighth triplets, unchanged fractional performance data, adaptive page widths, print breaks, both edges on a tempo ramp and the reversible spacing transform.

Two new production UI journeys passed on Chrome, Edge, Firefox and Windows Playwright WebKit. A generated 93–182 BPM ramp exercised live Ctrl-edge stretching, cancellation, undo and redo. The test switched to the piano roll after a pitch-only Shift-drag on a tied continuation, checked the selected note and reopened the downloaded project. The saved note and controller times matched independent frame-to-tick calculations to nine decimal places. A second journey checked Ctrl-click, Shift-click, keyboard selection, group transposition, manual ties and sharp and flat staff entry.

A Node 24.15.0 fixture on the Ryzen 9 3900X indexed 40,000 generated events over 10,000 measures in 49 ms. Across 1,000 requested measures, rhythmic decomposition and spacing took 0.036 ms median and 0.106 ms p95. A separate fixture indexed 20,000 coincident attacks in 26 ms and produced one selectable head. These numbers exclude browser DOM, painting, font load and printing.

A four-voice chromatic measure expanded to 2,223 drawing units. The test checked 13,303 pairs of heads, accidentals or dots of the same kind. A browser probe independently compared the centers of all 132 displayed heads. It selected the second member of a unison on channel 5 and edited only that note. The saved note retained its 1.125-tick onset and 237.875-tick duration. The print check verified a consistent staff scale across continued and ordinary systems.

Five production UI journeys passed on Chrome, Edge, Firefox and Windows Playwright WebKit. They exercised drawing, dragging, undo, rests, keyboard edits, synchronized selection, visual quantization, key changes during scrolling, unison edits, print ranges, cancellation and jumps across 9,000 measures. A portable-file check preserved the edited note's fractional tick and 422.875-tick duration. The live playhead check ran where Web Audio was available. Chrome also passed a scoped axe check. Print tests substitute the OS dialog, inspect the print DOM and render PDF output on Chromium. No physical printer or Safari hardware was tested.

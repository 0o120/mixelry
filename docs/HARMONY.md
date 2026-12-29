# Chords and harmony

Choose **Chords** in the piano roll or search for **Chords and harmony**. Chord entry is manual. The editor reads the project tempo and meter and leaves the written performance intact.

1. Pick a bar and beat, enter an absolute tick, or choose **At playhead**. Set the root, quality and inversion. **Add chord** starts the harmony at that tick. **Next bar** advances to the next actual measure, including changes of meter.
2. Choose how each part should respond. **Fixed** leaves its pitches alone. **Bass root** follows the root in the nearest octave. **Slash bass** follows the lowest pitch class of the selected inversion. **Voicing** orders a group of attacks from the inversion upward and places the stack near its original register. Drum tracks and recognized one-key drum kits stay fixed.
3. Select a part to compare its input and heard pitches. **Group within ticks** sets the maximum onset spread for a voicing, from zero to 120 ticks. The default is 24. A group cannot cross a chord change. A single attack takes the nearest chord tone. The bass chooses the lower register in a tie.
4. The override beside a note can hold its original pitch or set an explicit MIDI key. **Auto** returns that note to the part rule. **Bypass** turns off following for the active part. The input column includes the result of any reversible note chain. Print the note chain first to edit generated voices individually.
5. Compare **Written** and **Harmony** to hear the arrangement with and without chord following. The audition uses a selected timeline range or a portion of the chosen part, up to 30 seconds. **Print harmony** creates a separate editable part and mutes its source in one undoable change. MIDI export follows the same pitches as playback.

Select a chord in the list to update or delete it. A change applies until the next one. **No chord** ends the following region. Notes before the first change are pickups. A held note keeps its attack pitch across chord and meter changes, including a note shown as several tied fragments in the score.

When a chord exists, the optional 28-pixel strip appears above the tracks and in the piano roll. Click a chord to seek. Double-click it or focus it and press Enter to edit it. Double-click empty space to start a chord at that position. Shift bypasses snap. The visibility switch is a browser preference. Very dense labels are thinned in the strip. All stored events remain accessible from the editor.

## Representation and limits

`Song.chords` stores up to 65,536 strictly increasing absolute tick positions at 960 ticks per quarter. Each change has a stable ID, root and inversion. The supported qualities are major, minor, diminished, augmented, suspended second or fourth, dominant seventh, major seventh, minor seventh, power chord and no chord. `MidiClip.harmony` holds the part rule and `Note.harmonyPitch` holds a local override. The realization path applies note effects, then harmony, then linked MIDI routing. Clip offsets, fractional attacks, durations and controllers remain musical data. Generated copies carry no live harmony rule after printing.

Chord connection is a register and pitch-class rule, with no automatic mixed-audio detection or stylistic voice leading. Extremely wide clusters use a nearest valid octave for each degree. A single note cannot express a full chord inversion. Assign bass and voicings separately when both are needed.

## Checks

Run `npx tsx --test tests/harmony.test.ts` and, after building, `npx playwright test tests/e2e/harmony.spec.ts --project=chrome --project=msedge --project=firefox --project=webkit`. The generated probes check every quality and inversion in all twelve pitch classes, a pickup, a tie, a tempo ramp, meter changes, per-note overrides, malformed settings and both portable history choices. The active and printed versions matched sample for sample in the renderer and byte for byte in SMF. On 2026-12-27 both production journeys passed on Chrome, Edge, Firefox and Windows Playwright WebKit. Live comparison was tested on the first three.

# Articulations

Open **Articulations** in the piano roll or score, or use command search. Select notes, type a playing technique such as Short or Legato and choose **Assign technique**. The name stays on the written note independently of the selected sound. The piano roll shows the name on wide notes and includes it in the tooltip. The score prints a single instruction above the attack, including for a note that continues across a bar. Closely spaced instructions may be abbreviated.

## Connect a library

1. Choose the instrument part. Add a library name or select a saved library. **No mapping** leaves all written techniques in place.
2. Enter the technique name. Select a controller, MIDI channel or switch key. The channel selector displays 1 through 16. Timing is in project ticks at 960 ticks per quarter. **Lead ticks** places the trigger before the note, down to the clip start. **Gate ticks** controls how long a switch key stays down.
3. Choose **Add mapping** or **Update mapping**. Select an existing rule to edit it. Changing libraries changes trigger behavior without changing the written pitches. An unmatched name does nothing.
4. Compare **Written** and **Mapped**. Software audition applies controller and channel rules. A mapped channel alone may produce the same sound with a single-timbre instrument. Switch keys never play as low notes through the built-in instruments.

Mappings apply to the receiving instrument after note effects, harmony and MIDI links. Each top-level instrument has its own active library. One library holds up to 128 distinct techniques and an instrument holds up to 64 libraries. Names are limited to 64 characters. Rule lookup ignores case and leading or trailing space. Each technique selects one rule. Existing controller lanes keep their original channels.

## Output and export

**Export plain MIDI** produces the ordinary musical file with groove and harmony changes. It excludes articulation triggers. **Export mapped MIDI** asks for confirmation before downloading a type 1 file with switches, mapped controllers and channel assignments for every active library. Switch notes are real MIDI notes in this file. Keep the original project and choose the matching instrument before playing a mapped file.

To send mapped messages to hardware, connect an output in **MIDI devices**, verify the instrument library and key range, then enable **Send mapped articulation triggers**. This choice starts off and is scoped to the project, output and current tab session. Changing the output or opening a project resets it. The output must support clearing scheduled messages. Forwarding notes played live is a separate option.

Starting in the middle of a held note restores the last applicable switch on each switch channel with a short on/off pair before the sounding notes. Changing libraries, seeking, looping, panic and closing an output clear scheduled selections and release pending switch keys. A physically disconnected instrument may need its own panic control. Use a separate trigger channel or pitch if a switch conflicts with a musical key. Two simultaneous techniques cannot select different keys on the same switch channel. A conflict blocks mapped export or stops mapped playback without changing the project.

## Verification

Run `npx tsx --test tests/articulations.test.ts` and, after building, `npx playwright test tests/e2e/articulations.spec.ts --project=chrome --project=msedge --project=firefox --project=webkit`. The generated fixtures verify exact preview samples, CC expression, switch order, changes during a held note, canceled output queues, panic, playback without mapping, both export choices, original IDs, hidden notes, printed markings, undo and reload.

On 2026-12-27, seven browser cases passed on Windows. Chrome, Edge and Firefox exercised virtual MIDI hardware. Playwright WebKit covered editing and export with one live-worklet case excluded. No physical MIDI instrument, driver, proprietary sound library or Apple platform was tested.

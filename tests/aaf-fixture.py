"""Optional developer test generator. Uses an existing, trusted pyaaf2 installation.
Only procedural impulses and empty time spans are generated.
"""

from pathlib import Path
from argparse import ArgumentParser
import struct
import wave

import aaf2
from aaf2.rational import AAFRational

parser = ArgumentParser(description=__doc__)
parser.add_argument(
    "folder", type=Path, help="A fresh destination for the generated test only"
)
root = parser.parse_args().folder
root.mkdir(exist_ok=True, parents=True)
if any(root.iterdir()):
    raise SystemExit("Choose a new, empty directory for generated fixtures.")
for name, rate, ch in [("stem.wav", 48000, 1), ("field.wav", 44100, 2)]:
    with wave.open(str(root / name), "wb") as w:
        w.setnchannels(ch)
        w.setframerate(rate)
        w.setsampwidth(2)
        signal = bytearray(rate * 3 * ch * 2)
        for i in range(0, rate * 3, rate // 16):
            for c in range(ch):
                struct.pack_into(
                    "<h",
                    signal,
                    (i * ch + c) * 2,
                    (i * 101 + 713 + c * 127) % 29000 - 14500,
                )
        w.writeframes(signal)
for sector, extended in [(512, False), (4096, False), (4096, True)]:
    target = root / ("transition.aaf" if extended else f"generated-{sector}.aaf")
    with aaf2.open(str(target), "w", sector_size=sector, extensions=False) as f:
        create = f.create
        gain = create.OperationDef(
            "9d2ea894-0968-11d3-8a38-0050040ef7d2", "OperationDef_MonoAudioGain", "Gain"
        )
        gain.media_kind = "sound"
        gain.number_inputs = 1
        f.dictionary.register_def(gain)
        amp = create.ParameterDef(
            "e4962321-2267-11d3-8a4c-0050040ef7d2",
            "ParameterDef_Amplitude",
            "Amplitude",
            "Rational",
        )
        f.dictionary.register_def(amp)
        gain.parameters.append(amp)
        dissolve = create.OperationDef(
            "97f3fe94-96b1-4435-b3d1-11dd82f53134"
            if extended
            else "0c3bea41-fc05-11d2-8a29-0050040ef7d2",
            "OperationDef_MonoAudioDissolve",
            "Dissolve",
        )
        dissolve.media_kind = "sound"
        dissolve.number_inputs = 2
        f.dictionary.register_def(dissolve)
        sequence = create.CompositionMob("Editing benchmark")
        f.content.mobs.append(sequence)
        time = sequence.create_timeline_slot(
            AAFRational(30000, 1001) if extended else 25
        )
        time.name = "Timecode"
        time.segment = create.Timecode(30 if extended else 25, extended, 200)
        time.segment.start = 107892 if extended else 90000
        master = create.MasterMob("Original")
        f.content.mobs.append(master)
        original = master.import_audio_essence(str(root / "stem.wav"))
        slot = sequence.create_sound_slot(48000)
        slot.name = "Mic one"
        if extended:
            slot.origin = 8000
            original.origin = 120
        lead = create.Filler("sound", 6000)
        first = master.create_source_clip(original.slot_id, start=12000, length=24000)
        first["FadeInLength"].value = 1200
        first["FadeInType"].value = "FadeLinearAmp"
        change = create.OperationGroup(gain, 24000, "sound")
        change.segments.append(first)
        if extended:
            linear = create.InterpolationDef(
                "5b6c85a4-0ede-11d3-80a9-006008143e6f",
                "InterpolationDef_Linear",
                "Linear",
            )
            f.dictionary.register_def(linear)
            variation = create.VaryingValue(amp,linear)
            for n,value in enumerate([1,3,2]):
                variation.add_keyframe(AAFRational(n,2),AAFRational(value,4))
            change.parameters.append(variation)
        else:
            change.parameters.append(create.ConstantValue(amp, AAFRational(1, 2)))
        x = create.Transition("sound", 2400)
        x.cutpoint = 1200
        x["OperationGroup"].value = create.OperationGroup(dissolve, 2400, "sound")
        second = master.create_source_clip(original.slot_id, start=48000, length=24000)
        second["FadeOutLength"].value = 3600
        second["FadeOutType"].value = "FadeLinearAmp"
        for item in (lead, change, x, second):
            slot.segment.components.append(item)
        slot.segment.length = 6000 + 24000 - 2400 + 24000
        ext = create.MasterMob("External")
        f.content.mobs.append(ext)
        remote = ext.import_audio_essence(
            str(root / "field.wav"), edit_rate=44100, offline=True
        )
        url = create.NetworkLocator()
        url["URLString"].value = (
            "https://example.invalid/never/resolved/field.wav?private=ignore"
            if extended
            else "file:///never/resolved/field.wav"
        )
        remote.segment.mob.descriptor["Locator"].append(url)
        linked = sequence.create_sound_slot(25)
        linked.name = "Room"
        linked.segment.components.append(create.Filler("sound", 5))
        linked.segment.components.append(
            ext.create_source_clip(remote.slot_id, start=10, length=25)
        )
        linked.segment.length = 30
    with aaf2.open(str(target), "r") as f:
        print(
            target.name,
            target.stat().st_size,
            [
                (x.name, x.length, x.edit_rate)
                for x in next(f.content.compositionmobs()).slots
            ],
        )

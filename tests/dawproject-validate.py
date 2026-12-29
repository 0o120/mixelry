"""Optional independent check for synthetic test exports. No network or DAW installation."""

import argparse
import hashlib
import json
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

from lxml import etree


SCHEMAS = {
    "project.xml": ("Project.xsd", "58e2fd9864772850aac3eab1f3de8693857dc5384df6d29fbc320ae1de2347cc"),
    "metadata.xml": ("MetaData.xsd", "fb3ba378271770dddbcced8990aba537de3d36ff2d58573523460a699221c99f"),
}


def check(condition, reason):
    if not condition:
        raise ValueError(reason)


def parse(data):
    parser = etree.XMLParser(load_dtd=False, no_network=True, resolve_entities=False, huge_tree=False)
    doc = etree.fromstring(data, parser)
    check(not doc.getroottree().docinfo.doctype, "DTD is forbidden")
    return doc


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("schemas", type=Path, help="Bitwig schema directory at ee4dcdde75940f30e14e55401a26955a58b8322b")
    cli.add_argument("archive", type=Path, help="A generated .dawproject from the browser tests")
    cli.add_argument("--edit", type=Path, help="New .dawproject for the controlled return-trip test")
    options = cli.parse_args()
    schemas = {}
    for name, (filename, digest) in SCHEMAS.items():
        raw = (options.schemas / filename).read_bytes()
        check(hashlib.sha256(raw).hexdigest() == digest, "Schema digest mismatch")
        schemas[name] = etree.XMLSchema(parse(raw))

    check(options.archive.stat().st_size < 64 * 1024**2, "Use a small generated fixture")
    with ZipFile(options.archive) as package:
        members = package.infolist()
        check(len(members) < 64 and sum(i.file_size for i in members) < 64 * 1024**2, "Use a bounded fixture")
        check(len({i.filename for i in members}) == len(members), "Duplicate members")
        check(package.testzip() is None, "Invalid CRC")
        documents = {}
        for name, schema in schemas.items():
            documents[name] = parse(package.read(name))
            schema.assertValid(documents[name])
        root = documents["project.xml"]
        clips = root.findall(".//Clip")
        notes = root.findall(".//Note")
        result = {
            "schema": "DAWproject 1.0",
            "documents": sorted(documents),
            "clips": len(clips),
            "notes": len(notes),
            "sha256": hashlib.sha256(options.archive.read_bytes()).hexdigest(),
        }
        if options.edit:
            check(options.edit.suffix == ".dawproject", "Choose a .dawproject output")
            check(documents["metadata.xml"].findtext("Title") == "Shared probe & test", "Expected generated fixture")
            audio = root.findall(".//Audio/File")
            names = {"audio/0001.wav", "audio/0002.wav"}
            check({item.get("path") for item in audio} == names, "Unexpected generated audio")
            check(set(package.namelist()) == set(documents) | names, "Unexpected additional data")
            check(len(notes) == 2 and all(n.get("key") == "54" for n in notes), "Unexpected notes")
            # Simulate a collaborator editing the independent fixture. Retain
            # all source bytes and use a different ZIP implementation.
            notes[1].set("time", "0.375")
            notes[1].set("duration", "0.25")
            root.find("Structure/Track/Channel/Volume").set("value", "0.25")
            root.find(".//Marker").set("name", "External verification")
            schemas["project.xml"].assertValid(root)
            with ZipFile(options.edit, "x", compression=ZIP_DEFLATED) as changed:
                changed.writestr("project.xml", etree.tostring(root, encoding="UTF-8", xml_declaration=True))
                for name in ["metadata.xml", *sorted(names)]:
                    changed.writestr(name, package.read(name))
            result["editedSha256"] = hashlib.sha256(options.edit.read_bytes()).hexdigest()
        print(json.dumps(result))


if __name__ == "__main__":
    main()

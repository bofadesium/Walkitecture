"""YOLO / Roboflow export -> detector dataset. Run: pip install pyyaml pillow pytest && pytest detector/tests"""

import json
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

import yolo_import as yi


def _export(root: Path) -> Path:
    """A small Roboflow-style export: data.yaml, train/ and valid/ with images and labels."""
    root.mkdir(parents=True)
    (root / "data.yaml").write_text(
        "names: ['Study Table', 'door', 'Refrigerator', 'sink2', 'Bedside drawer', 'Kitchen']\nnc: 6\n"
    )
    for split in ("train", "valid"):
        (root / split / "images").mkdir(parents=True)
        (root / split / "labels").mkdir(parents=True)
    (root / "train" / "images" / "a.jpg").write_bytes(b"jpeg")
    (root / "train" / "labels" / "a.txt").write_text(
        "0 0.5 0.5 0.2 0.1\n"  # study table: box
        "1 0.1 0.1 0.05 0.05\n"  # door: left out
        "2 0.1 0.2 0.3 0.2 0.3 0.4 0.1 0.4\n"  # refrigerator: polygon
        "5 0.7 0.7 0.2 0.2\n"  # kitchen is a room label: left out
    )
    (root / "train" / "images" / "only_doors.png").write_bytes(b"png")
    (root / "train" / "labels" / "only_doors.txt").write_text("1 0.5 0.5 0.1 0.1\n")
    (root / "valid" / "images" / "b.png").write_bytes(b"png")
    (root / "valid" / "labels" / "b.txt").write_text("3 0.5 0.5 0.1 0.1\n4 0.2 0.2 0.1 0.1\n")
    return root


def test_names_are_normalised_before_matching():
    assert yi.normalise("Sofa_3P") == "sofa"
    assert yi.normalise("sink2") == "sink"
    assert yi.normalise("Study-Table") == "study table"
    assert yi.class_map(["Study Table", "door", "Bedroom", "Bedside drawer"], {}) == {0: "desk", 3: "nightstand"}
    assert yi.class_map(["Showcase Table", "Study Table"], {"Showcase Table": "table", "study table": "-"}) == {
        0: "table"
    }


def test_every_alias_targets_a_real_class():
    assert set(yi.ALIASES.values()) <= set(yi.CLASSES)


def test_import_keeps_mapped_boxes_and_images_with_them(tmp_path):
    src, out = _export(tmp_path / "src"), tmp_path / "out"
    boxes, per_split = yi.import_dataset(src, out, "rf", {})
    assert per_split == {"train": 1, "val": 1}
    assert boxes == {"desk": 1, "fridge": 1, "sink": 1, "nightstand": 1}
    assert (out / "images" / "train" / "rf_train_a.jpg").read_bytes() == b"jpeg"
    assert not (out / "images" / "train" / "rf_train_only_doors.png").exists()
    lines = (out / "labels" / "train" / "rf_train_a.txt").read_text().splitlines()
    parsed = {yi.CLASSES[int(ln.split()[0])]: [float(v) for v in ln.split()[1:]] for ln in lines}
    assert parsed["desk"] == [0.5, 0.5, 0.2, 0.1]
    assert parsed["fridge"] == [0.2, 0.3, 0.2, 0.2]  # polygon corners -> box
    assert (out / "labels" / "val" / "rf_val_b.txt").exists()


def test_box_of_rejects_odd_lines_and_clips():
    assert yi.box_of([0.5, 0.5]) is None
    assert yi.box_of([0.95, 0.5, 0.2, 0.2]) == pytest.approx((0.925, 0.5, 0.15, 0.2))


def test_command_line_records_the_source(tmp_path, monkeypatch, capsys):
    src, out = _export(tmp_path / "src"), tmp_path / "out"
    argv = ["yolo_import.py", str(src), str(out), "--prefix", "rf all", "--license", "CC BY 4.0", "--credit", "Someone",
            "--map", "Kitchen=kitchen"]  # fmt: skip
    monkeypatch.setattr(sys, "argv", argv)
    yi.main()
    entry = json.loads((out / "sources.jsonl").read_text().splitlines()[0])
    assert entry["license"] == "CC BY 4.0" and entry["prefix"] == "rf_all"
    assert entry["boxes"]["kitchen"] == 1  # the --map override added it
    assert "names:\n  0: bed" in (out / "data.yaml").read_text()

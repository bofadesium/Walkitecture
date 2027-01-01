"""Floor plan pictures -> building model (services/raster_plan.py).

Synthetic plans are drawn the way plan pictures usually look (thick black walls with gaps, door swings,
glazing lines, labels, thin furniture outlines, a dimension line), so every expected wall, door, window and
room is known. The dark-mode example picture in /examples is checked too.
"""

import io
import math
from collections import Counter
from pathlib import Path

import cv2
import numpy as np
import pytest
from PIL import Image, ImageOps

from app.config import BUNDLED_DETECTOR_MODEL, Settings
from app.schemas.parse import ParseOptions
from app.services import plan_image, raster_plan
from app.services.babylon_scene import build_scene
from app.services.dxf_parser import ParseError
from app.services.plan_image import is_plan_image
from app.services.raster_plan import load_plan_image, parse_image

EXAMPLE = Path(__file__).resolve().parents[2] / "examples" / "floor-plan-darkmode.png"
PPM = 50  # px per meter of the synthetic plans
MARGIN = 60  # px around the plan
SIZE = (10.0, 8.0)  # m

# (x0, y0, x1, y1, thickness) in plan meters, y up.
WALLS = [
    (0, 0, 10, 0, 0.25), (10, 0, 10, 8, 0.25), (10, 8, 0, 8, 0.25), (0, 8, 0, 0, 0.25),  # outside
    (6, 0, 6, 8, 0.15), (6, 4, 10, 4, 0.15),  # inside: living room | two bedrooms
]  # fmt: skip
# (wall index, from, to along the wall in m, kind)
OPENINGS = [
    (4, 1.5, 2.4, "door"),  # living -> bedroom 1
    (4, 5.0, 5.9, "door"),  # living -> bedroom 2
    (3, 1.2, 2.1, "door"),  # entrance (left wall, from the top)
    (0, 1.5, 3.0, "window"),
    (2, 1.0, 2.2, "window"),  # top wall, from the right: x 9.0 .. 7.8
    (1, 2.0, 3.2, "window"),
]


def _px(p, ppm=PPM):
    return (MARGIN + p[0] * ppm, MARGIN + (SIZE[1] - p[1]) * ppm)


def _along(wall, t):
    x0, y0, x1, y1, _ = wall
    length = math.dist((x0, y0), (x1, y1))
    return (x0 + (x1 - x0) * t / length, y0 + (y1 - y0) * t / length)


def draw_plan(*, hollow: bool = False, ppm: int = PPM) -> np.ndarray:
    """Grayscale picture of the synthetic apartment, black on white."""
    w = int(2 * MARGIN + SIZE[0] * ppm)
    h = int(2 * MARGIN + SIZE[1] * ppm)
    img = np.full((h, w), 255, np.uint8)
    px = lambda p: _px(p, ppm)  # noqa: E731

    def quad(a, b, half, extend):
        d = np.subtract(b, a) / math.dist(a, b)
        n = np.array([-d[1], d[0]])
        a2, b2 = np.subtract(a, d * extend), np.add(b, d * extend)
        return np.array([px(a2 + n * half), px(b2 + n * half), px(b2 - n * half), px(a2 - n * half)])

    walls = np.zeros_like(img)
    for wall in WALLS:
        x0, y0, x1, y1, t = wall
        cv2.fillConvexPoly(walls, np.round(quad((x0, y0), (x1, y1), t / 2, t / 2)).astype(np.int32), 255)
    for index, lo, hi, _kind in OPENINGS:
        wall = WALLS[index]
        a, b = _along(wall, lo), _along(wall, hi)
        cv2.fillConvexPoly(walls, np.round(quad(a, b, wall[4], 0)).astype(np.int32), 0)
    if hollow:
        edges = cv2.morphologyEx(walls, cv2.MORPH_GRADIENT, np.ones((3, 3), np.uint8))
        img[edges > 0] = 0
    else:
        img[walls > 0] = 0

    for index, lo, hi, kind in OPENINGS:
        wall = WALLS[index]
        a, b = np.array(_along(wall, lo)), np.array(_along(wall, hi))
        d = (b - a) / np.linalg.norm(b - a)
        n = np.array([-d[1], d[0]])
        t = wall[4]
        if kind == "door":  # leaf open 90° from the hinge at a, on the wall's face, and the swing
            hinge = a + n * t / 2
            r = np.linalg.norm(b - a)
            arc = [hinge + r * (math.cos(th) * d + math.sin(th) * n) for th in np.linspace(0, math.pi / 2, 40)]
            cv2.polylines(img, [np.round([px(p) for p in arc]).astype(np.int32)], False, 0, 1, cv2.LINE_AA)
            cv2.line(img, np.round(px(hinge)).astype(int), np.round(px(hinge + n * r)).astype(int), 0, 2)
        else:  # glazing: two thin lines along the wall, closed at both ends
            for off in (-t / 4, t / 4):
                p, q = a + n * off, b + n * off
                cv2.line(img, np.round(px(p)).astype(int), np.round(px(q)).astype(int), 0, 1)
            for end in (a, b):
                cv2.line(
                    img, np.round(px(end - n * t / 2)).astype(int), np.round(px(end + n * t / 2)).astype(int), 0, 1
                )

    # Clutter: labels, furniture outlines, a dimension line.
    for name, at in (("LIVING", (2.0, 4.5)), ("BEDROOM", (7.0, 2.0)), ("BEDROOM", (7.0, 6.0))):
        cv2.putText(img, name, np.round(px(at)).astype(int), cv2.FONT_HERSHEY_SIMPLEX, ppm / 70, 0, 1, cv2.LINE_AA)
    cv2.rectangle(img, np.round(px((8.0, 1.0))).astype(int), np.round(px((9.6, 3.0))).astype(int), 0, 1)  # bed
    cv2.rectangle(img, np.round(px((1.0, 1.0))).astype(int), np.round(px((3.0, 1.9))).astype(int), 0, 1)  # sofa
    y = MARGIN // 3
    cv2.line(img, (MARGIN, y), (int(MARGIN + SIZE[0] * ppm), y), 0, 1)
    return img


def png(img: np.ndarray) -> bytes:
    ok, data = cv2.imencode(".png", img)
    assert ok
    return data.tobytes()


def openings(result):
    return sorted((o.type, round(o.width, 1)) for w in result.building.walls for o in w.openings)


def room_areas(result):
    return sorted(round(abs(raster_plan._signed_area(r.polygon)), 0) for r in result.building.rooms)


def parse(data, ppm=None, **kw):
    return parse_image(data, ParseOptions(), Settings(), pixels_per_meter=ppm, **kw)


def test_synthetic_plan_walls_doors_windows_rooms():
    result = parse(png(draw_plan()), ppm=PPM)
    stats = result.stats
    assert stats["source"] == "image" and stats["scaleSource"] == "given"
    assert stats["doorCount"] == 3 and stats["windowCount"] == 3
    assert [kind for kind, _ in openings(result)] == ["door"] * 3 + ["window"] * 3
    widths = dict.fromkeys(("door", "window"), [])
    for kind, width in openings(result):
        widths[kind] = [*widths[kind], width]
    assert all(0.8 <= w <= 1.0 for w in widths["door"]), widths
    assert sorted(widths["window"]) == pytest.approx([1.2, 1.2, 1.5], abs=0.15)
    # The extent of the walls' centerlines: 10 x 8 m.
    assert stats["extent"] == pytest.approx([10.0, 8.0], abs=0.15)
    # Living 6 x 8, two bedrooms 4 x 4 (less the walls).
    assert room_areas(result) == pytest.approx([14, 14, 45], abs=2.5)
    assert all(r.name.startswith("Room ") for r in result.building.rooms)
    # Wall thickness read from the picture: 0.25 outside, 0.15 inside.
    thicknesses = sorted(round(w.thickness, 2) for w in result.building.walls)
    assert thicknesses[0] == pytest.approx(0.15, abs=0.04) and thicknesses[-1] == pytest.approx(0.25, abs=0.04)


def test_every_opening_is_on_the_right_wall():
    result = parse(png(draw_plan()), ppm=PPM)
    found = []
    for wall in result.building.walls:
        d = ((wall.end[0] - wall.start[0]) / wall.length, (wall.end[1] - wall.start[1]) / wall.length)
        for o in wall.openings:
            c = (wall.start[0] + d[0] * o.center, wall.start[1] + d[1] * o.center)
            found.append((o.type, c))
    for index, lo, hi, kind in OPENINGS:
        a, b = _along(WALLS[index], lo), _along(WALLS[index], hi)
        center = ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)
        assert any(k == kind and math.dist(c, center) < 0.2 for k, c in found), (kind, center, found)


@pytest.mark.parametrize("hollow", [False, True])
@pytest.mark.parametrize("mirrored", [False, True])
def test_doors_open_as_in_the_picture(mirrored, hollow):
    img = draw_plan(hollow=hollow)
    result = parse(png(img[:, ::-1] if mirrored else img), ppm=PPM)
    leaves = [o.leaf for o in build_scene(result.building).openings if o.leaf]
    found = []
    for leaf in leaves:
        turn = leaf.rotation_y + leaf.swing
        found.append((leaf.hinge[0], leaf.hinge[2], math.cos(turn), -math.sin(turn)))
    want = []
    for index, lo, _hi, kind in OPENINGS:
        if kind == "door":  # the hinge is where the opening begins, and it opens to the left of the wall
            (x, y), (x0, y0, x1, y1, _) = _along(WALLS[index], lo), WALLS[index]
            across = math.copysign(1, y0 - y1)
            assert x0 == x1
            want.append((SIZE[0] - x, y, -across, 0) if mirrored else (x, y, across, 0))
    for one, other in zip(sorted(found), sorted(want), strict=True):
        assert one == pytest.approx(other, abs=0.12)


def test_scale_is_found_from_the_doors():
    result = parse(png(draw_plan()))
    assert result.stats["scaleSource"] == "doors"
    # Doors 0.9 m wide read as a typical 0.8 m door: within 15 %.
    assert result.stats["pixelsPerMeter"] == pytest.approx(PPM * 0.9 / 0.8, rel=0.05)
    assert result.stats["extent"][0] == pytest.approx(10.0, rel=0.15)


def test_dark_mode_rotated_and_noisy_photo():
    img = draw_plan()
    h, w = img.shape
    matrix = cv2.getRotationMatrix2D((w / 2, h / 2), 3.0, 1.0)
    img = cv2.warpAffine(img, matrix, (w, h), borderValue=255)
    rng = np.random.default_rng(1)
    img = np.clip(img.astype(np.int16) + rng.normal(0, 12, img.shape), 0, 255).astype(np.uint8)
    img = 255 - img  # light walls on a dark background
    ok, jpeg = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 70])
    result = parse(jpeg.tobytes(), ppm=PPM)
    image = result.stats["image"]
    assert image["darkMode"] and abs(image["rotatedDegrees"]) == pytest.approx(3.0, abs=0.4)
    assert result.stats["doorCount"] == 3 and result.stats["windowCount"] == 3
    assert room_areas(result) == pytest.approx([14, 14, 45], abs=3)


@pytest.mark.parametrize("degrees", [6, 12, 19])
def test_tilted_plan_away_from_the_middle_of_its_page(degrees):
    """Straightened on a canvas of the same size, the plan's corner fell off the page, and its rooms with it."""
    plan = draw_plan()
    plan = plan[MARGIN - 12 : MARGIN * -1 + 12, MARGIN - 12 : MARGIN * -1 + 12]
    h, w = plan.shape
    cos, sin = math.cos(math.radians(degrees)), math.sin(math.radians(degrees))
    wide, high = int(w * cos + h * sin) + 8, int(h * cos + w * sin) + 8
    turn = cv2.getRotationMatrix2D((w / 2, h / 2), degrees, 1.0) + [[0, 0, (wide - w) / 2], [0, 0, (high - h) / 2]]
    page = cv2.warpAffine(plan, turn, (wide, 2 * high), borderValue=255)  # in the upper half of its page
    result = parse(png(page), ppm=PPM)
    stats = result.stats
    assert (stats["wallCount"], stats["doorCount"], stats["windowCount"]) == (6, 3, 3)
    assert room_areas(result) == [14.0, 14.0, 44.0]
    assert stats["extent"] == pytest.approx(SIZE, abs=0.05)
    # The review draws the picture over the plan with the same turn: ink on the walls there, too.
    ox, oy = stats["pixelOrigin"]
    straight = raster_plan.straightened(load_plan_image(png(page)), stats)
    corners = [straight[round(oy - y * PPM), round(ox + x * PPM)] for x, y in ((0, 0), (10, 0), (10, 8), (0, 8))]
    assert max(corners) < 100


def test_hollow_walls():
    result = parse(png(draw_plan(hollow=True)), ppm=PPM)
    assert result.stats["image"]["hollowWalls"]
    assert result.stats["doorCount"] == 3 and result.stats["windowCount"] == 3
    assert room_areas(result) == pytest.approx([14, 14, 45], abs=3)


def test_pdf_and_transparent_png():
    img = draw_plan()
    out = io.BytesIO()
    Image.fromarray(img).save(out, format="PDF", resolution=100)
    pdf = out.getvalue()
    assert is_plan_image(pdf)
    gray = load_plan_image(pdf)
    assert max(gray.shape) == plan_image.PDF_LONG_SIDE
    result = parse(pdf)
    assert result.stats["doorCount"] == 3 and len(result.building.rooms) == 3

    rgba = np.zeros(img.shape + (4,), np.uint8)
    rgba[..., 3] = 255 - img  # black ink on a transparent background
    result = parse(png(rgba), ppm=PPM)
    assert result.stats["doorCount"] == 3 and len(result.building.rooms) == 3


def test_a_detected_fridge_too_small_for_one_is_a_basin(monkeypatch):
    """v4 takes a vanity's basins for fridges. A fridge is 0.6 m or more each way; a box 0.4 m deep is a sink."""
    from app.services import furniture_detector, plan_images

    plan = parse(png(draw_plan()), ppm=PPM)
    left, _, _, top = plan_images.crop_to(plan.building)
    seen = [  # x0, y0, x1, y1 in plan meters
        (8.0, 2.6, 8.45, 3.0),  # a basin
        (8.0, 1.8, 8.55, 2.2),  # a wider basin: wide enough, but not deep enough
        (1.0, 6.3, 1.7, 7.0),  # a fridge
    ]
    at = furniture_detector.SEEN_AT
    boxes = [("fridge", *(at * v for v in (x0 - left, top - y1, x1 - left, top - y0)), 0.8) for x0, y0, x1, y1 in seen]
    monkeypatch.setattr(furniture_detector, "detect_furniture", lambda *_: boxes)
    found = furniture_detector.detect_in_plan(draw_plan(), plan.building, plan.stats, Settings(_env_file=None))
    assert [kind for kind, *_ in found] == ["sink", "sink", "fridge"]
    assert np.allclose([box for _, *box, _ in found], seen, atol=0.02)


def as_saved_by_a_phone(picture: np.ndarray, tag: int, kind: str = "JPEG") -> bytes:
    """`picture` stored the way the sensor lay, with the EXIF tag that says how to turn it."""
    turned = {
        1: picture, 2: picture[:, ::-1], 3: picture[::-1, ::-1], 4: picture[::-1], 5: picture.T,
        6: np.rot90(picture), 7: picture[::-1, ::-1].T, 8: np.rot90(picture, -1),
    }[tag]  # fmt: skip
    exif = Image.Exif()
    exif[0x0112] = tag  # Orientation
    buffer = io.BytesIO()
    Image.fromarray(turned.copy()).save(buffer, kind, exif=exif)
    return buffer.getvalue()


@pytest.mark.parametrize(
    ("tag", "kind"), [*((tag, "JPEG") for tag in range(1, 9)), (6, "PNG"), (6, "WEBP"), (6, "TIFF"), (8, "TIFF")]
)
def test_phone_photo_is_read_the_way_it_was_held(tag, kind):
    """A plan on its side has the entrance at the top and the bedrooms below the living room."""
    plan = draw_plan()
    photo = as_saved_by_a_phone(plan, tag, kind)
    with Image.open(io.BytesIO(photo)) as saved:  # what any other program shows
        shown = np.asarray(ImageOps.exif_transpose(saved).convert("L")).astype(int)
    read = load_plan_image(photo)
    assert read.shape == plan.shape == shown.shape
    assert np.abs(read - shown).mean() < 1
    assert np.abs(read - plan.astype(int)).mean() < 6


def test_damaged_orientation_is_ignored():
    plan = draw_plan()
    photo = bytearray(as_saved_by_a_phone(plan, 6))
    at = photo.index(b"Exif\x00\x00") + 6
    photo[at : at + 8] = b"\xff" * 8  # neither byte order nor tags
    assert load_plan_image(bytes(photo)).shape == plan.T.shape


def test_not_a_plan():
    with pytest.raises(raster_plan.ImageReadError):
        load_plan_image(b"not a picture at all")
    with pytest.raises(ParseError, match="walls"):
        parse(png(np.full((400, 400), 255, np.uint8)))
    assert not is_plan_image(b"AC1032 dwg header")


@pytest.mark.skipif(not EXAMPLE.is_file(), reason="examples/ not present")
def test_dark_mode_example_picture():
    """examples/floor-plan-darkmode.png: a 36'-0" x 52'-4" (10.97 x 15.95 m) house, measured from its doors."""
    result = parse(EXAMPLE.read_bytes())
    stats = result.stats
    assert stats["image"]["darkMode"] and stats["scaleSource"] == "doors"
    assert stats["extent"] == pytest.approx([10.97, 15.95], rel=0.06)
    assert stats["doorCount"] >= 8 and stats["windowCount"] >= 9
    assert len(result.building.rooms) >= 8
    # Ten doors have a swing, and two of them two leaves, half open. The others are sliding or folding ones, and a wide
    # opening.
    assert sorted(o.leaves for w in result.building.walls for o in w.openings if o.swing) == [1] * 8 + [2] * 2
    # The great room + kitchen + dining (open plan, 15 + 11.5 ft by 17.5 ft... ~ 50 m²) is the biggest room.
    assert max(room_areas(result)) == pytest.approx(52, rel=0.15)


# --- Pipeline: the same checks and review as a drawing -------------------------------------------------


async def test_image_pipeline_without_ai(settings):
    from app.services import babylon_scene, pipeline

    stages: list[str] = []

    async def stage(name):
        stages.append(name)

    built = await pipeline.build_image_model(png(draw_plan()), settings, ai=False, stage=stage)
    assert built.error is None and built.report.ai == "off"
    assert stages == ["reading", "checking", "fixing"]
    assert built.drawing["source"] == "image" and built.drawing["image"]["wallWidthPx"] > 0
    building = built.result.building
    assert len(building.rooms) == 3 and built.result.stats["doorCount"] == 3
    scene = babylon_scene.build_scene(building)  # walkable: the renderer accepts it
    assert scene is not None


async def test_image_pipeline_review_sees_the_picture(monkeypatch, settings):
    from types import SimpleNamespace

    from app.services import llm, pipeline
    from app.services.reviewer import _Answer as ReviewAnswer

    requests = []

    async def parse_call(**kwargs):
        requests.append(kwargs)
        answer = ReviewAnswer(rooms=[], patches=[], decisions=[], notes="ok")
        message = SimpleNamespace(parsed=answer, refusal=None)
        return SimpleNamespace(choices=[SimpleNamespace(message=message)])

    client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(parse=parse_call)))
    monkeypatch.setattr(llm, "make_client", lambda _settings: client)
    keyed = settings.model_copy(update={"openai_api_key": "sk-test"})
    built = await pipeline.build_image_model(png(draw_plan()), keyed, ai=True)
    assert built.error is None and built.report.ai == "used"
    content = requests[0]["messages"][1]["content"]
    pictures = [part["image_url"]["url"] for part in content if part["type"] == "image_url"]
    assert len(pictures) == 2 and all(url.startswith("data:image/png;base64,iVBOR") for url in pictures)


async def test_image_pipeline_reports_a_picture_without_walls(settings):
    from app.services import pipeline

    built = await pipeline.build_image_model(png(np.full((300, 300), 255, np.uint8)), settings, ai=False)
    assert built.result is None and "walls" in str(built.error)
    with pytest.raises(raster_plan.ImageReadError):
        await pipeline.build_image_model(b"garbage", settings, ai=False)


@pytest.fixture
def detector(monkeypatch):
    """Runs worker functions in-process, and `detector.found` instead of the trained model."""
    from types import SimpleNamespace

    from app.services import furniture_detector, pipeline

    async def inline(_settings, fn, *args):
        return fn(*args)

    fake = SimpleNamespace(found=lambda gray: [], shown=[])

    def detect(gray, _settings):
        fake.shown.append(gray)
        return fake.found(gray)

    monkeypatch.setattr(pipeline.workers, "run", inline)
    monkeypatch.setattr(furniture_detector, "model_available", lambda _s: True)
    monkeypatch.setattr(furniture_detector, "detect_furniture", detect)
    return fake


async def test_uploaded_picture_gets_furniture_from_the_detector(detector, settings):
    """Detector boxes become furniture in the built plan, once its walls are known."""
    from app.services import pipeline

    def bed(gray):  # 1.6 x 2 m against bedroom 1's right wall (x 8.2..9.8, y 0.8..2.8 m): shares of the picture shown
        high, wide = gray.shape
        margin, across, up = 0.6, 10 + 2 * 0.6, 8 + 2 * 0.6
        left, right = (wide * (x + margin) / across for x in (8.2, 9.8))
        top, bottom = (high * (1 - (y + margin) / up) for y in (2.8, 0.8))
        return [("bed", left, top, right, bottom, 0.9)]

    detector.found = bed
    stages = []

    async def stage(name):
        stages.append(name)

    built = await pipeline.build_image_model(png(draw_plan()), settings, ai=False, stage=stage)
    assert built.error is None and detector.shown and stages[:3] == ["reading", "furniture", "checking"]
    assert built.result.stats["furnitureCount"] == 1
    beds = [f for f in built.result.building.furniture if f.category == "bed"]
    assert len(beds) == 1 and beds[0].matched_by == "detector"
    # Where it was drawn, as a share of the building's extent (the upload path guesses the scale from the doors).
    xs = [x for w in built.result.building.walls for x in (w.start[0], w.end[0])]
    ys = [y for w in built.result.building.walls for y in (w.start[1], w.end[1])]
    fx = (beds[0].position[0] - min(xs)) / (max(xs) - min(xs))
    fy = (beds[0].position[1] - min(ys)) / (max(ys) - min(ys))
    assert abs(fx - 0.9) < 0.05 and abs(fy - 1.8 / 8) < 0.05, (fx, fy)
    assert any("detector found 1" in n for n in built.report.notes)


async def test_a_failure_of_the_detector_leaves_the_plan_without_furniture(detector, settings):
    from app.services import pipeline

    def broken(gray):
        raise RuntimeError("out of memory")

    detector.found = broken
    built = await pipeline.build_image_model(png(draw_plan()), settings, ai=False)
    assert built.error is None and built.result.building.furniture == [] and len(built.result.building.rooms) == 3
    assert any("found 0 item" in note for note in built.report.notes)


async def test_furniture_can_be_left_out(detector, settings):
    from app.services import pipeline

    options = ParseOptions(place_furniture=False)
    built = await pipeline.build_image_model(png(draw_plan()), settings, ai=False, options=options)
    assert built.error is None and not detector.shown


async def test_uploaded_picture_without_a_detector_model_still_builds(settings):
    from app.services import pipeline

    built = await pipeline.build_image_model(png(draw_plan()), settings, ai=False)
    assert built.error is None and built.result.building.furniture == []
    assert any("DETECTOR_MODEL_PATH" in n for n in built.report.notes)


@pytest.mark.skipif(not (EXAMPLE.is_file() and BUNDLED_DETECTOR_MODEL.is_file()), reason="needs detector/models/")
async def test_uploaded_example_picture_gets_furniture_from_the_bundled_model(settings):
    """The suite turns the detector off. With the default model, the example's bedrooms, living room and bathrooms
    get their grey furniture: v3 puts 21 pieces into its 3D plan and v4 34. Among those are all 3 beds and a fourth
    one on the great room's second sofa, 9 chairs, all 3 toilets and the primary bath's two basins, which v4 takes for
    fridges."""
    from app.services import pipeline

    with_model = settings.model_copy(update={"detector_model_path": str(BUNDLED_DETECTOR_MODEL)})
    built = await pipeline.build_image_model(EXAMPLE.read_bytes(), with_model, ai=False)
    detected = Counter(f.category for f in built.result.building.furniture if f.matched_by == "detector")
    assert built.error is None and sum(detected.values()) >= 30, detected
    assert detected["toilet"] == 3 and detected["bed"] >= 3 and detected["chair"] >= 8, detected
    assert detected["sofa"] >= 1 and detected["nightstand"] >= 5, detected
    assert detected["sink"] >= 4 and detected["fridge"] == 0, detected
    # The shower corner of the lower right bathroom is open to the rest of it, as it is drawn.
    assert "bathroom_open" not in {f.kind for f in built.report.findings}


def test_pictures_and_pdfs_are_detected_as_image_uploads():
    from app.services.dwg_convert import detect_format

    assert detect_format("plan.png", png(draw_plan())) == "image"
    assert detect_format("plan.pdf", b"%PDF-1.7\n...") == "image"
    assert detect_format("plan.dxf", b"0\nSECTION\n2\nHEADER\n") == "dxf"

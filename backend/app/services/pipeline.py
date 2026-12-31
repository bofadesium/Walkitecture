"""From a DXF to a checked building model (ARCHITECTURE.md §4): every step before the 3D scene is built.

    read       describe the drawing + build walls/openings/rooms/furniture with the rule-based roles
    classify   (AI) layer and block roles from the drawing's inventory; rebuild when they differ
    furniture  (AI) identify furniture blocks the rules could not
    check      guardrail findings: furniture conflicts, interior windows, rooms without an entrance...
    render     pictures of the original drawing and of the model (plan_images.py)
    review     (AI, with vision) room-by-room comparison of the pictures, patches, one decision per finding
    fix        apply them, then enforce the furniture rule (guardrails.resolve)

The AI steps run when asked (uploads) and an OpenAI key is configured. Any AI failure falls back to the
rule-based result and the findings' defaults: the pipeline never fails because of the LLM, and the hard
rules hold either way. CPU-heavy steps run in worker processes (workers.py).
"""

import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass

import numpy as np

from app.config import Settings
from app.schemas.checks import CheckReport, ClassificationSummary
from app.schemas.parse import ParseOptions
from app.services import furniture_detector, guardrails, plan_images, raster_plan, reviewer, workers
from app.services.drawing_reader import DrawingReadError
from app.services.dxf_parser import ParseError, ParseResult
from app.services.furniture_llm import classify_unknown_furniture
from app.services.furniture_placement import FurnitureCandidate, place_furniture
from app.services.layers import layer_patterns
from app.services.llm import LLMUnavailable
from app.services.llm_classify import propose_classification

logger = logging.getLogger(__name__)

Stage = Callable[[str], Awaitable[None]]
STAGES = ("queued", "converting", "reading", "classifying", "rebuilding", "furniture", "checking", "rendering",
          "reviewing", "fixing", "saving")  # fmt: skip
MIN_WALL_SHARE = 0.3  # the AI's layer roles are rejected if they keep fewer walls than this share of the rules'


@dataclass
class Built:
    """Everything building a plan produced: the drawing, the parse result or error, the options used and the
    check report.
    """

    drawing: dict | None
    result: ParseResult | None  # None when the drawing could not be turned into a building
    error: ParseError | None
    options: ParseOptions  # the layer/block roles actually used
    report: CheckReport


async def _no_stage(_: str) -> None:
    """Stage callback that reports nothing (for callers without progress updates)."""
    return None


async def _read(dxf: bytes, options: ParseOptions, settings: Settings) -> tuple[dict, ParseResult | ParseError]:
    """Read and parse a DXF in a worker; read errors become ParseError."""
    try:
        return await workers.read_drawing(dxf, layer_patterns(settings, options), options, settings)
    except DrawingReadError as exc:
        raise ParseError(str(exc)) from exc


def _walls(outcome: ParseResult | ParseError) -> int:
    """Number of walls a parse found (0 for a failed parse)."""
    return len(outcome.building.walls) if isinstance(outcome, ParseResult) else 0


async def build_model(
    dxf: bytes, options: ParseOptions | None, settings: Settings, *, ai: bool, stage: Stage = _no_stage
) -> Built:
    """`options=None` means a fresh drawing: the AI may choose the layer roles. Raises ParseError only
    when the file cannot be read at all; a drawing that yields no building comes back with `error`."""
    ai_run = _AiRun(ai, settings)
    use_ai, report, failed = ai_run.use_ai, ai_run.report, ai_run.failed

    effective = options or ParseOptions()
    await stage("reading")
    drawing, outcome = await _read(dxf, effective, settings)

    if use_ai and options is None:
        await stage("classifying")
        try:
            proposal = await propose_classification(drawing, settings)
        except Exception as exc:  # noqa: BLE001 - any AI failure falls back to the rules
            failed("layer classification", exc)
        else:
            summary = ClassificationSummary(
                applied=False, layers=len(proposal.layers), blocks=len(proposal.blocks), notes=proposal.notes
            )
            proposed = proposal.parse_options
            if proposed.model_dump(exclude_none=True) and proposed != effective:
                await stage("rebuilding")
                drawing_ai, outcome_ai = await _read(dxf, proposed, settings)
                rules, by_ai = _walls(outcome), _walls(outcome_ai)
                if by_ai and by_ai >= MIN_WALL_SHARE * rules:
                    drawing, outcome, effective = drawing_ai, outcome_ai, proposed
                    summary.applied = True
                else:
                    report.notes.append(
                        f"The AI's layer roles gave {by_ai} walls against {rules} from the rules; kept the rules."
                    )
            report.classification = summary

    if isinstance(outcome, ParseError):
        return Built(drawing, None, outcome, effective, report)
    result = outcome

    return await _check(result, drawing, effective, ai_run, stage, settings, _dxf_pictures(dxf))


async def build_image_model(
    data: bytes | np.ndarray,
    settings: Settings,
    *,
    ai: bool,
    stage: Stage = _no_stage,
    options: ParseOptions | None = None,
    pixels_per_meter: float | None = None,
) -> Built:
    """A floor plan picture or PDF (raster_plan.py) to a checked building model: the same checks, AI review
    and fixes as a DWG, without the layer steps (a picture has no layers), and furniture from the detector (when a
    model is configured). `data` is the file, or the picture already read from it (raster_plan.read_plan_image).
    `pixels_per_meter` is in that picture's pixels. Raises ParseError (ImageReadError) only when the file cannot be
    read; a picture with no walls comes back with `error`."""
    ai_run = _AiRun(ai, settings)
    effective = options or ParseOptions()
    await stage("reading")
    gray = await raster_plan.read_plan_image(data, settings) if isinstance(data, bytes) else data
    drawing = {"source": "image", "width": int(gray.shape[1]), "height": int(gray.shape[0])}
    try:
        result = await workers.run(settings, _parse_image, gray, effective, settings, pixels_per_meter)
    except workers.DrawingTooComplex:
        raise
    except ParseError as exc:
        return Built(drawing, None, exc, effective, ai_run.report)
    drawing["image"] = result.stats.get("image")
    if effective.place_furniture:
        await _detect_furniture(gray, result, settings, stage, ai_run.report)
    return await _check(result, drawing, effective, ai_run, stage, settings, _image_pictures(gray))


async def _detect_furniture(gray, result: ParseResult, settings: Settings, stage: Stage, report: CheckReport) -> None:
    """Adds the furniture that the detector finds in a picture. A failure never fails the plan: it is built without."""
    if not furniture_detector.model_available(settings):
        report.notes.append("No furniture detector model configured (DETECTOR_MODEL_PATH): no furniture was detected.")
        return
    await stage("furniture")
    building, found = result.building, []
    try:
        found = await workers.run(settings, furniture_detector.detect_in_plan, gray, building, result.stats, settings)
    except Exception:  # noqa: BLE001
        logger.exception("Furniture detector failed; building the plan without detected furniture")
    candidates = [
        FurnitureCandidate(
            block=f"detected {kind}", layer="image", category=kind, matched_by="detector",
            points=[(x0, y0), (x1, y0), (x1, y1), (x0, y1)],
        )
        for kind, x0, y0, x1, y1, _score in found
    ]  # fmt: skip
    building.furniture = place_furniture(candidates, building.walls, result.warnings, rooms=building.rooms)
    result.stats["furnitureCount"] = len(building.furniture)
    report.notes.append(f"Furniture detector found {len(found)} item(s).")


class _AiRun:
    """Whether the AI steps run, the report they write to, and their failures."""

    def __init__(self, ai: bool, settings: Settings):
        self.use_ai = ai and bool(settings.openai_api_key)
        self.report = CheckReport(ai="used" if self.use_ai else "unavailable" if ai else "off")
        if ai and not self.use_ai:
            self.report.notes.append("No OpenAI key on the server: the automatic checks used their default fixes.")
        self.failures = 0

    def failed(self, step: str, exc: Exception) -> None:
        """Record that an AI step failed, so the rule-based result is used and the report says so."""
        self.failures += 1
        if isinstance(exc, LLMUnavailable):
            logger.warning("AI %s failed: %s", step, exc)
        else:
            logger.exception("AI %s failed unexpectedly", step)
        self.report.notes.append(f"AI {step} unavailable ({exc}); used the rule-based result.")


Pictures = Callable[[ParseResult, Settings], Awaitable[tuple[bytes, bytes] | None]]


def _dxf_pictures(dxf: bytes) -> Pictures:
    """The review's pictures of a DWG/DXF plan: (drawing.png, model.png), or None."""

    async def render(result: ParseResult, settings: Settings):
        factor, origin = result.stats.get("unitFactor"), result.stats.get("planOrigin")
        if not (factor and origin):
            return None
        return await workers.run(settings, plan_images.render_pair, dxf, result.building, factor, tuple(origin))

    return render


def _image_pictures(gray) -> Pictures:
    """The review's pictures of a picture plan: the picture cropped to the walls, beside the model."""

    async def render(result: ParseResult, settings: Settings):
        return await workers.run(settings, _render_image_pair, gray, result.building, result.stats)

    return render


def _parse_image(gray, options: ParseOptions, settings: Settings, pixels_per_meter) -> ParseResult:
    """Worker-process entry point (run_in_executor passes no keyword arguments)."""
    return raster_plan.parse_image(gray, options, settings, pixels_per_meter=pixels_per_meter)


def _render_image_pair(gray, building, stats: dict) -> tuple[bytes, bytes] | None:
    """The source picture and the model, both cropped to the walls, as PNGs for the review; None without walls."""
    crop = plan_images.crop_to(building)
    if crop is None:
        return None
    picture = raster_plan.render_source(gray, stats, crop, plan_images.LONG_SIDE_PX)
    return picture, plan_images.render_model(building, crop)


async def _check(
    result: ParseResult, drawing: dict | None, effective: ParseOptions, ai_run: _AiRun, stage: Stage,
    settings: Settings, pictures: Pictures,
) -> Built:  # fmt: skip
    """Everything after the building is read: AI furniture names, guardrail checks, AI review, fixes."""
    use_ai, report, failed = ai_run.use_ai, ai_run.report, ai_run.failed
    if use_ai and result.unresolved_furniture:
        await stage("furniture")
        try:
            await identify_furniture(result, settings)
        except Exception as exc:  # noqa: BLE001
            failed("furniture identification", exc)

    await stage("checking")
    analysis = await workers.run(settings, guardrails.analyze, result.building)
    report.notes += analysis.notes
    patches, decisions = [], {}
    if use_ai:
        images = None
        await stage("rendering")
        try:
            images = await pictures(result, settings)
        except Exception as exc:  # noqa: BLE001 - the review still runs, without pictures
            logger.warning("Rendering the plan for the visual review failed: %s", exc)
            report.notes.append(f"Visual check skipped: the drawing could not be rendered ({type(exc).__name__}).")
        await stage("reviewing")
        try:
            review = await reviewer.ai_review(
                result.building, result.warnings, result.stats, analysis.findings, settings, images=images
            )
        except Exception as exc:  # noqa: BLE001
            failed("review", exc)
        else:
            patches, decisions = review.patches, review.decisions
            report.visual = review.rooms
            report.notes += [f"Ignored AI answer: {r}" for r in review.rejected]
            if review.notes:
                report.notes.append(f"AI review: {review.notes}")
    if use_ai and ai_run.failures >= 2:
        report.ai = "unavailable"

    await stage("fixing")
    resolution = await workers.run(settings, guardrails.resolve, result.building, analysis.findings, patches, decisions)
    result.building = resolution.building
    report.findings, report.changes = resolution.findings, resolution.changes
    report.notes += resolution.notes
    result.stats["furnitureCount"] = len(result.building.furniture)
    result.stats["wallCount"] = len(result.building.walls)
    result.stats["checks"] = {"findings": len(report.findings), "changes": len(report.changes), "ai": report.ai}
    return Built(drawing, result, None, effective, report)


async def identify_furniture(result: ParseResult, settings: Settings) -> None:
    """Ask the LLM about furniture blocks the rules could not identify, then place them by rule."""
    unresolved = result.unresolved_furniture
    if not unresolved or not settings.openai_api_key:
        return
    categories = await classify_unknown_furniture(unresolved, result.building.rooms, settings)
    identified = []
    for index, category in categories.items():
        if category != "none":
            candidate = unresolved[index]
            candidate.category, candidate.matched_by = category, "llm"
            identified.append(candidate)
    if not identified:
        return
    start = len(result.building.furniture) + 1
    building = result.building
    added = place_furniture(identified, building.walls, result.warnings, start, building.furniture, building.rooms)
    result.building.furniture.extend(added)
    result.stats["furnitureCount"] = len(result.building.furniture)
    result.stats["llmFurniture"] = [f.source_block for f in added]
    result.stats["unresolvedFurnitureBlocks"] = sorted({c.block for c in unresolved if c.matched_by != "llm"})

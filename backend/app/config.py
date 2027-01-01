"""Application settings, loaded from environment variables (and an optional .env file)."""

from functools import lru_cache
from pathlib import Path
from typing import Annotated, Literal

from pydantic import field_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

CsvList = Annotated[list[str], NoDecode]
FOOT = 0.3048  # meters
DEFAULT_SEED_PASSWORD = "walkitecture-demo"  # docker-compose dev default; refused in production
# The trained furniture detector in the repo (detector/models/README.md). The Docker image has its own copy
# and sets DETECTOR_MODEL_PATH to it.
BUNDLED_DETECTOR_MODEL = Path(__file__).resolve().parents[2] / "detector" / "models" / "furniture-v4.onnx"


def _word(*words: str) -> list[str]:
    """Globs for layers with a word that begins like this: "WALL" is in "Walls", "A-WALL-FULL" and "Interior Walls"."""
    return [glob for word in words for glob in (f"{word}*", f"*[-_ ]{word}*")]


def _both(a: str, b: str) -> list[str]:
    return [f"*{a}*{b}*", f"*{b}*{a}*"]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    # --- Infrastructure -------------------------------------------------------------
    database_url: str = "postgresql+asyncpg://walkitecture:walkitecture@localhost:5433/walkitecture"
    cors_origins: CsvList = ["http://localhost:5173", "http://localhost:3000"]
    max_upload_mb: int = 25
    log_level: str = "INFO"
    # Built frontend (Vite dist/) to serve at "/"; set in the Docker image. Unset -> "/" redirects to /docs.
    static_dir: str | None = None

    # production: refuse to start without a strong JWT_SECRET or with the default seed credentials
    app_env: Literal["development", "production"] = "development"

    # --- Auth (JWT) ---------------------------------------------------------------------
    jwt_secret: str | None = None  # unset -> random per process (tokens die on restart)
    jwt_algorithm: str = "HS256"
    jwt_expire_minutes: int = 60 * 24  # a stolen token works until it expires, or its owner logs out
    # Attempts per minute per client IP (0 disables); behind Traefik set FORWARDED_ALLOW_IPS so the IP is real
    login_rate_limit: int = 10
    register_rate_limit: int = 5

    # --- What one visitor, one account and one day may cost (0 disables a limit) --------
    # Per hour per client IP, not per account: accounts are free to make, and one (the demo login) can be shared.
    upload_rate_limit: int = 20  # uploads and "process again"; each one makes about three LLM calls
    ai_rate_limit: int = 60  # chat edits, /classify and /review
    max_plans_per_user: int = 100  # as many as the plan list shows
    # LLM calls per day (UTC) for the whole server. After that the rules take over, as without a key. This is what
    # bounds the OpenAI bill, whoever asks; also set a monthly limit in the OpenAI dashboard.
    llm_daily_calls: int = 300

    # --- Seed (scripts/seed.py, run on container start) ---------------------------------
    # Seeding is off unless both are set (docker-compose sets dev defaults).
    seed_username: str | None = None
    seed_password: str | None = None
    seed_sample_plans: bool = True  # give the seed user the demo apartment + /examples drawings
    seed_examples_dir: str | None = None  # default: <repo>/examples when present

    # --- DWG -> DXF conversion (LibreDWG) ---------------------------------------------
    dwg2dxf_path: str = "dwg2dxf"
    dwg_convert_timeout_s: float = 90.0
    # Reading/building a drawing runs in worker processes (app/services/workers.py), never in the event loop.
    process_in_background: bool = True  # uploads return at once and are processed by a background job
    parse_workers: int = 2
    parse_timeout_s: float = 300.0
    # Memory for one sandboxed decoder (app/services/sandbox.py): dwg2dxf, or reading a picture or PDF.
    decoder_memory_mb: int = 1536

    # --- Furniture detector (detector/README.md) for image and PDF plans ----------------
    # The trained model (.onnx), the bundled v4 model by default: it reads shaded plans as well as line drawings,
    # and finds desks, dressers, nightstands, bookshelves and fridges too. furniture-v1.onnx scores a little higher
    # on plain line drawings (detector/models/README.md). Empty or a missing file -> image plans get no detected
    # furniture.
    detector_model_path: str | None = str(BUNDLED_DETECTOR_MODEL)
    detector_min_score: float = 0.35

    # --- OpenAI edit interpretation ----------------------------------------------------
    openai_api_key: str | None = None
    # Another service with an OpenAI-compatible API (chat completions with images and JSON schemas). Empty = OpenAI.
    # The key, the model and the reasoning effort above and below then belong to that service.
    openai_base_url: str = ""
    openai_model: str = "gpt-5-mini"
    # Reasoning models (gpt-5*) think before answering. Measured on the apartment example's layer
    # classification: "high" 67-74 s (~7k reasoning tokens), "medium" (model default) ~35 s, "low" ~22 s,
    # "minimal" ~15 s. Empty = the model's default (also use empty for non-reasoning models such as gpt-4o).
    openai_reasoning_effort: Literal["", "minimal", "low", "medium", "high"] = "high"
    openai_timeout_s: float = 300.0  # per attempt: "high" needs minutes headroom on large drawings
    openai_max_retries: int = 1

    # --- Drawing convention (layer name patterns, case-insensitive, glob syntax) -------
    # English (AIA) and Spanish, as in most of /examples, then Italian, French, German, Portuguese and Catalan. A
    # pattern with a * leaves out the layers that only write about things, such as "A-WALL-IDEN"
    # (classify.ANNOTATION_WORDS).
    wall_layers: CsvList = [
        *_word("WALL", "MUR", "PARE[DT]", "TABIQUE", "TRAMEZZ", "CLOISON", "ALVENARIA", "ENVAN"),
        "*WAND*", "*WÄND*", "*WAEND*", "*MAUER*",
    ]  # fmt: skip
    window_layers: CsvList = [
        *_word("WINDOW", "VENTANA", "FINESTR", "VETRAT", "FEN[EÊ]TRE", "JANELA"), "*FENSTER*", "A-GLAZ*", "A-WIND*",
    ]  # fmt: skip
    door_layers: CsvList = [
        # Not "PORTA*": Italian load-bearing walls are "portanti".
        *_word("DOOR", "PUERTA", "PORT[AE]S", "PORT[AE][-_ ]"), "PORT[AE]", "*[-_ ]PORT[AE]", "*TÜR*", "*TUER*",
    ]  # fmt: skip
    # Mixed door + window layers: blocks with a swing arc are doors, others windows.
    opening_layers: CsvList = [
        "CARPINTERIA*", "CARPENTRY*", "A-OPEN*", "CERR*",
        *_word("INFISS", "SERRAMENT", "MENUISERIE", "ESQUADRIA", "CAIXILH", "FUSTERIA"),
        *_both("DOOR", "WINDOW"), *_both("PUERTA", "VENTANA"), *_both("PORTE", "FINESTR"), *_both("PORTA", "JANELA"),
        *_both("PORTE", "FEN[EÊ]TRE"), *_both("TÜR", "FENSTER"), *_both("TUER", "FENSTER"),
    ]  # fmt: skip
    room_layers: CsvList = [
        "ROOM*", "A-ROOM*", "A-FLOR-IDEN*", "RM[-_ N]*", "*[-_ ]RM[-_ N]*",
        *_word("AREA", "ÁREA", "SUPERFICI", "RAUM", "RÄUM", "RAEUM", "LOCALI", "LOCAUX", "AMBIENTES", "AMBIENTI"),
        *_word("ESTANCIA"),
    ]  # fmt: skip
    furniture_layers: CsvList = [
        "FURN*", "A-FURN*", "I-FURN*", "A-FLOR-FIXT*", "PLUMB*", "MUEBLE*", "MOB*", "SANIT*", "ARRED*", "MEUBLE*",
        "MÖBEL*", "MOEBEL*", "M[OÓ]VEIS*",
    ]  # fmt: skip

    # --- Geometry defaults (meters; ARCHITECTURE.md specifies them in feet) -------------
    default_wall_thickness: float = 0.15
    default_ceiling_height: float = 10 * FOOT  # all walls 10 ft
    default_window_sill_height: float = 2.5 * FOOT  # windows span 2.5 ft ...
    default_window_height: float = (6.5 - 2.5) * FOOT  # ... to 6.5 ft
    default_door_height: float = 7 * FOOT  # door frames 0 to 7 ft

    @field_validator(
        "cors_origins",
        "wall_layers",
        "window_layers",
        "door_layers",
        "opening_layers",
        "room_layers",
        "furniture_layers",
        mode="before",
    )
    @classmethod
    def _split_csv(cls, value: object) -> object:
        if isinstance(value, str):
            return [item.strip() for item in value.split(",") if item.strip()]
        return value

    @property
    def max_upload_bytes(self) -> int:
        return self.max_upload_mb * 1024 * 1024

    def production_problems(self) -> list[str]:
        """Reasons this configuration must not run with APP_ENV=production (empty = fine)."""
        if self.app_env != "production":
            return []
        problems = []
        if not self.jwt_secret or len(self.jwt_secret) < 32:
            problems.append("JWT_SECRET must be set to at least 32 characters (openssl rand -hex 32).")
        if self.seed_username and self.seed_password == DEFAULT_SEED_PASSWORD:
            problems.append("The default seed password is not allowed; set SEED_USERNAME= (empty) to disable seeding.")
        return problems


@lru_cache
def get_settings() -> Settings:
    return Settings()

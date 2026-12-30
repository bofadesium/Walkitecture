"""Uniform error responses: {"error": {"code", "message", "problems"}}."""

import math
from typing import Any

from fastapi import FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from app.services.dwg_convert import ConversionError
from app.services.dxf_parser import ParseError
from app.services.edits import EditRejected
from app.services.geometry import Problem
from app.services.llm import LLMUnavailable
from app.services.plan_store import NothingToUndo, PlanBusy, PlanNotFound, PlanNotParsed, VersionConflict


class ApiError(Exception):
    """An error the API returns as-is, with its HTTP status, code, message and optional problems and headers."""

    def __init__(
        self, status: int, code: str, message: str, problems: list[Problem] | None = None,
        headers: dict[str, str] | None = None,
    ):  # fmt: skip
        self.status, self.code, self.message, self.problems = status, code, message, problems or []
        self.headers = headers
        super().__init__(message)


def error_response(
    status: int, code: str, message: str, problems: list[Problem] | None = None, headers: dict[str, str] | None = None
) -> JSONResponse:
    """JSON error response in the uniform {"error": {...}} shape."""
    body = {
        "error": {
            "code": code,
            "message": message,
            "problems": [p.model_dump(by_alias=True) for p in problems or []],
        }
    }
    return JSONResponse(status_code=status, content=body, headers=headers)


# exception type -> (HTTP status, error code)
_SIMPLE_ERRORS: dict[type[Exception], tuple[int, str]] = {
    PlanNotFound: (404, "plan_not_found"),
    PlanNotParsed: (409, "plan_not_parsed"),
    VersionConflict: (409, "version_conflict"),
    NothingToUndo: (409, "nothing_to_undo"),
    PlanBusy: (409, "plan_processing"),
    ParseError: (422, "parse_failed"),
    ConversionError: (422, "dwg_conversion_failed"),
    LLMUnavailable: (503, "llm_unavailable"),
}


def _sayable(value: Any) -> Any:
    """The same value with numbers that JSON doesn't have (NaN, Infinity) as text."""
    if isinstance(value, dict):
        return {key: _sayable(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_sayable(item) for item in value]
    return str(value) if isinstance(value, float) and not math.isfinite(value) else value


def register_error_handlers(app: FastAPI) -> None:
    """Map ApiError, EditRejected and the services' own exceptions to uniform JSON error responses."""

    @app.exception_handler(ApiError)
    async def _api_error(_: Request, exc: ApiError) -> JSONResponse:
        return error_response(exc.status, exc.code, exc.message, exc.problems, exc.headers)

    @app.exception_handler(EditRejected)
    async def _edit_rejected(_: Request, exc: EditRejected) -> JSONResponse:
        return error_response(422, "edit_rejected", str(exc), exc.problems)

    @app.exception_handler(RequestValidationError)
    async def _invalid(_: Request, exc: RequestValidationError) -> JSONResponse:
        # FastAPI's own answer, which quotes what was sent. JSON can't say NaN or Infinity, though it was sent as such.
        return JSONResponse(status_code=422, content={"detail": _sayable(jsonable_encoder(exc.errors()))})

    for exc_type, (status, code) in _SIMPLE_ERRORS.items():

        async def _handler(_: Request, exc: Exception, status: int = status, code: str = code) -> JSONResponse:
            return error_response(status, code, str(exc))

        app.add_exception_handler(exc_type, _handler)

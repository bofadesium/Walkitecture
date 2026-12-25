"""Refuse request bodies that are too big before they are read into memory or onto the disk.

FastAPI reads a whole body before a route sees it, whatever its size. Routes keep their own, more exact limits.
"""

from starlette.exceptions import HTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.api.errors import error_response

MAX_JSON_BYTES = 2 * 1024 * 1024  # a whole building model, the biggest JSON the API takes, is about 10 KB
MULTIPART_OVERHEAD = 64 * 1024  # an upload's body is its file plus a few headers


class BodyLimit:
    """ASGI middleware: file uploads may have `upload_bytes`, everything else MAX_JSON_BYTES."""

    def __init__(self, app: ASGIApp, upload_bytes: int):
        self.app = app
        self.upload_bytes = upload_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        headers = dict(scope["headers"])
        upload = headers.get(b"content-type", b"").lower().startswith(b"multipart/form-data")
        if upload:
            code, limit, allowed = "file_too_large", self.upload_bytes + MULTIPART_OVERHEAD, self.upload_bytes
        else:
            code, limit, allowed = "body_too_large", MAX_JSON_BYTES, MAX_JSON_BYTES
        message = f"{'Uploads' if upload else 'Requests'} are limited to {allowed // (1024 * 1024)} MB."

        announced = headers.get(b"content-length", b"")
        if announced.isdigit() and int(announced) > limit:
            await error_response(413, code, message)(scope, receive, send)
            return

        received = 0

        async def counted() -> Message:
            """`receive`, for bodies sent in pieces without saying how long they are."""
            nonlocal received
            event = await receive()
            received += len(event.get("body", b""))
            if received > limit:
                raise HTTPException(413, message)
            return event

        await self.app(scope, counted, send)

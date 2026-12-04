"""Process entry point: `python -m app.server`."""

from __future__ import annotations

import uvicorn

from app.core.config import Settings
from app.main import create_app


def main() -> None:
    settings = Settings.from_env()
    # Bound to all interfaces for container use. Exposure is controlled by the network layer.
    uvicorn.run(
        create_app(settings),
        host="0.0.0.0",  # noqa: S104
        port=settings.port,
        log_config=None,
        access_log=False,
    )


if __name__ == "__main__":
    main()

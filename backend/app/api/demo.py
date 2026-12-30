"""Demo-only admin control: jump the demo season to a stage. 404 on a real site.

``app.demo`` is imported inside the gate, so production never loads demo code.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlmodel import Session

from app.api.deps import require_admin
from app.config import settings
from app.db import get_session
from app.exceptions import NotFoundError, ValidationError
from app.models import User

router = APIRouter(prefix="/api/demo", tags=["demo"])


class DemoStage(BaseModel):
    id: str
    label: str


class DemoStageRequest(BaseModel):
    stage: str = Field(max_length=40)


def _require_demo() -> None:
    if not settings.is_demo_data:
        raise NotFoundError()


@router.get("/stages", response_model=list[DemoStage])
def list_stages(admin: User = Depends(require_admin)) -> list[DemoStage]:
    _require_demo()
    from app.demo.stage import STAGES

    return [DemoStage(id=key, label=label) for key, (label, _) in STAGES.items()]


@router.post("/stage", status_code=204)
def set_stage(
    payload: DemoStageRequest,
    admin: User = Depends(require_admin),
    session: Session = Depends(get_session),
) -> None:
    _require_demo()
    from app.demo.stage import STAGES, jump_to_stage

    if payload.stage not in STAGES:
        raise ValidationError("Unknown demo stage", reason="unknown_stage")
    jump_to_stage(session, payload.stage)

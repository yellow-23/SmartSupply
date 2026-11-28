import hmac
import os
from typing import Annotated

from fastapi import APIRouter, Depends, Header, HTTPException, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.services.notify_service import check_low_stock_and_notify, send_weekly_digest

router = APIRouter()

CRON_SECRET = os.environ.get("CRON_SECRET", "")


def _verify_cron_secret(x_cron_secret: Annotated[str | None, Header()] = None) -> None:
    # Falla cerrado: sin CRON_SECRET configurado nadie entra, y la comparacion es de tiempo constante
    # Se compara en bytes: compare_digest con str no-ASCII lanzaria TypeError (500) en vez de 403
    if not CRON_SECRET or not x_cron_secret or not hmac.compare_digest(
        x_cron_secret.encode("utf-8"), CRON_SECRET.encode("utf-8")
    ):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Secret de cron inválido")


@router.post("/low-stock")
def trigger_low_stock_check(
    _: Annotated[None, Depends(_verify_cron_secret)],
    db: Session = Depends(get_db),
    business_id: int | None = None,
):
    """Llamado por un cron externo (GitHub Actions) para revisar stock bajo en todos los negocios.
    `business_id` limita el envio a un solo negocio (para pruebas)."""
    return check_low_stock_and_notify(db, business_id)


@router.post("/weekly-digest")
def trigger_weekly_digest(
    _: Annotated[None, Depends(_verify_cron_secret)],
    db: Session = Depends(get_db),
    business_id: int | None = None,
):
    """Llamado por un cron externo (GitHub Actions) para mandar el resumen semanal.
    `business_id` limita el envio a un solo negocio (para pruebas)."""
    return send_weekly_digest(db, business_id)

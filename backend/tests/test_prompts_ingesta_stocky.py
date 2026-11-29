"""Pruebas de los textos de prompt (sin llamar a la API de Anthropic)."""
from datetime import date
from types import SimpleNamespace

from app.services.ingest_service import IngestService, _extraction_prompt
from app.services.stocky_service import _SYSTEM


def _chat_system_prompt() -> str:
    """Corre IngestService.chat con un cliente falso y devuelve el system prompt que habria enviado."""
    captured = {}

    def fake_create(**kwargs):
        captured.update(kwargs)
        return SimpleNamespace(content=[SimpleNamespace(text="respuesta de prueba")])

    service = IngestService()
    service.client = SimpleNamespace(messages=SimpleNamespace(create=fake_create))
    msgs = [SimpleNamespace(role="user", content="todo bien")]
    service.chat(msgs, preview_summary="resumen de prueba")
    return captured["system"]


def test_extraccion_incluye_hoy_y_no_deja_marcas():
    p = _extraction_prompt()
    assert date.today().isoformat() in p
    assert "{HOY}" not in p


def test_chat_ingesta_incluye_hoy_y_nueva_regla_confirmar():
    s = _chat_system_prompt()
    assert f"Hoy es {date.today().isoformat()}" in s
    assert "CONFIRMAR: usa la etiqueta exacta [CONFIRMAR]" in s
    assert "AUTO-CONFIRMAR" not in s
    # "no hay más" solo aparece como ejemplo de lo que NO es confirmación
    assert "NO es confirmación" in s
    assert "si la respuesta incluye la orden explícita" in s
    assert "Un solape de fechas" in s
    disparador = s.split("CONFIRMAR: usa la etiqueta")[1]
    assert disparador.index("no hay más") > disparador.index("SOLO si el usuario responde con una orden explícita")
    assert disparador.index("no hay más") < disparador.index("NO es confirmación")


def test_stocky_verifica_nombre_exacto_y_no_crea_productos():
    assert "usa list_products para confirmar el nombre exacto" in _SYSTEM
    assert "list_stock_levels" in _SYSTEM.split("nombre exacto")[1].split("\n")[0]
    assert "NO crees productos nuevos" in _SYSTEM
    assert "valor anterior y valor nuevo" in _SYSTEM


def test_chat_ingesta_permite_corregir_el_año_con_etiqueta():
    s = _chat_system_prompt()
    assert "CORREGIR AÑO" in s
    assert "[AÑO:2026]" in s
    assert "Solo puedes cambiar el año" in s

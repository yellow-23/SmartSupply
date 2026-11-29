from datetime import date

from app.services.ingest_service import EXTRACTION_PROMPT, _extraction_prompt


def test_prompt_incluye_hoy_y_regla_dia_mes():
    p = _extraction_prompt()
    assert date.today().isoformat() in p
    assert "dd/mm" in p
    assert "NINGUNA quede en el futuro" in p
    assert "encabezado o seccion" in p
    assert "un solo año" in p


def test_prompt_conserva_el_prompt_base_y_el_json_de_ejemplo():
    p = _extraction_prompt()
    assert p.startswith(EXTRACTION_PROMPT)
    assert '"records": [' in p and '"date": "YYYY-MM-DD"' in p


def test_prompt_dice_que_xx_xx_es_dia_mes_y_limita_la_antiguedad():
    p = _extraction_prompt()
    assert "SIEMPRE dia/mes, nunca mes/año" in p
    assert "de mas de 2 años de antiguedad" in p

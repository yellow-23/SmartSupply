import pytest
from fastapi import HTTPException

import app.api.notify as notify


@pytest.mark.parametrize("configured,header,ok", [
    ("", "", False),            # sin secreto configurado: nadie entra
    ("", None, False),
    ("abc", None, False),
    ("abc", "", False),
    ("abc", "x", False),
    ("abc", "ñandú", False),    # no-ASCII: 403, no 500
    ("abc", "abc", True),
])
def test_cron_secret(monkeypatch, configured, header, ok):
    monkeypatch.setattr(notify, "CRON_SECRET", configured)
    if ok:
        assert notify._verify_cron_secret(header) is None
    else:
        with pytest.raises(HTTPException) as e:
            notify._verify_cron_secret(header)
        assert e.value.status_code == 403

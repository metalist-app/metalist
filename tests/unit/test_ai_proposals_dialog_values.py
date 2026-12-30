"""Every choice the AI-Proposed Tags dialog offers is one the server accepts.

The dialog's "Entire vault" sent `vault` from 2026-10-22, when namespaces were renamed to vaults
on screen and the option's value was renamed with its label. The server accepts `namespace`, so
Apply was refused for that scope until 2026-12-23. The page and the server keep separate lists;
this test reads both.
"""

from pathlib import Path
import re
from typing import get_args

from app.api.routes.ai import BulkManageRequest

_DIALOG = Path(__file__).resolve().parents[2] / "app/static/js/modules/ai-chat/proposal-menu.js"


def _offered_values(source: str, field: str) -> list[str]:
    select = re.search(rf'<select name="{field}">(.*?)</select>', source, flags=re.DOTALL)
    assert select is not None, f"the dialog has no <select name=\"{field}\">"
    values = re.findall(r'<option value="([^"]*)"', select.group(1))
    assert values, f"<select name=\"{field}\"> offers no option"
    return values


def test_every_action_and_scope_the_dialog_offers_is_accepted_by_the_server():
    source = _DIALOG.read_text(encoding="utf-8")
    for field in ("action", "target"):
        accepted = set(get_args(BulkManageRequest.model_fields[field].annotation))
        assert accepted, f"BulkManageRequest.{field} names no accepted values"
        offered = _offered_values(source, field)
        assert set(offered) <= accepted, (
            f"the dialog offers {field} values the server refuses: {sorted(set(offered) - accepted)}"
        )
        assert set(offered) == accepted, f"the dialog leaves out {field} values: {sorted(accepted - set(offered))}"

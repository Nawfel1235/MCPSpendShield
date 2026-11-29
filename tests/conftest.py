from dataclasses import dataclass
from types import SimpleNamespace
from typing import Any

import pytest


@dataclass
class FakeContext:
    message: Any
    fastmcp_context: Any = None
    method: str = "tools/call"


@pytest.fixture
def make_context():
    def factory(tool_name: str = "lookup", client_id: str = "client-a") -> FakeContext:
        return FakeContext(
            message=SimpleNamespace(params=SimpleNamespace(name=tool_name)),
            fastmcp_context=SimpleNamespace(client_id=client_id),
        )

    return factory

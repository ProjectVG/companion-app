"""비즈니스 계층이 사용하는 공급자 독립 계약."""
from dataclasses import dataclass, field
from typing import Protocol


class ResponderError(Exception):
    def __init__(self, code, retryable=True):
        super().__init__(code)
        self.code = code
        self.retryable = retryable


@dataclass
class Reply:
    text: str
    usage: dict = field(default_factory=dict)


@dataclass
class ModelText:
    text: str
    usage: dict = field(default_factory=dict)


class TextModel(Protocol):
    name: str

    def request(self, text: str | list[dict], instruction: str) -> ModelText: ...


class Responder(Protocol):
    name: str

    def generate(self, context: dict) -> Reply: ...


class Analyzer(Protocol):
    def analyze(self, context: dict, reply_text: str) -> dict: ...


class UsageMeter(Protocol):
    def checkpoint(self) -> object: ...
    def since(self, checkpoint: object) -> dict: ...
    def summary(self) -> dict: ...

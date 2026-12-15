"""TTS 응답 프레임: [u32 LE 데이터 길이][u8 종류][데이터] (voice-server.md 3절)."""

import json
import struct

PCM, END, ERROR = 1, 2, 3
_HEADER = struct.Struct("<IB")


def pcm(data: bytes) -> bytes:
    return _HEADER.pack(len(data), PCM) + data


def end(**info) -> bytes:
    body = json.dumps(info).encode("utf-8")
    return _HEADER.pack(len(body), END) + body


def error(code: str) -> bytes:
    body = json.dumps({"code": code}).encode("utf-8")
    return _HEADER.pack(len(body), ERROR) + body

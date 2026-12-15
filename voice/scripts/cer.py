"""받아 적기 오류율(CER)을 int8_float16과 float16으로 재서 비교한다(r0-decisions.md 4절).

실제 마이크로 재는 방법
1. 아래 SENTENCES를 순서대로 평소 통화하듯 읽어 01, 02, … 이름으로 녹음한다(wav, flac, mp3).
   Windows 녹음기를 쓰면 설정에서 형식을 wav나 mp3로 바꾼다. 녹음은 저장소 밖 폴더에 두고 커밋하지 않는다.
2. PYTHONPATH=voice/src 로 faster-whisper가 있는 파이썬에서 실행한다.
   python voice/scripts/cer.py --model <faster-whisper-large-v3 폴더> --dir <녹음 폴더>

받아 적은 글은 --show를 줄 때만 화면에 보인다. 어디에도 저장하지 않는다.
"""

import argparse
import re
import time
from pathlib import Path

from companion_voice.stt import COMPUTE_TYPES, WhisperStt

SENTENCES = [
    "오늘은 가게에 손님이 많았어?",
    "나 방금 퇴근했어. 진짜 피곤하다.",
    "저녁은 먹었어? 나는 아직이야.",
    "주말에 비가 온다던데 뭐 할 거야?",
    "아까 보내 준 사진 잘 봤어.",
    "잠깐만, 택배가 온 것 같아.",
    "내일 아침 일곱 시에 일어나야 해.",
    "요즘 읽는 책이 있으면 알려 줘.",
    "회의가 길어져서 점심을 놓쳤어.",
    "목소리 들으니까 좋다.",
    "그 얘기 조금만 더 해 줄래?",
    "아니, 그게 아니라 다음 주 화요일 말이야.",
    "커피를 너무 많이 마셔서 잠이 안 와.",
    "고양이가 키보드 위에 올라갔어.",
    "너는 어떤 계절이 제일 좋아?",
    "이번 달에는 운동을 세 번밖에 못 갔어.",
    "창밖에 눈이 쌓이기 시작했어.",
    "어제 꿈에 네가 나왔어.",
    "할 일이 많은데 손이 안 가.",
    "이제 끊을게. 잘 자.",
]


def letters(text):
    return re.sub(r"[\W_]+", "", text)


def distance(expected, heard):
    row = list(range(len(heard) + 1))
    for i, a in enumerate(expected, 1):
        previous, row[0] = row[0], i
        for j, b in enumerate(heard, 1):
            previous, row[j] = row[j], min(row[j] + 1, row[j - 1] + 1, previous + (a != b))
    return row[-1]


def cer(pairs):
    """[(정답, 받아 적은 글)] → 전체 글자 오류율(%)."""
    errors = sum(distance(letters(a), letters(b)) for a, b in pairs)
    return 100 * errors / max(1, sum(len(letters(a)) for a, _ in pairs))


def recordings(folder):
    found = []
    for index, sentence in enumerate(SENTENCES, 1):
        matches = sorted(Path(folder).glob(f"{index:02d}.*"))
        if matches:
            found.append((sentence, matches[0]))
    return found


def read(path):
    """16kHz 모노 PCM16. wav·flac·mp3를 읽는다."""
    import numpy
    import soundfile

    audio, rate = soundfile.read(str(path), dtype="float32", always_2d=True)
    audio = audio.mean(axis=1)
    if rate != 16000:
        target = int(len(audio) * 16000 / rate)
        audio = numpy.interp(numpy.linspace(0, len(audio) - 1, target), numpy.arange(len(audio)), audio)
    return (numpy.clip(audio, -1, 1) * 32767).astype("<i2").tobytes()


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", required=True)
    parser.add_argument("--dir", required=True)
    parser.add_argument("--show", action="store_true", help="문장별 결과를 화면에 보인다")
    args = parser.parse_args(argv)
    files = recordings(args.dir)
    if not files:
        parser.error("01, 02, … 이름의 녹음이 없다")

    audio = [(sentence, read(path)) for sentence, path in files]
    result = {}
    for compute_type in COMPUTE_TYPES:
        stt = WhisperStt(args.model, compute_type=compute_type)
        stt.load(lambda stage: None)
        pairs, seconds = [], []
        for sentence, pcm in audio:
            began = time.perf_counter()
            pairs.append((sentence, stt.transcribe(pcm)))
            seconds.append(time.perf_counter() - began)
        result[compute_type] = cer(pairs)
        print(f"{compute_type}: CER {result[compute_type]:.2f}%  문장 {len(pairs)}개  "
              f"중앙값 {sorted(seconds)[len(seconds) // 2]:.2f}초")
        if args.show:
            for sentence, heard in pairs:
                if letters(sentence) != letters(heard):
                    print(f"  {sentence} → {heard}")
        del stt
    gap = result["int8_float16"] - result["float16"]
    print(f"차이 {gap:+.2f}%p — " + ("float16을 권한다" if gap > 2 else "int8_float16을 그대로 쓴다"))


if __name__ == "__main__":
    main()

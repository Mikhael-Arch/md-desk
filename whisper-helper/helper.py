"""
MD Desk Whisper helper.

Drop WhatsApp voice notes (.opus, .ogg, .m4a, .mp3, .wav, .aac) into the `inbox` folder.
Each one is transcribed on this laptop with faster-whisper (free, offline after the first run),
sent to MD Desk's Voice notes inbox, and moved to `done`.

Settings: settings.txt (model, language, optional Ollama suggestions)
Secrets:  .env (MD_DESK_URL and INBOX_API_KEY)

Run:  python helper.py           watch the inbox folder
      python helper.py --check   test the connection to MD Desk and exit
      python helper.py --once    process what's in the inbox now, then exit
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import ssl
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime
from pathlib import Path

# Use plain HTTPS for the one-time model download. The newer "xet" downloader was seen to hang on this Mac.
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")

HERE = Path(__file__).resolve().parent
INBOX = HERE / "inbox"
DONE = HERE / "done"
FAILED = HERE / "failed"
AUDIO = {".opus", ".ogg", ".oga", ".m4a", ".mp3", ".wav", ".aac", ".mp4", ".webm", ".amr"}


def say(msg: str) -> None:
    print(f"[{datetime.now():%H:%M:%S}] {msg}", flush=True)


def read_keyvals(path: Path) -> dict[str, str]:
    out: dict[str, str] = {}
    if not path.exists():
        return out
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        out[k.strip()] = v.strip().strip('"').strip("'")
    return out


ENV = read_keyvals(HERE / ".env")
SETTINGS = read_keyvals(HERE / "settings.txt")

URL = ENV.get("MD_DESK_URL", "").rstrip("/")
KEY = ENV.get("INBOX_API_KEY", "")
MODEL = os.environ.get("WHISPER_MODEL") or SETTINGS.get("MODEL", "small") or "small"  # env override for testing
LANGUAGE = SETTINGS.get("LANGUAGE", "en").strip() or None
if LANGUAGE and LANGUAGE.lower() == "auto":
    LANGUAGE = None
OLLAMA_MODEL = SETTINGS.get("OLLAMA_MODEL", "").strip()
OLLAMA_URL = SETTINGS.get("OLLAMA_URL", "http://localhost:11434").rstrip("/")
_template = HERE / "suggestion_template.txt"
SUGGESTION_TEMPLATE = _template.read_text(encoding="utf-8") if _template.exists() else "List the things to act on in this note as JSON.\n\n{transcript}"
try:
    POLL_SECONDS = max(2, int(SETTINGS.get("CHECK_EVERY_SECONDS", "5") or 5))
except ValueError:
    POLL_SECONDS = 5  # a typo in settings.txt shouldn't stop the helper


def ssl_context() -> ssl.SSLContext:
    try:
        import certifi  # installed alongside faster-whisper

        return ssl.create_default_context(cafile=certifi.where())
    except Exception:
        return ssl.create_default_context()


def post_json(url: str, payload: dict, headers: dict | None = None, timeout: int = 60) -> dict:
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(url, data=data, method="POST")
    req.add_header("Content-Type", "application/json")
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    ctx = ssl_context() if url.startswith("https") else None
    with urllib.request.urlopen(req, timeout=timeout, context=ctx) as res:
        return json.loads(res.read().decode("utf-8") or "{}")


def send_to_md_desk(payload: dict) -> dict:
    return post_json(f"{URL}/api/voice-notes", payload, {"Authorization": f"Bearer {KEY}"})


def file_key(path: Path) -> str:
    """Same audio file = same key, so MD Desk never saves it twice (e.g. a retry after a lost reply)."""
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return "whisper:" + h.hexdigest()[:40]


def glossary_file() -> Path | None:
    """Your own glossary.txt (kept on this laptop), or the example that ships with the helper."""
    for name in ("glossary.txt", "glossary.example.txt"):
        if (HERE / name).exists():
            return HERE / name
    return None


def glossary_hint() -> str:
    """Spelling hint for the speech model: the names it should expect, from the glossary. No training needed."""
    path = glossary_file()
    if path is None:
        return ""
    words = []
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        line = line.strip()
        if line and not line.startswith("#"):
            words.append(line)
    if not words:
        return ""
    org = ENV.get("ORG_NAME", "").strip()
    text = f"Voice note for the MD{f' of {org}' if org else ''}. Names: " + ", ".join(words) + "."
    return text[:800]  # the speech model only uses the last ~224 tokens of the hint


def check_config() -> bool:
    ok = True
    if not URL.startswith("http"):
        say("❌ MD_DESK_URL is missing in .env (for example https://your-app.vercel.app)")
        ok = False
    if len(KEY) < 16:
        say("❌ INBOX_API_KEY is missing in .env (copy it from MD Desk's .env.local / Vercel)")
        ok = False
    return ok


def check_connection() -> str:
    """'ok', 'config' (fix .env and restart), or 'offline' (keep running and retry later)."""
    if not check_config():
        return "config"
    try:
        res = send_to_md_desk({"ping": True})
        if res.get("ok"):
            say(f"✅ Connected to MD Desk at {URL}")
            return "ok"
        say(f"❌ Unexpected reply: {res}")
        return "offline"
    except urllib.error.HTTPError as e:
        if e.code == 401:
            say("❌ MD Desk refused the key. INBOX_API_KEY in .env must match the one in Vercel.")
            return "config"
        say(f"⚠️ MD Desk replied with error {e.code}")
    except Exception as e:  # noqa: BLE001
        say(f"⚠️ Can't reach {URL} right now: {e}")
    return "offline"


def suggest_items(transcript: str) -> list[dict] | None:
    """Optional: ask a small local Ollama model to suggest items. Off unless OLLAMA_MODEL is set.
    The instructions sent to the model are in suggestion_template.txt ({transcript} is replaced by the note)."""
    if not OLLAMA_MODEL:
        return None
    instructions = SUGGESTION_TEMPLATE.replace("{transcript}", transcript)
    try:
        res = post_json(
            f"{OLLAMA_URL}/api/generate",
            # "prompt" is the name of the field in Ollama's API.
            {"model": OLLAMA_MODEL, "prompt": instructions, "format": "json", "stream": False, "options": {"temperature": 0.1}},
            timeout=300,
        )
        parsed = json.loads(res.get("response", "{}"))
        items = parsed.get("items", parsed if isinstance(parsed, list) else [])
        return [i for i in items if isinstance(i, dict) and i.get("title")][:8] or None
    except Exception as e:  # noqa: BLE001
        say(f"   (Suggestions skipped: Ollama didn't answer: {e})")
        return None


def move(path: Path, folder: Path) -> Path:
    folder.mkdir(exist_ok=True)
    target = folder / path.name
    if target.exists():
        target = folder / f"{path.stem}-{datetime.now():%Y%m%d-%H%M%S}{path.suffix}"
    shutil.move(str(path), str(target))
    return target


class Transcriber:
    def __init__(self) -> None:
        self.model = None
        self.hint = glossary_hint()
        self.pending: dict[str, dict] = {}  # transcripts waiting to be sent (e.g. no internet)

    def load(self) -> None:
        if self.model is not None:
            return
        from faster_whisper import WhisperModel

        say(f"Loading the '{MODEL}' speech model (the first time, this downloads it, so please be patient)…")
        self.model = WhisperModel(MODEL, device="cpu", compute_type="int8")
        say("Model ready.")

    def transcribe(self, path: Path) -> dict:
        self.load()
        started = time.time()
        segments, info = self.model.transcribe(
            str(path),
            language=LANGUAGE,
            initial_prompt=self.hint or None,  # faster-whisper's name for the spelling hint
            vad_filter=True,  # skips silence, faster and fewer made-up words
            beam_size=5,
        )
        text = " ".join(s.text.strip() for s in segments).strip()
        took = time.time() - started
        say(f"   Transcribed {info.duration:.0f}s of audio in {took:.0f}s")
        return {"transcript": text, "duration_seconds": round(info.duration)}

    def process(self, path: Path) -> None:
        key = str(path)
        if key not in self.pending:
            say(f"🎙  {path.name}")
            try:
                result = self.transcribe(path)
            except Exception as e:  # noqa: BLE001
                say(f"   ❌ Couldn't transcribe it ({e}). Moved to the 'failed' folder.")
                move(path, FAILED)
                return
            if not result["transcript"]:
                say("   ❌ No speech found. Moved to the 'failed' folder.")
                move(path, FAILED)
                return
            stamp = datetime.fromtimestamp(path.stat().st_mtime).strftime("%a %d %b, %H:%M")
            result["label"] = f"{path.stem} ({stamp})"
            result["filename"] = path.name
            result["client_key"] = file_key(path)
            suggestions = suggest_items(result["transcript"])
            if suggestions:
                result["suggestions"] = suggestions
                say(f"   {len(suggestions)} suggested item(s) added")
            self.pending[key] = result
        try:
            send_to_md_desk(self.pending[key])
        except urllib.error.HTTPError as e:
            if 400 <= e.code < 500 and e.code not in (401, 408, 429):
                # MD Desk will never accept this one as it is: keep the text and stop retrying.
                result = self.pending.pop(key)
                failed = move(path, FAILED)
                Path(str(failed) + ".txt").write_text(result["transcript"], encoding="utf-8")
                say(f"   ❌ MD Desk refused this note (error {e.code}). The text is saved next to it in 'failed'.")
                return
            say(f"   ⚠️ MD Desk said error {e.code}. Will try again." + (" (Check INBOX_API_KEY.)" if e.code == 401 else ""))
            return
        except Exception as e:  # noqa: BLE001
            say(f"   ⚠️ Couldn't reach MD Desk ({e}). Will try again shortly.")
            return
        result = self.pending.pop(key)
        done_path = move(path, DONE)
        # Keep a copy of the text next to the audio, just in case.
        Path(str(done_path) + ".txt").write_text(result["transcript"], encoding="utf-8")
        say("   ✅ Sent to MD Desk's Voice notes inbox. Moved to 'done'.")


def ready_files(sizes: dict[str, int]) -> list[Path]:
    """Files in the inbox whose size has stopped changing (so we don't read a half-copied file)."""
    out = []
    found = []
    for p in INBOX.iterdir():
        try:
            if p.is_file() and not p.name.startswith(".") and p.suffix.lower() in AUDIO:
                found.append((p.stat().st_mtime, p))
        except OSError:
            continue  # moved or deleted while we looked
    for _, p in sorted(found, key=lambda x: x[0]):
        try:
            size = p.stat().st_size
        except OSError:
            continue
        if sizes.get(str(p)) == size and size > 0:
            out.append(p)
        sizes[str(p)] = size
    return out


def main() -> int:
    INBOX.mkdir(exist_ok=True)
    DONE.mkdir(exist_ok=True)
    FAILED.mkdir(exist_ok=True)

    if "--check" in sys.argv:
        return 0 if check_connection() == "ok" else 1

    say("MD Desk Whisper helper")
    say(f"Model: {MODEL} · Language: {LANGUAGE or 'auto-detect'} · Suggestions: {'Ollama ' + OLLAMA_MODEL if OLLAMA_MODEL else 'off'}")
    status = check_connection()
    if status == "config":
        say("Fix the problem above in whisper-helper/.env, then start again.")
        return 1
    if status == "offline":
        say("No connection yet. I'll keep watching and send notes when the internet is back.")

    t = Transcriber()
    sizes: dict[str, int] = {}
    once = "--once" in sys.argv
    say(f"Watching {INBOX}. Drop voice notes in there. (Press Ctrl+C to stop.)")
    try:
        while True:
            for f in ready_files(sizes):
                try:
                    t.process(f)
                except Exception as e:  # noqa: BLE001  (one bad file must never stop the helper)
                    say(f"   ❌ Problem with {f.name}: {e}. Will try again.")
            if once and not any(p.is_file() and p.suffix.lower() in AUDIO for p in INBOX.iterdir()):
                return 0
            if once and t.pending:
                say("Some notes couldn't be sent yet; they're still in the inbox.")
                return 1
            time.sleep(1.5 if once else POLL_SECONDS)
    except KeyboardInterrupt:
        say("Stopped.")
        return 0


if __name__ == "__main__":
    sys.exit(main())

"""Robustness tests for the Whisper helper (no audio model needed). Run: python3 -m unittest discover whisper-helper/tests"""

import io
import sys
import tempfile
import unittest
import urllib.error
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import helper  # noqa: E402


class HelperTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        for name in ("INBOX", "DONE", "FAILED"):
            (self.tmp / name.lower()).mkdir()
            setattr(helper, name, self.tmp / name.lower())

    def note(self, name="a.opus", data=b"fake audio"):
        p = helper.INBOX / name
        p.write_bytes(data)
        return p

    def test_same_file_same_key_different_file_different_key(self):
        a = self.note("a.opus", b"one")
        b = self.note("b.opus", b"one")
        c = self.note("c.opus", b"two")
        self.assertEqual(helper.file_key(a), helper.file_key(b))
        self.assertNotEqual(helper.file_key(a), helper.file_key(c))
        self.assertRegex(helper.file_key(a), r"^whisper:[0-9a-f]{40}$")

    def test_waits_until_a_file_stops_growing_and_ignores_others(self):
        self.note("a.opus")
        (helper.INBOX / "notes.txt").write_text("x")
        (helper.INBOX / ".hidden.opus").write_bytes(b"x")
        (helper.INBOX / "empty.ogg").write_bytes(b"")
        sizes = {}
        self.assertEqual(helper.ready_files(sizes), [])  # first look: size not stable yet
        self.assertEqual([p.name for p in helper.ready_files(sizes)], ["a.opus"])

    def test_a_file_vanishing_mid_scan_is_fine(self):
        p = self.note()
        real_stat = Path.stat

        def flaky(self_, *a, **k):
            if self_ == p:
                raise FileNotFoundError
            return real_stat(self_, *a, **k)

        with mock.patch.object(Path, "stat", flaky):
            self.assertEqual(helper.ready_files({}), [])

    def run_process(self, send_effect):
        p = self.note()
        t = helper.Transcriber()
        with mock.patch.object(t, "transcribe", return_value={"transcript": "Hello Sir", "duration_seconds": 3}), mock.patch.object(
            helper, "send_to_md_desk", side_effect=send_effect
        ) as send, mock.patch.object(helper, "suggest_items", return_value=None), mock.patch("sys.stdout", new=io.StringIO()):
            t.process(p)
        return t, send

    def test_sent_note_moves_to_done_with_text_copy(self):
        t, send = self.run_process([{"ok": True}])
        self.assertTrue((helper.DONE / "a.opus").exists())
        self.assertEqual((helper.DONE / "a.opus.txt").read_text(), "Hello Sir")
        self.assertTrue(send.call_args[0][0]["client_key"].startswith("whisper:"))
        self.assertEqual(t.pending, {})

    def test_no_internet_keeps_it_for_later(self):
        t, _ = self.run_process(urllib.error.URLError("offline"))
        self.assertTrue((helper.INBOX / "a.opus").exists())
        self.assertEqual(len(t.pending), 1)

    def test_a_refused_note_goes_to_failed_with_its_text(self):
        err = urllib.error.HTTPError("u", 400, "bad", {}, None)
        t, _ = self.run_process(err)
        self.assertTrue((helper.FAILED / "a.opus").exists())
        self.assertEqual((helper.FAILED / "a.opus.txt").read_text(), "Hello Sir")
        self.assertEqual(t.pending, {})

    def test_wrong_key_keeps_retrying(self):
        t, _ = self.run_process(urllib.error.HTTPError("u", 401, "no", {}, None))
        self.assertTrue((helper.INBOX / "a.opus").exists())
        self.assertEqual(len(t.pending), 1)

    def test_unreadable_audio_goes_to_failed(self):
        p = self.note()
        t = helper.Transcriber()
        with mock.patch.object(t, "transcribe", side_effect=RuntimeError("bad audio")), mock.patch("sys.stdout", new=io.StringIO()):
            t.process(p)
        self.assertTrue((helper.FAILED / "a.opus").exists())

    def test_bad_settings_file_does_not_crash(self):
        f = self.tmp / "s.txt"
        f.write_bytes(b"MODEL=small\n\xff\xfe junk\nLANGUAGE=en\n")
        self.assertEqual(helper.read_keyvals(f)["LANGUAGE"], "en")

    def test_glossary_falls_back_to_the_example_and_uses_the_org_name(self):
        with mock.patch.object(helper, "HERE", self.tmp), mock.patch.dict(helper.ENV, {"ORG_NAME": ""}, clear=True):
            self.assertEqual(helper.glossary_hint(), "")
            (self.tmp / "glossary.example.txt").write_text("# comment\nCentral branch\n", encoding="utf-8")
            self.assertEqual(helper.glossary_hint(), "Voice note for the MD. Names: Central branch.")
            (self.tmp / "glossary.txt").write_text("Harbour branch\n", encoding="utf-8")
            helper.ENV["ORG_NAME"] = "Northwind Foods"
            self.assertEqual(helper.glossary_hint(), "Voice note for the MD of Northwind Foods. Names: Harbour branch.")


if __name__ == "__main__":
    unittest.main()

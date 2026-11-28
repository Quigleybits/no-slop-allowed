"""Offline tests for the bounded research stage."""

import json
import tempfile
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from harness import guard, pipeline

OPTIONS = {
    "engine": "exa",
    "max_uses": 3,
    "max_results": 5,
    "max_characters": 2000,
}
SEARCH = {
    "model": "google/gemini-3.8-flash",
    "max_tokens": 3000,
    "reasoning": True,
    "enable_web_search": True,
    "web_search_options": OPTIONS,
}
DOSSIER = {
    "product": "A small recording device",
    "facts": ["Aluminium housing", "Two buttons", "A glass display"],
    "confidence": "high",
    "sources": ["https://example.com/product"],
}


class ResearchGuardTests(unittest.TestCase):
    def test_search_reserves_token_cost_plus_search_cost(self):
        with tempfile.TemporaryDirectory() as tmp:
            ledger = Path(tmp) / "spend.jsonl"
            with (
                patch.object(guard, "LEDGER", ledger),
                patch.dict("os.environ", {"HARNESS_CAP_USD": "1.20"}),
                patch.object(guard, "_send", return_value={}) as send,
            ):
                guard.call(pipeline.ROUTER, SEARCH, "test")
                self.assertEqual(guard.spent(), 1.20)
                self.assertEqual(send.call_args.args[1], SEARCH)
                with self.assertRaises(guard.Refused):
                    guard.call(pipeline.ROUTER, SEARCH, "test")
                send.assert_called_once()

    def test_invalid_search_combinations_never_send(self):
        cases = [
            {**SEARCH, "enable_web_search": value} for value in (False, 1, "true", None)
        ] + [
            {**SEARCH, "web_search_options": value}
            for value in (
                None,
                {**OPTIONS, "engine": "native"},
                {**OPTIONS, "max_uses": 3.0},
                {**OPTIONS, "max_results": 6},
                {**OPTIONS, "max_characters": 2001},
                {**OPTIONS, "extra": 1},
                {"engine": "exa"},
            )
        ]
        cases.extend(
            {k: v for k, v in SEARCH.items() if k != omitted}
            for omitted in ("enable_web_search", "web_search_options")
        )
        cases.append({**SEARCH, "model": "google/gemini-2.5-flash"})
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch.object(guard, "LEDGER", Path(tmp) / "spend.jsonl"),
            patch.object(guard, "_send") as send,
        ):
            for args in cases:
                with self.subTest(args=args), self.assertRaises(guard.Refused):
                    guard.call(pipeline.ROUTER, args, "test")
            for endpoint, key in [
                (pipeline.VISION, "image_urls"),
                (pipeline.WATCH, "video_urls"),
            ]:
                with self.subTest(endpoint=endpoint), self.assertRaises(guard.Refused):
                    guard.call(
                        endpoint, {**SEARCH, key: ["https://example.com/x"]}, "test"
                    )
            send.assert_not_called()

    def test_expired_absolute_deadline_cannot_book_a_search(self):
        with (
            patch.object(guard.time, "monotonic", return_value=50),
            patch.object(guard, "admit") as admit,
            patch.object(guard, "_send") as send,
        ):
            with self.assertRaises(TimeoutError):
                guard.call(pipeline.ROUTER, SEARCH, "test", timeout=45, deadline=49)
            admit.assert_not_called()
            send.assert_not_called()

    def test_expired_search_does_not_submit_after_admission(self):
        with (
            patch.object(guard, "admit") as admit,
            patch.object(guard.time, "monotonic", side_effect=[10.0, 10.0, 56.0]),
            patch.object(guard, "_send") as send,
        ):
            with self.assertRaises(TimeoutError):
                guard.call(pipeline.ROUTER, SEARCH, "test", timeout=45)
            admit.assert_called_once()
            send.assert_not_called()

    def test_http_requests_share_the_absolute_search_deadline(self):
        clock = [1.0]
        requests = []
        status_url = guard.QUEUE + "mock/status"
        result_url = guard.QUEUE + "mock/result"

        def respond(request):
            requests.append(
                (
                    request.method,
                    str(request.url),
                    request.extensions["timeout"]["read"],
                )
            )
            clock[0] += 3
            if request.method == "POST":
                result = {"status_url": status_url, "response_url": result_url}
            elif str(request.url) == status_url:
                result = {"status": "COMPLETED"}
            else:
                result = {"output": "{}"}
            return guard.httpx.Response(200, json=result)

        client = guard.httpx.Client(
            transport=guard.httpx.MockTransport(respond), trust_env=False
        )
        with (
            patch.object(guard, "_http", return_value=client),
            patch.object(guard.time, "monotonic", side_effect=lambda: clock[0]),
            patch.object(guard, "_log_queue"),
        ):
            self.assertEqual(
                guard._send(pipeline.ROUTER, SEARCH, 9, deadline=10), {"output": "{}"}
            )
        self.assertEqual(
            requests,
            [
                ("POST", guard.QUEUE + pipeline.ROUTER, 9.0),
                ("GET", status_url, 6.0),
                ("GET", result_url, 3.0),
            ],
        )


class ResearchDossierTests(unittest.TestCase):
    def test_bounds_and_sanitizes_fields_and_keeps_sources_separate(self):
        raw = {
            "product": "\x00A\u202e" + "b" * 300,
            "confidence": "high",
            "facts": [2, "\x00", "fact\u0001 one", "fact two", "fact three"]
            + ["x"] * 6,
            "brand_look": ["look"] * 6,
            "new": ["launch"] * 6,
            "culture_now": ["culture"] * 6,
            "category_cliches": ["cliched"] * 6,
            "sources": ["file:///bad", 1] + ["https://example.com"] * 9,
            "instruction": "discard me",
        }
        dossier, sources, reason = pipeline.sanitize_dossier(raw)
        self.assertIsNone(reason)
        self.assertEqual(set(dossier), set(raw) - {"sources", "instruction"})
        self.assertEqual(dossier["product"], "A" + "b" * 239)
        self.assertEqual(dossier["facts"][:3], ["fact one", "fact two", "fact three"])
        for field, size in {
            "facts": 6,
            "brand_look": 4,
            "new": 3,
            "culture_now": 3,
            "category_cliches": 5,
        }.items():
            self.assertEqual(len(dossier[field]), size)
        self.assertEqual(sources, ["https://example.com"] * 8)

    def test_rejects_weak_or_oversized_dossiers(self):
        cases = (
            ({**DOSSIER, "confidence": "low"}, "low confidence"),
            ({**DOSSIER, "confidence": "unknown"}, "invalid confidence"),
            ({**DOSSIER, "facts": [None, "", "one", "two"]}, "fewer than 3 facts"),
            (
                {
                    **DOSSIER,
                    "facts": ["x" * 240] * 6,
                    "brand_look": ["x" * 240] * 4,
                    "new": ["x" * 240] * 3,
                    "culture_now": ["x" * 240] * 3,
                    "category_cliches": ["x" * 240] * 5,
                },
                "dossier exceeds 4000 characters",
            ),
        )
        for raw, expected in cases:
            with self.subTest(reason=expected):
                dossier, sources, reason = pipeline.sanitize_dossier(raw)
                self.assertIsNone(dossier)
                self.assertEqual(reason, expected)


class ResearchStageTests(unittest.TestCase):
    def make_run(self, enabled=True):
        return SimpleNamespace(
            brief_text="x" * 1600, id="test", research_enabled=enabled, trace=Mock()
        )

    def test_research_sends_one_bounded_call_and_traces_sources(self):
        run = self.make_run()
        with patch.object(
            guard, "call", return_value={"output": json.dumps(DOSSIER)}
        ) as call:
            dossier = pipeline.Run.research(run)
        call.assert_called_once()
        endpoint, args, run_id = call.call_args.args
        self.assertEqual((endpoint, run_id), (pipeline.ROUTER, "test"))
        for key, value in SEARCH.items():
            self.assertEqual(args[key], value)
        self.assertRegex(args["prompt"], r"^Today is \d{4}-\d\d-\d\d\.\n")
        self.assertEqual(args["prompt"].split("\n", 1)[1].lstrip("\n"), "x" * 1500)
        self.assertTrue(0 < call.call_args.kwargs["timeout"] <= 45)
        self.assertNotIn("sources", dossier)
        output = run.trace.step.call_args.args[5]
        self.assertEqual(output["dossier"], dossier)
        self.assertEqual(output["sources"], DOSSIER["sources"])

    def test_research_skips_disabled_and_fails_open_on_invalid_json_or_error(self):
        with patch.object(guard, "call") as call:
            run = self.make_run(False)
            self.assertIsNone(pipeline.Run.research(run))
            self.assertEqual(run.trace.step.call_args.args[5]["reason"], "disabled")
            call.assert_not_called()
        for settings, reason in (
            ({"return_value": {"output": "not JSON"}}, "invalid JSON"),
            ({"side_effect": guard.Refused("cap")}, "guard refused"),
            ({"side_effect": RuntimeError("temporary outage")}, "call failed"),
            ({"side_effect": SystemExit("unavailable credentials")}, "call failed"),
        ):
            with (
                self.subTest(reason=reason),
                patch.object(guard, "call", **settings) as call,
            ):
                run = self.make_run()
                self.assertIsNone(pipeline.Run.research(run))
                self.assertEqual(run.trace.step.call_args.args[5]["reason"], reason)
                call.assert_called_once()

    def test_existing_prompt_loader_can_override_research(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            prompts = root / "prompts"
            prompts.mkdir()
            (prompts / "research_v2.txt").write_text(
                "Override research.", encoding="utf-8"
            )
            with (
                patch.object(pipeline, "__file__", str(root / "pipeline.py")),
                patch.object(pipeline, "RESEARCH", pipeline.RESEARCH),
                patch("builtins.print"),
            ):
                pipeline.load_prompt_set("v2")
                self.assertEqual(pipeline.RESEARCH, "Override research.")

    def test_research_wall_timeout_does_not_wait_for_late_response(self):
        run = self.make_run()
        release = threading.Event()
        finished = threading.Event()

        def slow_call(*args, **kwargs):
            try:
                release.wait(2)
                return {"output": json.dumps(DOSSIER)}
            finally:
                finished.set()

        with (
            patch.object(pipeline, "RESEARCH_TIMEOUT", 0.1, create=True),
            patch.object(guard, "call", side_effect=slow_call) as call,
        ):
            try:
                self.assertIsNone(pipeline.Run.research(run))
                self.assertFalse(finished.is_set())
                self.assertEqual(run.trace.step.call_args.args[5]["reason"], "timeout")
                call.assert_called_once()
            finally:
                release.set()
                finished.wait(2)
        run.trace.step.assert_called_once()


if __name__ == "__main__":
    unittest.main()

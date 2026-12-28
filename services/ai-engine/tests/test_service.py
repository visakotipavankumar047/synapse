import json
import os
import tempfile
import unittest
from decimal import Decimal
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient
from openai import AsyncOpenAI

from connectors import Settings
from main import create_app


class ServiceTests(unittest.TestCase):
    def test_settings_load_shared_file_then_local_and_process_overrides(self):
        with tempfile.TemporaryDirectory() as temporary:
            shared = Path(temporary)
            local = shared / "ai-engine"
            local.mkdir()
            (shared / ".env").write_text(
                "OPENAI_API_KEY=synthetic-shared-key\n"
                "OPENAI_EMBEDDING_MODEL=text-embedding-3-small\n"
                "SYNAPSE_AI_BUDGET_USD=0.25\n"
            )
            with patch("connectors.__file__", str(local / "connectors.py")), patch.dict(
                os.environ, {}, clear=True,
            ):
                self.assertEqual(Settings.from_env().api_key, "synthetic-shared-key")
                (local / ".env").write_text("OPENAI_API_KEY=synthetic-local-key\n")
                self.assertEqual(Settings.from_env().api_key, "synthetic-local-key")
                with patch.dict(os.environ, {"OPENAI_API_KEY": "synthetic-shell-key"}):
                    settings = Settings.from_env()
                    self.assertEqual(settings.api_key, "synthetic-shell-key")
                    self.assertEqual(settings.budget_usd, Decimal("0.25"))
                    self.assertNotIn("synthetic-shell-key", repr(settings))

    def open_app(self, *, mock=None, settings=None):
        client = AsyncOpenAI(
            api_key="synthetic-key",
            http_client=httpx.AsyncClient(transport=httpx.MockTransport(mock)),
            max_retries=0,
        ) if mock else None
        return self.enterContext(TestClient(create_app(settings or Settings(), client)))

    def test_local_health_search_and_evaluation_without_key(self):
        app = self.open_app()
        self.assertEqual(app.get("/health").json(), {"service": "synapse-ai-engine", "status": "running"})
        response = app.post("/search", json={
            "query": "sqlite WAL",
            "documents": [
                {"id": "delivery", "text": "Delivery retries"},
                {"id": "storage", "title": "SQLite", "text": "Durable writes with WAL"},
            ],
        })
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual([hit["id"] for hit in response.json()["hits"]], ["storage"])
        no_match = app.post("/search", json={
            "query": "unmatched", "documents": [{"id": "one", "text": "SQLite"}],
        })
        self.assertEqual(no_match.json()["hits"], [])

        metrics = app.post("/evaluation", json={
            "k": 2,
            "cases": [
                {"expected_ids": ["storage", "delivery"], "ranked_ids": ["other", "storage", "delivery"]},
                {"expected_ids": ["missing"], "ranked_ids": []},
            ],
        })
        self.assertEqual(metrics.json(), {
            "k": 2, "case_count": 2, "precision_at_k": 0.25, "recall_at_k": 0.25,
            "hit_rate_at_k": 0.5, "mrr_at_k": 0.25,
        })
        self.assertEqual(app.post("/embeddings", json={"texts": ["SQLite"]}).status_code, 503)

    def test_validation_does_not_echo_input(self):
        app = self.open_app()
        response = app.post("/search", json={
            "query": {"private": "synthetic-secret-payload"},
            "documents": [{"id": "one", "text": "SQLite"}],
        })
        self.assertEqual(response.status_code, 422)
        self.assertNotIn("synthetic-secret-payload", response.text)

    def test_extraction_redacts_secrets_and_maps_evidence_ids(self):
        observed = []
        decision = {"title": "Use SQLite", "rationale": "Fewer services", "alternatives": [], "message_numbers": [1]}

        def mock(request):
            self.assertEqual(request.url.path, "/v1/responses")
            payload = json.loads(request.content)
            observed.append(payload)
            result = {"summary": "Chose local storage.", "decisions": [decision]}
            return httpx.Response(200, json={
                "id": "resp_synthetic", "object": "response", "created_at": 0,
                "status": "completed", "model": "gpt-6.1-terra",
                "output": [{"id": "msg_synthetic", "type": "message", "role": "assistant", "status": "completed",
                            "content": [{"type": "output_text", "text": json.dumps(result), "annotations": []}]}],
            })

        app = self.open_app(mock=mock)
        body = {"session_id": "session-a", "messages": [
            {"id": "msg-a", "role": "user", "content": "Use SQLite. OPENAI_API_KEY=sk-testExample123456"},
        ]}
        response = app.post("/extraction", json=body)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["decisions"][0]["evidence_message_ids"], ["msg-a"])
        self.assertFalse(observed[0]["store"])
        self.assertIn("[REDACTED]", observed[0]["input"])
        self.assertNotIn("sk-testExample123456", observed[0]["input"])
        decision["message_numbers"] = [2]
        self.assertEqual(app.post("/extraction", json=body).status_code, 502)

    def test_index_and_hybrid_search_reuse_embeddings(self):
        batches = []

        def mock(request):
            self.assertEqual(request.url.path, "/v1/embeddings")
            texts = json.loads(request.content)["input"]
            batches.append(texts)
            return httpx.Response(200, json={
                "object": "list", "model": "text-embedding-3-small",
                "data": [
                    {"object": "embedding", "index": index, "embedding": [1, 0] if "storage" in text else [0, 1]}
                    for index, text in reversed(list(enumerate(texts)))
                ],
                "usage": {"prompt_tokens": 1, "total_tokens": 1},
            })

        app = self.open_app(mock=mock)
        vectors = app.post("/embeddings", json={"texts": ["storage", "visual layout"]})
        self.assertEqual(vectors.status_code, 200, vectors.text)
        self.assertEqual([item["values"] for item in vectors.json()["embeddings"]], [[1.0, 0.0], [0.0, 1.0]])

        result = app.post("/index", json={"documents": [
            {"id": "architecture", "text": "storage " * 250},
            {"id": "design", "text": "visual layout"},
        ]})
        self.assertEqual(result.status_code, 200, result.text)
        documents = result.json()["documents"]
        self.assertGreater(len([item for item in documents if item["source_id"] == "architecture"]), 1)
        search = app.post("/search", json={
            "query": "storage", "mode": "hybrid", "documents": documents, "limit": 1,
        })
        self.assertEqual(search.status_code, 200, search.text)
        self.assertEqual(search.json()["hits"][0]["source_id"], "architecture")
        self.assertEqual(batches[-1], ["storage"])

        documents[0]["embedding"]["model"] = "other-model"
        mismatch = app.post("/search", json={"query": "storage", "mode": "semantic", "documents": documents})
        self.assertEqual(mismatch.status_code, 422)
        self.assertEqual(len(batches), 3)

    def test_budget_rejects_request_before_provider_call(self):
        def mock(_request):
            self.fail("A request exceeding the budget should never reach OpenAI.")

        app = self.open_app(mock=mock, settings=Settings(budget_usd=Decimal("0")))
        self.assertEqual(app.post("/embeddings", json={"texts": ["storage"]}).status_code, 429)

    def test_provider_errors_do_not_disclose_payloads(self):
        app = self.open_app(mock=lambda _request: httpx.Response(
            429, json={"error": {"message": "synthetic-private-provider-detail"}},
        ))
        result = app.post("/embeddings", json={"texts": ["storage"]})
        self.assertEqual(result.status_code, 429)
        self.assertNotIn("synthetic-private-provider-detail", result.text)


if __name__ == "__main__":
    unittest.main()

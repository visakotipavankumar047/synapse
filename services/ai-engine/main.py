"""FastAPI startup, HTTP routes, and error responses."""

from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from openai import AsyncOpenAI

from connectors import OpenAIConnector, ServiceError, Settings
from functions import evaluate_rankings, extract_decisions, index_documents, redact, search_documents
from models import (
    EmbeddingRequest,
    EmbeddingResult,
    EvaluationRequest,
    EvaluationResult,
    ExtractionRequest,
    ExtractionResult,
    IndexRequest,
    IndexResult,
    SearchRequest,
    SearchResult,
)


def create_app(settings: Settings | None = None, client: AsyncOpenAI | None = None) -> FastAPI:
    @asynccontextmanager
    async def lifespan(app: FastAPI):
        config = settings or Settings.from_env()
        provider = client
        if provider is None and config.api_key:
            provider = AsyncOpenAI(
                api_key=config.api_key,
                base_url="https://api.openai.com/v1",
                timeout=45,
                max_retries=0,
            )
        app.state.connector = OpenAIConnector(config, provider)
        try:
            yield
        finally:
            if provider is not None and client is None:
                await provider.close()

    app = FastAPI(title="Synapse AI Engine", version="0.1.0", lifespan=lifespan)

    @app.exception_handler(ServiceError)
    async def service_error(_request: Request, error: ServiceError):
        return JSONResponse(status_code=error.status, content={"detail": str(error)})

    @app.exception_handler(RequestValidationError)
    async def invalid_request(_request: Request, error: RequestValidationError):
        return JSONResponse(status_code=422, content={"detail": [
            {"loc": issue["loc"], "msg": issue["msg"], "type": issue["type"]}
            for issue in error.errors()
        ]})

    @app.get("/health")
    def health():
        return {"service": "synapse-ai-engine", "status": "running"}

    @app.post("/extraction")
    async def extraction(body: ExtractionRequest, request: Request) -> ExtractionResult:
        """Summarize a session and extract evidence-linked engineering decisions."""
        return await extract_decisions(body, request.app.state.connector)

    @app.post("/embeddings")
    async def embeddings(body: EmbeddingRequest, request: Request) -> EmbeddingResult:
        """Embed a batch of text in input order."""
        vectors = await request.app.state.connector.embed([redact(text) for text in body.texts])
        return EmbeddingResult(embeddings=vectors)

    @app.post("/index")
    async def index(body: IndexRequest, request: Request) -> IndexResult:
        """Chunk and embed documents for the caller to store."""
        return await index_documents(body, request.app.state.connector)

    @app.post("/search")
    async def search(body: SearchRequest, request: Request) -> SearchResult:
        """Rank supplied documents using keyword, semantic, or hybrid search."""
        return await search_documents(body, request.app.state.connector)

    @app.post("/evaluation")
    def evaluation(body: EvaluationRequest) -> EvaluationResult:
        """Score ranked IDs against labeled relevant IDs."""
        return evaluate_rankings(body)

    return app


app = create_app()

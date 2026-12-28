# syntax=docker/dockerfile:1
FROM python:3.13-slim-bookworm
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
RUN groupadd --gid 10002 synapse \
    && useradd --uid 10002 --gid synapse --no-create-home synapse
COPY requirements.txt ./
RUN --mount=type=cache,target=/root/.cache/pip pip install --disable-pip-version-check -r requirements.txt
COPY main.py models.py connectors.py functions.py mcp_server.py ./
USER 10002:10002
EXPOSE 8000 8080
CMD ["sh", "-c", "exec uvicorn main:app --host 0.0.0.0 --port \"${PORT:-8000}\" --timeout-graceful-shutdown 10"]

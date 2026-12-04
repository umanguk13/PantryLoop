# syntax=docker/dockerfile:1
# AI Intelligence service. Build from the repository root or this directory:
#   docker build -f services/ai-intelligence-service/Dockerfile -t pantryloop/ai-intelligence-service:dev services/ai-intelligence-service
FROM python:3.13-slim
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    SERVICE_NAME=ai-intelligence-service \
    PORT=8000
WORKDIR /srv
COPY pyproject.toml ./
COPY app app
RUN pip install .
RUN useradd --system --no-create-home appuser
USER appuser
EXPOSE 8000
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD ["python", "-c", "import os,urllib.request;urllib.request.urlopen('http://127.0.0.1:'+os.environ['PORT']+'/health',timeout=2)"]
CMD ["python", "-m", "app.server"]
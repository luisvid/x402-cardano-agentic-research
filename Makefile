.PHONY: install build dev stop test lint clean demo-mock demo-agent-mock

install:
	pnpm install
	cd services/research-engine && uv sync --dev && uv pip install pytest pytest-asyncio ruff
	cd services/facilitator && uv sync --dev && uv pip install pytest pytest-asyncio httpx ruff

build:
	pnpm -r build

dev:
	@echo "Starting all services..."
	@(cd services/facilitator && uv run uvicorn src.server:app --host 0.0.0.0 --port 5051 --reload) & \
	(cd services/research-engine && uv run uvicorn src.server:app --host 0.0.0.0 --port 8100 --reload) & \
	(pnpm --filter provider-gateway dev) & \
	wait

stop:
	@echo "Stopping services on ports 5051, 8100, 8200..."
	@ss -tlnp 2>/dev/null | grep -E ':5051|:8100|:8200' | grep -oP 'pid=\K[0-9]+' | sort -u | xargs -r kill -9 && echo "Services stopped." || echo "No services running."

test:
	pnpm -r test
	cd services/research-engine && uv run python -m pytest
	cd services/facilitator && uv run python -m pytest

lint:
	pnpm -r lint
	cd services/research-engine && uv run ruff check src/ tests/
	cd services/facilitator && uv run ruff check src/ tests/

clean:
	rm -rf node_modules apps/*/node_modules apps/*/dist
	rm -rf services/research-engine/.venv
	rm -rf services/facilitator/.venv

# Demo: direct purchase against mock gateway (no API keys needed)
demo-mock:
	./scripts/demo-mock.sh

# Demo: LLM agent against mock gateway (requires GEIA_API_KEY)
demo-agent-mock:
	./scripts/demo-agent-mock.sh

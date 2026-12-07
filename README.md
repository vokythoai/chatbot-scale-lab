# Chatbot Scale Lab

> **Interactive 3D Visualizer (GitHub Pages):** https://vokythoai.github.io/chatbot-scale-lab/  
> Hands-on Kubernetes scaling lab for **AI Chatbots & Agentic Systems** — evolving from naive CPU HPA through **KEDA**, **HTTP SSE / Redis Streams**, **vLLM Prometheus metrics**, **Pause Pods**, **Production Guardrails**, and **3-Tier User Memory** (Valkey + Floci DynamoDB/S3 + PostgreSQL `pgvector`), paired with a **Babylon.js Obsidian Liquid Glass 3D Visualizer** supporting both browser simulation and live `kind` cluster telemetry.

---

## Evolutionary Architecture (Stages 01 – 05)

| Stage | Directory | Scaling & Production Pattern | Key Components |
| :---: | :--- | :--- | :--- |
| **01** | [`stages/01-naive-hpa`](stages/01-naive-hpa) | Reproduces the I/O-bound CPU HPA blind spot (low CPU, high tail latency & timeouts) | `chatbot-api`, `mock-vllm`, CPU HPA (`50%`) |
| **02** | [`stages/02-keda-http-scale-to-zero`](stages/02-keda-http-scale-to-zero) | Concurrency-driven autoscaling with scale-to-zero | KEDA HTTP Add-on (`HTTPScaledObject`) |
| **03** | [`stages/03-decoupled-queue-ws`](stages/03-decoupled-queue-ws) | Decoupled SSE/WebSocket streaming & queue-based worker scaling | `ws-gateway` (`min=2`, PDB), Redis Streams, `rag-worker` (KEDA Streams Scaler + heartbeat idempotency lock) |
| **04** | [`stages/04-vllm-prometheus-pause`](stages/04-vllm-prometheus-pause) | Inference queue/KV-cache scaling + node headroom pre-warming | KEDA Prometheus (`vllm:num_requests_waiting`, `kv_cache`) + Cron trigger + CPU Pause Pods (`PriorityClass: -10`) |
| **05** | [`stages/05-production-guardrails`](stages/05-production-guardrails) | Edge guardrails, cost protection, HTTP SSE streaming & 3-tier per-user memory/persona | HTTP SSE (`text/event-stream`), Token-bucket rate limiting, Semantic Cache, PII/Injection filter, Circuit Breaker, HMAC identity auth, Valkey + Floci (DynamoDB/S3) + PostgreSQL `pgvector`, AI SLO alerts |

### Local `kind` Benchmark Snapshot (`loadgen`, 48 peak users)

| Stage | Replicas Scaled | 200 OK (Cache Hits) | 400 Guardrail | 5xx / Timeout | P50 | P95 | P99 |
| :---: | :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| **01** | `chatbot-api` stuck `1/8` (`cpu: 1%/50%`) | 106 (0) | 0 | 104 | 10,714 ms | 11,149 ms | 11,232 ms |
| **02** | `chatbot-api` `0/0 → 8/8` *(32 users)* | 223 (0) | 0 | 0 | 4,676 ms | 6,213 ms | 6,867 ms |
| **03** | `ws-gateway` `2/2`, `rag-worker` `1 → 11/12` | 113 (0) | 0 | 0 | 14,220 ms | 15,425 ms | 15,664 ms |
| **04** | `mock-vllm` `1 → 6/6`, Pause Pods `2/2` | 550 (0) | 0 | 2 | 3,134 ms | 6,066 ms | 6,330 ms |
| **05** | `mock-vllm` `3/8` HA + PDB, `chatbot-api` `2/2` (HTTP SSE) | 6,087 (5,895) | 822 | 0 | 1 ms | 5 ms | 1,729 ms *(SSE TTFT P99: 777 ms)* |

---

## 1. Run the 3D Visualizer (No Kubernetes Required)

```bash
cd visualizer-3d
pnpm install
pnpm dev
```

Open `http://localhost:5180`:
- Press **`1` – `5`** to switch architecture stages.
- Click any 3D module or scroll to zoom (**Macro → Meso → Micro**).
- Press **`H`** (Clean mode) + **Export PNG** for 2× screenshots, or embed via `/?stage=5&clean=1`.

---

## 2. Run the Full Kubernetes Lab Locally (`kind` + Go + KEDA)

Prerequisites: `docker`, `kind`, `kubectl`, `helm`, `go` (1.26+).

```bash
# 1. Create local kind cluster (1 control-plane + 2 workers)
make cluster-up

# 2. Install Metrics Server + KEDA + KEDA HTTP Add-on
make install-keda

# 3. Build Go microservices and load images into kind
make build-images

# 4. Deploy shared infra (Valkey + Prometheus + Floci + PostgreSQL pgvector)
make infra

# 5. Run through stages 01 -> 05
make stage-1 && make load-test
make stage-2 && make load-test-stage-2
make stage-3 && make load-test
make stage-4 && make load-test
make stage-5 && make test-memory && make load-test-stage-5
```

### Enable **LIVE K8S Mode** in the 3D Visualizer

```bash
# Terminal 1: Start local telemetry bridge (127.0.0.1:8090)
make telemetry-bridge

# Terminal 2: Launch 3D visualizer and toggle LIVE K8S
make visualizer
```

---

## 3. Repository Layout

| Path | Description |
| :--- | :--- |
| `cmd/mock-vllm` | Mock vLLM server simulating continuous batching, KV-cache pressure, and Prometheus `/metrics` |
| `cmd/chatbot-api` | HTTP SSE (`text/event-stream`) & JSON chat + `/persona` API with guardrails, HMAC auth, and 3-tier memory |
| `cmd/ws-gateway` | Persistent SSE/WebSocket gateway backed by Redis Streams + Pub/Sub |
| `cmd/rag-worker` | Async Redis Streams worker with heartbeated idempotency locks and `XPendingExt`/`XClaim` recovery |
| `cmd/loadgen` | Concurrent ramp-up load generator reporting total latency, SSE TTFT percentiles, cache hits, 429s, and 400s |
| `cmd/telemetry-bridge` | Local HTTP/SSE bridge streaming live `kind` / Prometheus / Redis metrics to `visualizer-3d` |
| `internal/guardrails` | Token-bucket rate limiter, semantic cache, PII redactor, prompt-injection filter, idempotency |
| `internal/memory` | 3-tier memory manager (Valkey monotonic cache + Floci DynamoDB/S3 + PostgreSQL `pgvector`) |
| `stages/00..05` | Kubernetes & KEDA manifests for shared infra and each evolutionary stage |
| `visualizer-3d` | Babylon.js Obsidian Liquid Glass 3D architecture visualizer (see [`visualizer-3d/style.md`](visualizer-3d/style.md)) |

## License

MIT

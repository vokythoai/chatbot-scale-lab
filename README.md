<h1 align="center">Chatbot Scale Lab</h1>

<p align="center">
  <strong>Scale AI Chatbots on Kubernetes. Locally.</strong><br />
  Five evolutionary stages from naive CPU HPA to KEDA, HTTP SSE, vLLM GPU metrics, guardrails, and 3-tier memory.<br />
  No cloud GPU bill. No API keys. Runs end-to-end on <code>kind</code>, Go, and <a href="https://github.com/floci-io/floci">Floci</a>.
</p>

<p align="center">
  <a href="https://github.com/vokythoai/chatbot-scale-lab/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/vokythoai/chatbot-scale-lab/ci.yml?label=CI" alt="CI Status"></a>
  <a href="https://github.com/vokythoai/chatbot-scale-lab/actions/workflows/pages.yml"><img src="https://img.shields.io/github/actions/workflow/status/vokythoai/chatbot-scale-lab/pages.yml?label=3D%20Visualizer" alt="GitHub Pages Status"></a>
  <a href="https://go.dev/"><img src="https://img.shields.io/badge/Go-1.26-00ADD8?logo=go&logoColor=white" alt="Go 1.26"></a>
  <a href="https://keda.sh/"><img src="https://img.shields.io/badge/KEDA-2.21-326CE5?logo=kubernetes&logoColor=white" alt="KEDA 2.21"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="License: MIT"></a>
  <a href="https://github.com/vokythoai/chatbot-scale-lab/stargazers"><img src="https://img.shields.io/github/stars/vokythoai/chatbot-scale-lab?style=flat" alt="GitHub Stars"></a>
</p>

<p align="center">
  <a href="#quick-start">Quick Start</a> ·
  <a href="#evolutionary-stages">Stages</a> ·
  <a href="#benchmarks">Benchmarks</a> ·
  <a href="#stage-05-architecture">Architecture</a> ·
  <a href="#write-ups">Write-ups</a> ·
  <a href="#3d-visualizer">3D Visualizer</a> ·
  <a href="#repository-layout">Layout</a> ·
  <a href="https://vokythoai.github.io/chatbot-scale-lab/">Live Demo ↗</a>
</p>

<p align="center">
  <a href="https://vokythoai.github.io/chatbot-scale-lab/?stage=5">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/assets/preview-stage-05-dark.png" />
      <img src="docs/assets/preview-stage-05-light.png" alt="Chatbot Scale Lab Stage 05 system diagram: users stream over HTTP SSE to chatbot-api, jobs flow through a Redis Stream to KEDA-scaled rag-workers and mock-vLLM, with Valkey cache, pgvector memory, Floci archive and pause pods" width="880" />
    </picture>
  </a>
</p>

---

## What is Chatbot Scale Lab?

Standard Kubernetes CPU autoscaling breaks on AI chatbots. Because LLM backends spend almost their entire request lifetime waiting on upstream token streaming, CPU stays near 1% while worker pools saturate and users hit `504 Gateway Timeout`.

Chatbot Scale Lab reproduces that failure locally on `kind` and walks through five concrete architecture stages to fix it. Every stage ships runnable Go microservices, Kubernetes and KEDA manifests, a concurrent load generator (`cmd/loadgen`), and a Babylon.js 3D visualizer that runs either as a browser simulation or connected live to your local cluster.

## Write-ups

Each stage has an article on [vokythoai.dev](https://vokythoai.dev/) with the A/B benchmark behind it, measured with the harness in [`bench/`](bench):

1. [Part 1: Why CPU HPA fails for AI chatbots](https://vokythoai.dev/issues/chatbot-scale-01-cpu-hpa-blind-spot/) (Stage 01, `make bench-p1`)
2. [Part 2: KEDA HTTP Add-on and scale-to-zero](https://vokythoai.dev/issues/chatbot-scale-02-keda-http-scale-to-zero/) (Stage 02, `make bench-p2`)
3. [Part 3: Decoupling the streaming gateway with Redis Streams](https://vokythoai.dev/issues/chatbot-scale-03-decoupled-gateway-redis-streams/) (Stage 03, `make bench-p3`)
4. Part 4: Scaling vLLM on GPU metrics, Cron pre-warm and pause pods (coming next)
5. Part 5: Production SSE, guardrails and three-tier memory (coming next)

## Quick Start

### Option 1: Open the 3D Visualizer (no Kubernetes required)

Launch the hosted visualizer at [vokythoai.github.io/chatbot-scale-lab](https://vokythoai.github.io/chatbot-scale-lab/), or run it locally:

```bash
cd visualizer-3d
pnpm install
pnpm dev
```

Open `http://localhost:5180` and press `1` through `5` to switch stages.

### Option 2: Run the full Kubernetes lab on `kind`

Prerequisites: `docker`, `kind`, `kubectl`, `helm`, and `go` 1.26+.

```bash
# 1. Create a 3-node local kind cluster (1 control-plane + 2 workers)
make cluster-up

# 2. Install Metrics Server, KEDA 2.21, and KEDA HTTP Add-on 0.16
make install-keda

# 3. Build non-root Go images and load them into kind
make build-images

# 4. Deploy shared infra: Valkey, Prometheus, Floci (DynamoDB/S3), PostgreSQL pgvector
make infra
```

Run through Stages 01 to 05 and watch pods scale live (`kubectl -n chatbot-lab get hpa,scaledobject,pods -w`):

```bash
make stage-1 && make load-test
make stage-2 && make load-test
make stage-3 && make load-test
make stage-4 && make load-test
make stage-5 && make test-memory && make load-test-stage-5
```

<details>
<summary>Test Stage 05 HTTP SSE, HMAC Auth, and 3-Tier Memory</summary>

`make test-memory` runs an end-to-end verification against Stage 05:

1. Confirms unsigned `GET /persona` requests are rejected with HTTP `401`.
2. Upserts an HMAC-signed user persona into local DynamoDB via [Floci](https://github.com/floci-io/floci) (cached in Valkey).
3. Streams Turn 1 over HTTP SSE (`text/event-stream`), writes long-term facts to PostgreSQL `pgvector`, and archives the JSONL turn to Floci S3.
4. Streams Turn 2 and recalls the persisted memory from `pgvector`.
5. Queries Prometheus (`http://localhost:9090`) to verify `chatbot_s3_archives_total`.

</details>

<details>
<summary>Connect the 3D Visualizer to your live <code>kind</code> cluster</summary>

Start the local telemetry bridge and toggle **LIVE K8S** inside the visualizer:

```bash
# Terminal 1: stream Kubernetes, Prometheus, and Redis metrics on 127.0.0.1:8090
make telemetry-bridge

# Terminal 2: launch the 3D visualizer on http://localhost:5180
make visualizer
```

</details>

<details>
<summary>Clean up the local cluster</summary>

```bash
make cluster-down
```

</details>

## Evolutionary Stages

| Stage | Directory | Problem Solved | Key Components |
| :---: | :--- | :--- | :--- |
| **01** | [`stages/01-naive-hpa`](stages/01-naive-hpa) | Reproduces the I/O-bound CPU HPA blind spot | `chatbot-api`, `mock-vllm`, CPU HPA (`50%`) |
| **02** | [`stages/02-keda-http-scale-to-zero`](stages/02-keda-http-scale-to-zero) | Concurrency-based HTTP scaling with scale-to-zero | KEDA HTTP Add-on (`HTTPScaledObject`, Interceptor) |
| **03** | [`stages/03-decoupled-queue-ws`](stages/03-decoupled-queue-ws) | Separates persistent streaming edge from elastic workers | `ws-gateway` (`min=2`, PDB), Redis Streams, `rag-worker` (heartbeated Lua lock + `XPendingExt`/`XClaim`) |
| **04** | [`stages/04-vllm-prometheus-pause`](stages/04-vllm-prometheus-pause) | Scales inference on true LLM signals and cuts cold-start lag | KEDA Prometheus (`vllm_num_requests_waiting`, `Value`-mode `vllm_kv_cache_usage_perc`), Cron pre-warm, CPU Pause Pods (`PriorityClass: -10`) |
| **05** | [`stages/05-production-guardrails`](stages/05-production-guardrails) | Low-TTFT streaming, cost/safety guardrails, and per-user memory | Default HTTP SSE, HMAC auth, Prompt Injection/PII filter, persona-scoped cache, Token Rate Limit, Valkey + Floci (DynamoDB/S3) + `pgvector` |

## Benchmarks

Measured locally on `kind` using `cmd/loadgen` (48 peak concurrent users, 25s ramp, 55s total; Stage 02 run at 32 users):

| Stage | Replicas Scaled | 200 OK (Cache Hits) | 400 Blocked | 5xx / Timeout | P50 | P95 | P99 |
| :---: | :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| **01** | `chatbot-api` stuck `1/8` (`cpu: 1%/50%`) | 106 (0) | 0 | 104 | 10,714 ms | 11,168 ms | 11,232 ms |
| **02** | `chatbot-api` `0/0 -> 8/8` | 223 (0) | 0 | 0 | 4,676 ms | 6,213 ms | 6,867 ms |
| **03** | `ws-gateway` `2/2`, `rag-worker` `1 -> 11/12` | 113 (0) | 0 | 0 | 14,220 ms | 15,425 ms | 15,664 ms |
| **04** | `mock-vllm` `1 -> 6/6`, Pause Pods `2/2` | 550 (0) | 0 | 2 | 3,134 ms | 6,066 ms | 6,330 ms |
| **05** | `mock-vllm` `3/8` HA + PDB, `chatbot-api` `2/2` (HTTP SSE) | 6,087 (5,895) | 822 | 0 | 1 ms | 5 ms | 1,729 ms *(SSE TTFT P99: 777 ms)* |

## Stage 05 Architecture

### Six Edge Guardrail Layers

1. **HMAC-SHA256 Identity Auth:** Rejects spoofed `X-Authenticated-User` headers when memory is enabled (`MEMORY_AUTH_SECRET`).
2. **Prompt Injection & PII Filter:** Blocks injection attempts with `400 Bad Request` and redacts PII before Persona lookup, caching, or LLM calls.
3. **Persona-Scoped Response Cache:** Normalized SHA-256 prompt cache partitioned by `userID|source:vN` across Valkey (5m TTL) plus a bounded in-memory fallback (`2048` entries). Persona updates automatically invalidate stale responses.
4. **Token-Bucket Rate Limiting:** Distributed Valkey limiter deducting actual `max_tokens` rather than plain request counts.
5. **Idempotency Keys:** Prevents duplicate GPU inference calls on client retries.
6. **HA, PDB & AI SLO Alerts:** `mock-vllm` (`min=3`, `max=8`, PDB `minAvailable=2`), `chatbot-api` (`2/2`, PDB), and Prometheus alerts on TTFT, timeouts, and memory errors.

### Three-Tier Agentic Memory

| Tier | Backend | Responsibility |
| :--- | :--- | :--- |
| **Hot** | Valkey / Redis | Version-monotonic Lua persona cache (prevents stale overwrites + 30s negative cache for default v0) and sliding session buffer |
| **Warm** | [Floci](https://github.com/floci-io/floci) (DynamoDB + S3) | Atomic persona versioning (`ADD version :one`) and JSONL turn archives in S3 |
| **Cold** | PostgreSQL + `pgvector` | Async long-term fact persistence (8s graceful drain on `SIGTERM`) and semantic top-3 recall into `BuildPersonalizedPrompt` |

## 3D Visualizer

The Babylon.js visualizer in [`visualizer-3d`](visualizer-3d) draws each stage as an isometric system-design diagram: every block is a Kubernetes object from the stage manifests, solid lines are request paths labelled with their protocol, and dashed lines are metric and scaling signals. Design system: [`visualizer-3d/DESIGN.md`](visualizer-3d/DESIGN.md).

- Simulation mode models replicas, busy slots and queues from the manifests and never shows latency or cost figures; **Live** mode reads the real values from `telemetry-bridge`.
- Press `1` to `5` to switch stages, click a block (or pick it from **Components**) to inspect it, and press `H` for Clean mode. **Export PNG** saves a 1600×900 image of the diagram.
- Embed any stage in docs or blog posts with query parameters (`theme=dark` for the dark theme):

```text
https://vokythoai.github.io/chatbot-scale-lab/?stage=5&clean=1&fps=60
```

Embedded iframes also accept `postMessage({ type: 'viz-pause' | 'viz-resume' })` so host pages can pause rendering when scrolled offscreen, and `postMessage({ type: 'viz-theme', theme: 'light' | 'dark' })` to follow the host page's theme.

## Repository Layout

| Path | Description |
| :--- | :--- |
| `cmd/mock-vllm` | Mock vLLM server simulating continuous batching, KV-cache pressure, and Prometheus `/metrics` |
| `cmd/chatbot-api` | Default HTTP SSE (`text/event-stream`) and JSON `/chat` + `/persona` API with guardrails, HMAC auth, and 3-tier memory |
| `cmd/ws-gateway` | Persistent SSE/WebSocket gateway backed by Redis Streams and Pub/Sub |
| `cmd/rag-worker` | Async Redis Streams worker with heartbeated Lua idempotency locks and `XPendingExt`/`XClaim` recovery |
| `cmd/loadgen` | Concurrent ramp-up load generator reporting total latency, SSE TTFT percentiles, cache hits, 429s, and 400s |
| `cmd/telemetry-bridge` | Local HTTP/SSE bridge streaming live `kind`, Prometheus, and Redis metrics to `visualizer-3d` |
| `internal/guardrails` | Token-bucket rate limiter, normalized prompt cache, PII redactor, prompt-injection filter, idempotency |
| `internal/memory` | 3-tier memory manager (Valkey monotonic cache, Floci DynamoDB/S3, PostgreSQL `pgvector`, self-healing reconnect loop) |
| `stages/00..05` | Kubernetes and KEDA manifests for shared infra and Stages 01 through 05 |
| `visualizer-3d` | Babylon.js isometric system-design visualizer (simulation and live cluster modes) |

## License

[MIT](LICENSE)

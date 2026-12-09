# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- Readers of the "Scaling AI Chatbots on Kubernetes" series on ai-radar. They meet the visualizer as the interactive cover of each part (iframe, `?stage=N&clean=1&fps=60`) and want to see that stage's architecture at a glance: which components exist, how a request travels, what scales on which signal, and where the bottleneck sits.
- People running the lab (`vokythoai/chatbot-scale-lab`). They open the standalone page on GitHub Pages, switch stages, push load with the controls, and in LIVE mode watch their own kind cluster through `telemetry-bridge`.

## Product Purpose

A 3D system-design diagram of the lab's five stages. Success: a reader can name every component of a stage, follow the request path, and point at the bottleneck without reading the article first; a lab user sees the same picture driven by real cluster metrics.

## Positioning

The diagram is the lab itself: every component, replica range, scaling signal and protocol on screen exists in the stage manifests. Nothing is decorative and nothing is invented.

## Operating Context

- Embedded in ai-radar articles (light theme by default, dark theme on request) behind a static poster, with Interact / Pause / Full view controls from the host page; the host pauses rendering offscreen via `postMessage` (`viz-pause`, `viz-resume`).
- Standalone on GitHub Pages (`vokythoai.github.io/chatbot-scale-lab`), deployed by `.github/workflows/pages.yml`.
- LIVE mode polls `telemetry-bridge` (`127.0.0.1:8090`), which reads Prometheus and Redis from the kind cluster.
- Export PNG produces the article cover images (`ai-radar/apps/web/src/assets/chatbot-scale/stage-0N.png`).

## Capabilities and Constraints

- Stack: Vite + TypeScript + Babylon.js 7, no UI framework.
- Must keep: URL params `stage`, `clean`, `fps`/`eco`, `mode=live`, `focus`, `solo`; `viz-pause` / `viz-resume` messages; LIVE mode; Export PNG; Burst / Drain / user slider / Auto waves controls.
- Architecture shown is the target lab after the benchmark redo: Stage 04–05 keep `ws-gateway`/edge → Redis Streams → `rag-worker` fleet → `mock-vllm`; Stage 05's edge is `chatbot-api` in queue mode.
- Prometheus and Redis appear in every stage, dimmed where the stage does not use them.
- Simulation mode shows modelled state only (replicas, slots in use, queue depth, waiting requests) and says it is a simulation. It never shows latency, cost or throughput figures it did not measure.

## Evidence on Hand

- Stage manifests: `stages/0{1..5}-*/manifests.yaml` (replica ranges, scaler triggers, env such as `MAX_INFLIGHT`, `WORKER_CONCURRENCY`, `MAX_CONCURRENT_BATCH`).
- Telemetry contract: `cmd/telemetry-bridge/main.go` (`LiveTelemetry`).
- Benchmark results are being re-measured; none may be shown until the redo publishes them.

## Product Principles

1. Every element maps to a real Kubernetes object, process, or protocol in the lab.
2. State over decoration: colour and motion encode load, waiting, scaling and failure, nothing else.
3. Simulation is labelled as simulation; measured numbers come only from LIVE mode or published benchmarks.
4. The embed must read correctly as a still image (cover PNG) and at article width.

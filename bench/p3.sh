#!/usr/bin/env bash
# P3 matrix: what does decoupling the stream from the model call (Stage 03) buy, and what does it expose?
#   a, b                   x steady (TAIL=120 on run 1)                 x runs 1-3
#   a (chatbot-api),
#   b (rag-worker)         x chaos-kill and chaos-grace                 x runs 1-3
#   b (ws-gateway)         x chaos-kill                                 x runs 1-3
#   a-narrow, b-narrow     x burst (4 users 30s, then 96 users 30s)     x runs 1-3
# a = Stage 02 answering in SSE, b = Stage 03. Runs are interleaved (run-major) so slow drift on
# the host spreads across variants.
set -euo pipefail
cd "$(dirname "$0")/.."

for run in 1 2 3; do
	tail=0
	((run == 1)) && tail=120
	for variant in a b; do
		TAIL=$tail bench/run.sh p3 "$variant" steady "$run"
	done
	for profile in chaos-kill chaos-grace; do
		CHAOS_TARGET=chatbot-api bench/run.sh p3 a "$profile" "$run"
		CHAOS_TARGET=rag-worker bench/run.sh p3 b "$profile" "$run"
	done
	CHAOS_TARGET=ws-gateway bench/run.sh p3 b chaos-kill "$run"
	for variant in a-narrow b-narrow; do
		bench/run.sh p3 "$variant" burst "$run"
	done
done
go run ./cmd/benchsum bench/results/p3

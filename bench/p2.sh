#!/usr/bin/env bash
# P2 matrix: does KEDA HTTP fix it, and what does scale-to-zero cost?
#   a, b   x steady (300 s tail) x runs 1-3
#   b, b1  x coldstart (N=5)     x run 1
#   b, b1  x burst0              x runs 1-3
# Runs are interleaved (run-major) so slow drift on the host spreads across variants.
set -euo pipefail
cd "$(dirname "$0")/.."

for run in 1 2 3; do
	for variant in a b; do
		TAIL=300 bench/run.sh p2 "$variant" steady "$run"
	done
done
for variant in b b1; do
	N=5 bench/run.sh p2 "$variant" coldstart 1
done
for run in 1 2 3; do
	for variant in b b1; do
		bench/run.sh p2 "$variant" burst0 "$run"
	done
done
go run ./cmd/benchsum bench/results/p2

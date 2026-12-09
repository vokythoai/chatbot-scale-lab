#!/usr/bin/env bash
# P1 matrix: does CPU HPA scale an I/O-bound API?
# Variants a (HPA @50%), a5 (HPA @5%), b (no HPA, 6 fixed replicas) x steady x runs 1-3 at 48 users,
# then a and b again at 64 users (where the slot wait crosses the 8 s semaphore timeout).
# Runs are interleaved (run-major) so slow drift on the host spreads across variants.
set -euo pipefail
cd "$(dirname "$0")/.."

for run in 1 2 3; do
	for variant in a a5 b; do
		bench/run.sh p1 "$variant" steady "$run"
	done
done
for run in 1 2 3; do
	for variant in a b; do
		USERS=64 bench/run.sh p1 "$variant" steady "$run"
	done
done
go run ./cmd/benchsum bench/results/p1

#!/usr/bin/env bash
# One benchmark run: bench/run.sh <exp> <variant> <profile> <run>
#
#   exp/variant  a directory under bench/experiments/ (kustomization over a stage manifest)
#   profile      steady | burst0 | coldstart
#   run          run number; output goes to bench/results/<exp>/<variant>/<profile>/run-<run>/
#
# Env overrides: TAIL (steady: seconds to keep sampling after load, default 0),
# N (coldstart: number of probes, default 5), DURATION / RAMP (loadgen overrides, for smoke runs),
# USERS (steady/burst0 peak users, default 48; any other value writes to <profile>-u<USERS>/),
# KUBE_CONTEXT (default kind-keda-chatbot-lab).
# Rerunning the same arguments replaces that run's directory.
set -euo pipefail

if [[ $# -ne 4 ]]; then
	echo "usage: $0 <exp> <variant> <steady|burst0|coldstart> <run>" >&2
	exit 2
fi
EXP=$1 VARIANT=$2 PROFILE=$3 RUN=$4

ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

NS=chatbot-lab
TARGET=chatbot-api
URL=http://localhost:8080/chat
HOST_HEADER=chat.local
REST_TIMEOUT_SEC=360
KUBE_CONTEXT=${KUBE_CONTEXT:-kind-keda-chatbot-lab}
VARIANT_DIR=bench/experiments/$EXP/$VARIANT
USERS=${USERS:-48}
PROFILE_DIR=$PROFILE
[[ $USERS != 48 ]] && PROFILE_DIR=$PROFILE-u$USERS
OUT=bench/results/$EXP/$VARIANT/$PROFILE_DIR/run-$RUN

[[ -f $VARIANT_DIR/kustomization.yaml ]] || { echo "no variant at $VARIANT_DIR" >&2; exit 2; }
case $PROFILE in steady | burst0 | coldstart) ;; *)
	echo "unknown profile $PROFILE (steady|burst0|coldstart)" >&2
	exit 2
	;;
esac

log() { echo "[$(date +%H:%M:%S)] $EXP/$VARIANT/$PROFILE_DIR/run-$RUN: $*" >&2; }
now_ms() { perl -MTime::HiRes=time -e 'printf "%d\n", time() * 1000'; }

# Pin every kubectl call, including the ones inside `make clean-stage`, to the lab cluster,
# whatever the user's current context is.
PINNED_KUBECONFIG=$(mktemp)
SAMPLER_PID=
cleanup() {
	if [[ -n $SAMPLER_PID ]]; then
		kill "$SAMPLER_PID" 2>/dev/null || true
		wait "$SAMPLER_PID" 2>/dev/null || true
	fi
	rm -f "$PINNED_KUBECONFIG"
}
trap cleanup EXIT
kubectl config view --raw --flatten --minify --context "$KUBE_CONTEXT" >"$PINNED_KUBECONFIG"
export KUBECONFIG=$PINNED_KUBECONFIG
kubectl config use-context "$KUBE_CONTEXT" >/dev/null

# deploy_counts <deployment>: "desired,existing,ready" replicas (empty fields when unset).
deploy_counts() {
	kubectl -n "$NS" get deploy "$1" -o jsonpath='{.spec.replicas},{.status.replicas},{.status.readyReplicas}'
}

# resting_count: chatbot-api replicas with no load (HTTPScaledObject min, else HPA min, else fixed replicas).
resting_count() {
	if [[ -n $(kubectl -n "$NS" get httpscaledobject -o name 2>/dev/null) ]]; then
		local min
		min=$(kubectl -n "$NS" get httpscaledobject -o jsonpath='{.items[0].spec.replicas.min}')
		echo "${min:-0}"
	elif [[ -n $(kubectl -n "$NS" get hpa -o name) ]]; then
		local min
		min=$(kubectl -n "$NS" get hpa -o jsonpath="{.items[?(@.spec.scaleTargetRef.name==\"$TARGET\")].spec.minReplicas}")
		echo "${min:-1}"
	else
		kubectl -n "$NS" get deploy "$TARGET" -o jsonpath='{.spec.replicas}'
	fi
}

# wait_resting <count>: desired, existing and ready chatbot-api replicas all equal <count> for 10 s.
wait_resting() {
	local want=$1 deadline=$(($(date +%s) + REST_TIMEOUT_SEC)) since=
	while :; do
		local spec cur ready
		IFS=, read -r spec cur ready <<<"$(deploy_counts "$TARGET")"
		cur=${cur:-0} ready=${ready:-0}
		if [[ $spec == "$want" && $cur == "$want" && $ready == "$want" ]]; then
			since=${since:-$(date +%s)}
			(($(date +%s) - since >= 10)) && return 0
		else
			since=
		fi
		if (($(date +%s) > deadline)); then
			echo "timed out after ${REST_TIMEOUT_SEC}s waiting for $TARGET to rest at $want ready replicas (spec=$spec replicas=$cur ready=$ready)" >&2
			return 1
		fi
		sleep 1
	done
}

# sampler: every 2 s, one row per deployment; hpaCpuPct is set on the row of a CPU-HPA's target.
sampler() {
	set +e
	echo "epoch_ms,deployment,replicas,readyReplicas,hpaCpuPct"
	while :; do
		local t hpa rem
		t=$(now_ms)
		hpa=$(kubectl -n "$NS" get hpa -o jsonpath='{range .items[*]}{.spec.scaleTargetRef.name}={.status.currentMetrics[0].resource.current.averageUtilization}{"\n"}{end}' 2>/dev/null)
		kubectl -n "$NS" get deploy -o jsonpath='{range .items[*]}{.metadata.name},{.spec.replicas},{.status.readyReplicas}{"\n"}{end}' 2>/dev/null |
			while IFS=, read -r name rep ready; do
				[[ -z $name ]] && continue
				cpu=$(awk -F= -v n="$name" '$1 == n { print $2; exit }' <<<"$hpa")
				echo "$t,$name,${rep:-0},${ready:-0},$cpu"
			done
		rem=$((t + 2000 - $(now_ms)))
		((rem > 0)) && sleep "$(printf '%d.%03d' $((rem / 1000)) $((rem % 1000)))"
	done
}

# ---- 1. reset the cluster to the variant -------------------------------------------------------
rm -rf "$OUT"
mkdir -p "$OUT"
{
	echo "exp=$EXP variant=$VARIANT profile=$PROFILE run=$RUN"
	echo "git=$(git rev-parse --short HEAD 2>/dev/null || echo none)$(git diff --quiet 2>/dev/null || echo -dirty)"
	echo "started=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
	echo "TAIL=${TAIL:-} N=${N:-} DURATION=${DURATION:-} RAMP=${RAMP:-} USERS=$USERS"
} >"$OUT/run.env"

log "clean-stage"
make --no-print-directory clean-stage >/dev/null
log "waiting for old pods to terminate"
deadline=$(($(date +%s) + 180))
while [[ -n $(kubectl -n "$NS" get pods -l 'app in (chatbot-api,mock-vllm,ws-gateway,rag-worker)' -o name) ]]; do
	(($(date +%s) > deadline)) && { echo "old pods still terminating after 180s" >&2; exit 1; }
	sleep 2
done

log "applying $VARIANT_DIR"
kubectl kustomize --load-restrictor=LoadRestrictionsNone "$VARIANT_DIR" >"$OUT/manifests.yaml"
kubectl apply -f "$OUT/manifests.yaml" >/dev/null

autoscaled=false
if [[ -n $(kubectl -n "$NS" get httpscaledobject -o name 2>/dev/null) || -n $(kubectl -n "$NS" get hpa -o name) ]]; then
	autoscaled=true
fi
for d in redis $(kubectl get -f "$OUT/manifests.yaml" -o jsonpath='{range .items[?(@.kind=="Deployment")]}{.metadata.name}{" "}{end}'); do
	[[ $d == "$TARGET" && $autoscaled == true ]] && continue
	log "waiting for deploy/$d to be Available"
	kubectl -n "$NS" rollout status "deploy/$d" --timeout=300s >/dev/null
done

kubectl -n "$NS" exec deploy/redis -- redis-cli FLUSHALL >/dev/null
RESTING=$(resting_count)
log "waiting for $TARGET to rest at $RESTING ready replicas for 10s"
wait_resting "$RESTING"

# A fresh CPU HPA has no utilisation for ~30 s (metrics-server window); start the load only once it does,
# so every variant's HPA is able to act from the first second.
if [[ -n $(kubectl -n "$NS" get hpa -o jsonpath="{.items[?(@.spec.scaleTargetRef.name==\"$TARGET\")].spec.metrics[?(@.type==\"Resource\")].resource.name}") ]]; then
	log "waiting for the CPU HPA to report utilisation"
	deadline=$(($(date +%s) + 180))
	until [[ -n $(kubectl -n "$NS" get hpa -o jsonpath="{.items[?(@.spec.scaleTargetRef.name==\"$TARGET\")].status.currentMetrics[0].resource.current.averageUtilization}") ]]; do
		(($(date +%s) > deadline)) && { echo "CPU HPA reported no utilisation after 180s (metrics-server?)" >&2; exit 1; }
		sleep 2
	done
fi

# ---- 2. sampler -------------------------------------------------------------------------------
sampler >"$OUT/samples.csv" &
SAMPLER_PID=$!
sleep 4 # a couple of idle samples before the load starts

# ---- 3. load ----------------------------------------------------------------------------------
loadgen() {
	go run ./cmd/loadgen -url "$URL" -host "$HOST_HEADER" -unique -json "$OUT/loadgen.json" "$@" | tee "$OUT/loadgen.log"
}
case $PROFILE in
steady)
	log "steady load"
	loadgen -users "$USERS" -ramp "${RAMP:-25s}" -duration "${DURATION:-55s}"
	if ((${TAIL:-0} > 0)); then
		log "sampling tail for ${TAIL}s"
		sleep "$TAIL"
	fi
	;;
burst0)
	log "burst load"
	loadgen -users "$USERS" -ramp "${RAMP:-0s}" -duration "${DURATION:-30s}"
	;;
coldstart)
	n=${N:-5}
	rows=()
	lats=()
	for ((i = 1; i <= n; i++)); do
		log "coldstart probe $i/$n: waiting for $TARGET to rest at $RESTING"
		wait_resting "$RESTING"
		start=$(now_ms)
		res=$(curl -sS -o "$OUT/coldstart-$i.body" -w '%{http_code} %{time_total}' --max-time 120 \
			-H "Host: $HOST_HEADER" -H 'Content-Type: application/json' \
			-d "{\"user_id\":\"cold-$i\",\"session_id\":\"cold\",\"prompt\":\"Cold start probe run $RUN #$i at $start\",\"max_tokens\":28}" \
			"$URL" 2>>"$OUT/coldstart.err") || true
		end=$(now_ms)
		read -r code secs <<<"${res:-000 0}"
		ms=$(awk -v s="$secs" 'BEGIN { printf "%.0f", s * 1000 }')
		log "coldstart probe $i/$n: HTTP $code in ${ms} ms"
		rows+=("{\"i\":$i,\"startMs\":$start,\"endMs\":$end,\"status\":$((10#$code)),\"ms\":$ms}")
		lats+=("$ms")
	done
	median=$(printf '%s\n' "${lats[@]}" | sort -n | awk '{ v[NR] = $1 } END { print (NR % 2) ? v[(NR + 1) / 2] : (v[NR / 2] + v[NR / 2 + 1]) / 2 }')
	{
		echo "{\"requests\":["
		(IFS=,; echo "${rows[*]}")
		echo "],\"medianMs\":$median}"
	} >"$OUT/coldstart.json"
	[[ -s $OUT/coldstart.err ]] || rm -f "$OUT/coldstart.err"
	;;
esac

# ---- 4. stop sampling, summarise ---------------------------------------------------------------
sleep 2 # one sample past the end of the load
kill "$SAMPLER_PID" 2>/dev/null || true
wait "$SAMPLER_PID" 2>/dev/null || true
SAMPLER_PID=
go run ./cmd/benchsum -result "$OUT"
log "wrote $OUT/result.json"

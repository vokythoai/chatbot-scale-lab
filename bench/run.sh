#!/usr/bin/env bash
# One benchmark run: bench/run.sh <exp> <variant> <profile> <run>
#
#   exp/variant  a directory under bench/experiments/ (kustomization over a stage manifest)
#   profile      steady | burst0 | coldstart | burst | chaos-kill | chaos-grace
#   run          run number; output goes to bench/results/<exp>/<variant>/<profile-dir>/run-<run>/
#
# Profiles:
#   steady       USERS users, ramp 25s, 55s; then sample TAIL more seconds
#   burst0       USERS users at once for 30s
#   coldstart    N single requests, each after the app rested at its floor for 10s
#   burst        loadgen -phases "4:30s,96:30s" (PHASES overrides, for smoke runs)
#   chaos-kill   USERS users, ramp 25s, 70s; at t=30s SIGKILL one busy CHAOS_TARGET container (no grace)
#   chaos-grace  same, but `kubectl delete pod` with its normal grace period
# Chaos profiles write to <profile>-<CHAOS_TARGET>/; USERS other than 48 adds -u<USERS>.
# Stage 03 runs (variant has rag-worker) also sample the consumer group every 2s, drain it for up
# to 90s after the load and record job accounting from Redis.
#
# Env overrides: TAIL (seconds to keep sampling after load, default 0), N (coldstart probes, default 5),
# DURATION / RAMP (loadgen overrides, for smoke runs), USERS (default 48), PHASES (burst schedule),
# CHAOS_TARGET (chaos-*: chatbot-api | rag-worker | ws-gateway), CLIENT_TIMEOUT (loadgen -timeout;
# default 25s, 70s for chaos-* so a retried answer is not cut by the client),
# KUBE_CONTEXT (default kind-keda-chatbot-lab), PROM_URL (default http://localhost:9090).
# Rerunning the same arguments replaces that run's directory.
set -euo pipefail

if [[ $# -ne 4 ]]; then
	echo "usage: $0 <exp> <variant> <steady|burst0|coldstart|burst|chaos-kill|chaos-grace> <run>" >&2
	exit 2
fi
EXP=$1 VARIANT=$2 PROFILE=$3 RUN=$4

ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

NS=chatbot-lab
URL=http://localhost:8080/chat
HOST_HEADER=chat.local
REST_TIMEOUT_SEC=360
CHAOS_AT_SEC=30
DRAIN_TIMEOUT_SEC=90
JOB_STREAM=chat:jobs
JOB_GROUP=rag-workers
KUBE_CONTEXT=${KUBE_CONTEXT:-kind-keda-chatbot-lab}
PROM_URL=${PROM_URL:-http://localhost:9090}
VARIANT_DIR=bench/experiments/$EXP/$VARIANT
USERS=${USERS:-48}

[[ -f $VARIANT_DIR/kustomization.yaml ]] || { echo "no variant at $VARIANT_DIR" >&2; exit 2; }
PROFILE_DIR=$PROFILE
default_timeout=25s
case $PROFILE in
steady | burst0 | coldstart | burst) ;;
chaos-kill | chaos-grace)
	case ${CHAOS_TARGET:-} in chatbot-api | rag-worker | ws-gateway) ;; *)
		echo "$PROFILE needs CHAOS_TARGET=chatbot-api|rag-worker|ws-gateway" >&2
		exit 2
		;;
	esac
	PROFILE_DIR=$PROFILE-$CHAOS_TARGET
	default_timeout=70s
	;;
*)
	echo "unknown profile $PROFILE (steady|burst0|coldstart|burst|chaos-kill|chaos-grace)" >&2
	exit 2
	;;
esac
CLIENT_TIMEOUT=${CLIENT_TIMEOUT:-$default_timeout}
[[ $USERS != 48 && $PROFILE != burst && $PROFILE != coldstart ]] && PROFILE_DIR=$PROFILE_DIR-u$USERS
OUT=bench/results/$EXP/$VARIANT/$PROFILE_DIR/run-$RUN

log() { echo "[$(date +%H:%M:%S)] $EXP/$VARIANT/$PROFILE_DIR/run-$RUN: $*" >&2; }
now_ms() { perl -MTime::HiRes=time -e 'printf "%d\n", time() * 1000'; }
dur_sec() { # 70s | 1m10s -> 70
	local d=$1 s=0
	[[ $d =~ ([0-9]+)m ]] && s=$((BASH_REMATCH[1] * 60))
	[[ $d =~ ([0-9]+)s ]] && s=$((s + BASH_REMATCH[1]))
	echo "$s"
}

# Pin every kubectl call, including the ones inside `make clean-stage`, to the lab cluster,
# whatever the user's current context is.
PINNED_KUBECONFIG=$(mktemp)
BIN=$(mktemp -d)
SAMPLER_PID=
CHAOS_PID=
cleanup() {
	for pid in $SAMPLER_PID $CHAOS_PID; do
		kill "$pid" 2>/dev/null || true
		wait "$pid" 2>/dev/null || true
	done
	rm -rf "$PINNED_KUBECONFIG" "$BIN"
}
trap cleanup EXIT
kubectl config view --raw --flatten --minify --context "$KUBE_CONTEXT" >"$PINNED_KUBECONFIG"
export KUBECONFIG=$PINNED_KUBECONFIG
kubectl config use-context "$KUBE_CONTEXT" >/dev/null

# Prebuilt, so the chaos timer and the load start at the same moment.
go build -o "$BIN/" ./cmd/loadgen ./cmd/benchsum

rcli() { kubectl -n "$NS" exec deploy/redis -- redis-cli "$@"; }

# group_stats: "lag pending" of the job consumer group (lag may be empty while undefined).
group_stats() {
	rcli XINFO GROUPS "$JOB_STREAM" 2>/dev/null | awk -v g="$JOB_GROUP" '
		prev == "name" { cur = $0 }
		cur == g && prev == "pending" { pending = $0 }
		cur == g && prev == "lag" { lag = $0 }
		{ prev = $0 }
		END { printf "%s %s\n", (lag == "" ? "_" : lag), (pending == "" ? 0 : pending) }'
}

# stream_field <field>: a scalar field of XINFO STREAM (e.g. entries-added).
stream_field() {
	rcli XINFO STREAM "$JOB_STREAM" 2>/dev/null | awk -v f="$1" 'prev == f { print; exit } { prev = $0 }'
}

# deploy_counts <deployment>: "desired,existing,ready" replicas (empty fields when unset).
deploy_counts() {
	kubectl -n "$NS" get deploy "$1" -o jsonpath='{.spec.replicas},{.status.replicas},{.status.readyReplicas}'
}

# resting_count: app replicas with no load (HTTPScaledObject min, KEDA ScaledObject min, HPA min, else fixed).
resting_count() {
	local min
	if [[ -n $(kubectl -n "$NS" get httpscaledobject -o name 2>/dev/null) ]]; then
		min=$(kubectl -n "$NS" get httpscaledobject -o jsonpath='{.items[0].spec.replicas.min}')
		echo "${min:-0}"
	elif [[ -n $(kubectl -n "$NS" get scaledobject -o jsonpath="{.items[?(@.spec.scaleTargetRef.name==\"$TARGET\")].metadata.name}" 2>/dev/null) ]]; then
		min=$(kubectl -n "$NS" get scaledobject -o jsonpath="{.items[?(@.spec.scaleTargetRef.name==\"$TARGET\")].spec.minReplicaCount}")
		echo "${min:-0}"
	elif [[ -n $(kubectl -n "$NS" get hpa -o name) ]]; then
		min=$(kubectl -n "$NS" get hpa -o jsonpath="{.items[?(@.spec.scaleTargetRef.name==\"$TARGET\")].spec.minReplicas}")
		echo "${min:-1}"
	else
		kubectl -n "$NS" get deploy "$TARGET" -o jsonpath='{.spec.replicas}'
	fi
}

# wait_resting <count>: desired, existing and ready app replicas all equal <count> for 10 s.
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

# sampler: every 2 s, one row per deployment (hpaCpuPct set on a CPU-HPA's target) to stdout and,
# for Stage 03, one epoch_ms,lag,pending row of the consumer group to groups.csv.
sampler() {
	set +e
	echo "epoch_ms,deployment,replicas,readyReplicas,hpaCpuPct"
	[[ $STAGE03 == true ]] && echo "epoch_ms,lag,pending" >"$OUT/groups.csv"
	while :; do
		local t hpa rem lag pending
		t=$(now_ms)
		hpa=$(kubectl -n "$NS" get hpa -o jsonpath='{range .items[*]}{.spec.scaleTargetRef.name}={.status.currentMetrics[0].resource.current.averageUtilization}{"\n"}{end}' 2>/dev/null)
		kubectl -n "$NS" get deploy -o jsonpath='{range .items[*]}{.metadata.name},{.spec.replicas},{.status.readyReplicas}{"\n"}{end}' 2>/dev/null |
			while IFS=, read -r name rep ready; do
				[[ -z $name ]] && continue
				cpu=$(awk -F= -v n="$name" '$1 == n { print $2; exit }' <<<"$hpa")
				echo "$t,$name,${rep:-0},${ready:-0},$cpu"
			done
		if [[ $STAGE03 == true ]]; then
			read -r lag pending <<<"$(group_stats)"
			[[ $lag == _ ]] && lag=
			echo "$t,$lag,$pending" >>"$OUT/groups.csv"
		fi
		rem=$((t + 2000 - $(now_ms)))
		((rem > 0)) && sleep "$(printf '%d.%03d' $((rem / 1000)) $((rem % 1000)))"
	done
}

# ready_pods <app>: names of Ready, non-terminating pods.
ready_pods() {
	kubectl -n "$NS" get pods -l "app=$1" \
		-o jsonpath='{range .items[*]}{.metadata.name} {.status.conditions[?(@.type=="Ready")].status} {.metadata.deletionTimestamp}{"\n"}{end}' |
		awk '$2 == "True" && $3 == "" { print $1 }'
}

# busiest_of <ready-pods>: reads "<count> <pod>" lines, prints the highest-count line naming a ready pod.
busiest_of() {
	sort -rn | while read -r n name; do
		grep -qx "$name" <<<"$1" && { echo "$n $name"; break; }
	done
}

# chaos: remove the busiest CHAOS_TARGET pod and record what was removed in chaos.json. Busiest is
# the rag-worker consumer holding the most PEL entries, or the chatbot-api / ws-gateway pod with
# the most in-flight streams per Prometheus (scraped every 5 s). A fresh pod that the interceptor's
# pooled connections barely reach would otherwise make a kill look harmless.
chaos() {
	local pod="" held=null node cid at err="" pods best="" metric
	pods=$(ready_pods "$CHAOS_TARGET")
	if [[ $CHAOS_TARGET == rag-worker ]]; then
		best=$(rcli XINFO CONSUMERS "$JOB_STREAM" "$JOB_GROUP" | awk '
			prev == "name" { name = $0 }
			prev == "pending" { print $0, name }
			{ prev = $0 }' | busiest_of "$pods")
	else
		metric=chatbot_inflight_requests
		[[ $CHAOS_TARGET == ws-gateway ]] && metric=gateway_active_streams
		best=$(curl -sfG "$PROM_URL/api/v1/query" --data-urlencode "query=$metric{app=\"$CHAOS_TARGET\"}" |
			perl -MJSON::PP -0777 -ne 'printf "%d %s\n", $_->{value}[1], $_->{metric}{pod} for @{decode_json($_)->{data}{result}}' |
			busiest_of "$pods")
	fi
	if [[ -n $best ]]; then
		read -r held pod <<<"$best"
	else
		pod=$(head -n1 <<<"$pods") # no usable count: any Ready pod
	fi
	at=$(now_ms)
	if [[ -z $pod ]]; then
		err="no Ready $CHAOS_TARGET pod at t=${CHAOS_AT_SEC}s"
		log "chaos: $err"
	else
		node=$(kubectl -n "$NS" get pod "$pod" -o jsonpath='{.spec.nodeName}')
		if [[ $PROFILE == chaos-kill ]]; then
			cid=$(kubectl -n "$NS" get pod "$pod" -o jsonpath='{.status.containerStatuses[0].containerID}')
			cid=${cid#*://}
			at=$(now_ms)
			docker exec "$node" crictl stop -t 0 "$cid" >/dev/null || err="crictl stop failed"
		else
			at=$(now_ms)
			kubectl -n "$NS" delete pod "$pod" --wait=false >/dev/null || err="kubectl delete failed"
		fi
		log "chaos: $PROFILE $pod on $node (held: $held)${err:+: $err}"
	fi
	printf '{"mode":"%s","target":"%s","pod":"%s","node":"%s","atMs":%s,"jobsHeld":%s,"error":"%s"}\n' \
		"$PROFILE" "$CHAOS_TARGET" "$pod" "${node:-}" "$at" "$held" "$err" >"$OUT/chaos.json"
}

# ---- 1. reset the cluster to the variant -------------------------------------------------------
rm -rf "$OUT"
mkdir -p "$OUT"
{
	echo "exp=$EXP variant=$VARIANT profile=$PROFILE run=$RUN"
	echo "git=$(git rev-parse --short HEAD 2>/dev/null || echo none)$(git diff --quiet 2>/dev/null || echo -dirty)"
	echo "started=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
	echo "TAIL=${TAIL:-} N=${N:-} DURATION=${DURATION:-} RAMP=${RAMP:-} USERS=$USERS PHASES=${PHASES:-} CHAOS_TARGET=${CHAOS_TARGET:-} CLIENT_TIMEOUT=$CLIENT_TIMEOUT"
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
DEPLOYS=$(kubectl get -f "$OUT/manifests.yaml" -o jsonpath='{range .items[?(@.kind=="Deployment")]}{.metadata.name}{" "}{end}')

# The app is the autoscaled deployment whose replicas the run reports: chatbot-api (stages 01-02)
# or rag-worker (stage 03).
STAGE03=false
TARGET=chatbot-api
if [[ " $DEPLOYS " == *" rag-worker "* ]]; then
	STAGE03=true
	TARGET=rag-worker
fi
if [[ $PROFILE == chaos-* && " $DEPLOYS " != *" $CHAOS_TARGET "* ]]; then
	echo "variant $VARIANT has no $CHAOS_TARGET deployment" >&2
	exit 2
fi

autoscaled=false
if [[ -n $(kubectl -n "$NS" get httpscaledobject,scaledobject -o name 2>/dev/null) || -n $(kubectl -n "$NS" get hpa -o name) ]]; then
	autoscaled=true
fi
for d in redis $DEPLOYS; do
	[[ $d == "$TARGET" && $autoscaled == true ]] && continue
	log "waiting for deploy/$d to be Available"
	kubectl -n "$NS" rollout status "deploy/$d" --timeout=300s >/dev/null
done

rcli FLUSHALL >/dev/null
if [[ $STAGE03 == true ]]; then
	# FLUSHALL also dropped the consumer group the gateway and workers created at startup; without it
	# KEDA cannot read the lag and never wakes rag-worker from zero.
	rcli XGROUP CREATE "$JOB_STREAM" "$JOB_GROUP" 0 MKSTREAM >/dev/null
fi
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
	"$BIN/loadgen" -url "$URL" -host "$HOST_HEADER" -unique -timeout "$CLIENT_TIMEOUT" -json "$OUT/loadgen.json" "$@" | tee "$OUT/loadgen.log"
}
load_start_ms=$(now_ms)
case $PROFILE in
steady)
	log "steady load"
	loadgen -users "$USERS" -ramp "${RAMP:-25s}" -duration "${DURATION:-55s}"
	;;
burst0)
	log "burst load"
	loadgen -users "$USERS" -ramp "${RAMP:-0s}" -duration "${DURATION:-30s}"
	;;
burst)
	log "phased burst ${PHASES:-4:30s,96:30s}"
	loadgen -phases "${PHASES:-4:30s,96:30s}"
	;;
chaos-kill | chaos-grace)
	duration=${DURATION:-70s}
	if (($(dur_sec "$duration") <= CHAOS_AT_SEC)); then
		echo "DURATION $duration must be longer than the ${CHAOS_AT_SEC}s chaos point" >&2
		exit 2
	fi
	log "$PROFILE load; $CHAOS_TARGET pod removed at t=${CHAOS_AT_SEC}s"
	(set +e; sleep "$CHAOS_AT_SEC" && chaos) &
	CHAOS_PID=$!
	loadgen -users "$USERS" -ramp "${RAMP:-25s}" -duration "$duration"
	wait "$CHAOS_PID" || log "chaos step failed; see chaos.json"
	CHAOS_PID=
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
load_end_ms=$(now_ms)
load_end=$((load_end_ms / 1000))

# ---- 4. Stage 03: drain the consumer group, then account for every job ------------------------
if [[ $STAGE03 == true && $PROFILE != coldstart ]]; then
	log "draining $JOB_GROUP (up to ${DRAIN_TIMEOUT_SEC}s)"
	drain_start=$(now_ms)
	deadline=$(($(date +%s) + DRAIN_TIMEOUT_SEC))
	while :; do
		read -r lag pending <<<"$(group_stats)"
		[[ $lag == _ ]] && lag=0
		((pending == 0 && lag == 0)) && break
		(($(date +%s) >= deadline)) && break
		sleep 2
	done
	drain_ms=$(($(now_ms) - drain_start))
	read -r lag pending <<<"$(group_stats)"
	[[ $lag == _ ]] && lag=0
	added=$(stream_field entries-added)
	# Entries whose stream-ID time falls inside the load window. The gateway trims the stream at
	# ~2000 entries, so this can undercount on long runs; entries-added (since FLUSHALL) cannot.
	in_range=$(rcli EVAL "return #redis.call('XRANGE', KEYS[1], ARGV[1], ARGV[2])" 1 "$JOB_STREAM" "$load_start_ms" "$load_end_ms")
	printf '{"added":%d,"addedInRange":%d,"pendingAfterDrain":%d,"lagAfterDrain":%d,"drainSec":%.1f}\n' \
		"${added:-0}" "${in_range:-0}" "$pending" "$lag" "$(awk -v ms="$drain_ms" 'BEGIN { print ms / 1000 }')" >"$OUT/jobs.json"
	log "jobs: added=${added:-0} in-window=${in_range:-0} pending=$pending lag=$lag after ${drain_ms}ms drain"
fi

if ((${TAIL:-0} > 0)); then
	rem=$((load_end + TAIL - $(date +%s)))
	if ((rem > 0)); then
		log "sampling tail for ${rem}s more (TAIL=${TAIL}s after load end)"
		sleep "$rem"
	fi
fi

# ---- 5. stop sampling, summarise ---------------------------------------------------------------
sleep 2 # one sample past the end of the load
kill "$SAMPLER_PID" 2>/dev/null || true
wait "$SAMPLER_PID" 2>/dev/null || true
SAMPLER_PID=
"$BIN/benchsum" -result "$OUT" -prom "$PROM_URL"
log "wrote $OUT/result.json"

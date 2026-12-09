CLUSTER_NAME := keda-chatbot-lab
NAMESPACE := chatbot-lab
SERVICES := mock-vllm chatbot-api ws-gateway rag-worker

.PHONY: help cluster-up cluster-down install-keda build-images \
        infra stage-1 stage-2 stage-3 stage-4 stage-5 clean-stage \
        load-test load-test-stage-5 load-test-burst test-memory telemetry-bridge visualizer \
        bench-p1 bench-p2 bench-p3 bench-sum

help:
	@echo "=== chatbot-scale-lab ==="
	@echo "  make cluster-up        Create local kind cluster (1 control-plane + 2 workers, 127.0.0.1 bindings)"
	@echo "  make install-keda      Install Metrics Server + KEDA + KEDA HTTP Add-on via Helm"
	@echo "  make build-images      Build lightweight non-root Go Docker images & load into kind"
	@echo "  make infra             Deploy Stage 00 shared infra (Valkey + Prometheus + Floci + pgvector)"
	@echo "  make stage-1           Deploy Stage 01: Naive CPU HPA (demonstrates I/O-bound blind spot)"
	@echo "  make stage-2           Deploy Stage 02: KEDA HTTP Add-on (scale-to-zero via Interceptor NodePort)"
	@echo "  make stage-3           Deploy Stage 03: Decoupled WS Gateway + Redis Streams + KEDA Workers"
	@echo "  make stage-4           Deploy Stage 04: Mock vLLM + KEDA Prometheus + Cron + Pause Pods"
	@echo "  make stage-5           Deploy Stage 05: Production Guardrails (Redis Rate Limit, Semantic Cache, PII)"
	@echo "  make load-test         Run gradual ramp-up load test (1 -> 48 users over 25s, total 55s)"
	@echo "  make bench-p1          Run the Part 1 A/B matrix (CPU HPA 50% / 5% / fixed 6) into bench/results/p1"
	@echo "  make bench-p2          Run the Part 2 A/B matrix (CPU HPA vs KEDA HTTP, cold start, burst) into bench/results/p2"
	@echo "  make bench-p3          Run the Part 3 A/B matrix (Stage 02 vs 03: steady, pod kills, model-bound burst) into bench/results/p3"
	@echo "  make bench-sum EXP=p1  Print the markdown result tables for one experiment"
	@echo "  make load-test-stage-5 Run ramp-up load test with HMAC-signed identities for Stage 05 Memory/Guardrails"
	@echo "  make load-test-burst   Run instant burst shock test (60 users at t=0s)"
	@echo "  make test-memory       Demo Stage 05 Persona (Floci DynamoDB), pgvector Memory & S3 Cold Archive"
	@echo "  make telemetry-bridge  Start Live Telemetry Bridge (127.0.0.1:8090) for 3D Visualizer LIVE mode"
	@echo "  make visualizer        Run 3D Interactive Visualizer (Babylon.js Clean Isometric Studio)"
	@echo "  make cluster-down      Delete local kind cluster"

cluster-up:
	kind create cluster --config kind-config.yaml

cluster-down:
	kind delete cluster --name $(CLUSTER_NAME)

install-keda:
	helm repo add kedacore https://kedacore.github.io/charts || true
	helm repo add metrics-server https://kubernetes-sigs.github.io/metrics-server/ || true
	helm repo update
	helm upgrade --install metrics-server metrics-server/metrics-server \
		-n kube-system --set args="{--kubelet-insecure-tls}"
	helm upgrade --install keda kedacore/keda \
		--version 2.21.1 -n keda --create-namespace --wait
	helm upgrade --install http-add-on kedacore/keda-add-ons-http \
		--version 0.16.0 -n keda --wait

build-images:
	@set -e; for svc in $(SERVICES); do \
		echo "Building keda-lab/$$svc:latest ..."; \
		docker build --build-arg SERVICE=$$svc -t keda-lab/$$svc:latest .; \
		kind load docker-image keda-lab/$$svc:latest --name $(CLUSTER_NAME); \
	done

infra:
	kubectl apply -f stages/00-infra/

clean-stage:
	-kubectl delete scaledobject --all -n $(NAMESPACE) --ignore-not-found 2>/dev/null || true
	-kubectl delete httpscaledobject --all -n $(NAMESPACE) --ignore-not-found 2>/dev/null || true
	kubectl delete hpa,pdb --all -n $(NAMESPACE) --ignore-not-found
	kubectl delete svc chatbot-entry chatbot-api mock-vllm -n $(NAMESPACE) --ignore-not-found
	kubectl delete svc chatbot-http-interceptor-entry -n keda --ignore-not-found
	kubectl delete deployment chatbot-api ws-gateway rag-worker mock-vllm cluster-overprovisioner -n $(NAMESPACE) --ignore-not-found

stage-1: clean-stage
	kubectl apply -f stages/01-naive-hpa/

stage-2: clean-stage
	kubectl apply -f stages/02-keda-http-scale-to-zero/

stage-3: clean-stage
	kubectl apply -f stages/03-decoupled-queue-ws/

stage-4: clean-stage
	kubectl apply -f stages/04-vllm-prometheus-pause/

stage-5: clean-stage
	kubectl apply -f stages/05-production-guardrails/

load-test:
	go run ./cmd/loadgen -url http://localhost:8080/chat -users 48 -ramp 25s -duration 55s

load-test-stage-5:
	go run ./cmd/loadgen -url http://localhost:8080/chat -auth-secret chatbot-dev-hmac-secret -users 48 -ramp 25s -duration 55s

load-test-burst:
	go run ./cmd/loadgen -url http://localhost:8080/chat -users 60 -ramp 0s -duration 30s

test-memory:
	@ALICE_SIG=$$(printf 'alice' | openssl dgst -sha256 -hmac 'chatbot-dev-hmac-secret' | awk '{print $$NF}'); \
	echo "0) Verifying unsigned spoofed request is rejected with 401..."; \
	STATUS=$$(curl -sS -o /dev/null -w '%{http_code}' -X GET 'http://localhost:8080/persona?user_id=alice'); \
	echo "   Unsigned GET /persona -> HTTP $$STATUS (expected 401)"; \
	echo "1) Upserting HMAC-authenticated Persona into Floci DynamoDB (cached in Valkey)..."; \
	curl -sS -X PUT http://localhost:8080/persona -H 'Content-Type: application/json' \
		-H 'X-Authenticated-User: alice' -H "X-Auth-Signature: $$ALICE_SIG" \
		-d '{"user_id":"alice","name":"Alice","role":"Staff SRE","tone":"ultra-concise","language":"vi","system_prompt":"Answer with K8s/KEDA production trade-offs."}' ; echo ""; \
	echo "2) Turn 1 (HTTP SSE stream) -> persists memory to Postgres pgvector + archives JSONL to Floci S3..."; \
	curl -sSN -X POST http://localhost:8080/chat -H 'Content-Type: application/json' \
		-H 'X-Authenticated-User: alice' -H "X-Auth-Signature: $$ALICE_SIG" \
		-d '{"user_id":"alice","session_id":"demo-1","max_tokens":10,"prompt":"How does KEDA scale vLLM with pgvector memory?"}' ; echo ""; \
	sleep 1; \
	echo "3) Turn 2 (HTTP SSE stream) -> recalls saved long-term memory from pgvector..."; \
	curl -sSN -X POST http://localhost:8080/chat -H 'Content-Type: application/json' \
		-H 'X-Authenticated-User: alice' -H "X-Auth-Signature: $$ALICE_SIG" \
		-d '{"user_id":"alice","session_id":"demo-1","max_tokens":10,"prompt":"Remind me how KEDA scales vLLM?"}' ; echo ""; \
	echo "4) Check Prometheus metrics for memory recalls, persona updates, and Floci S3 archives:"; \
	curl -sS 'http://localhost:9090/api/v1/query?query=chatbot_s3_archives_total' | head -c 300 ; echo ""

telemetry-bridge:
	go run ./cmd/telemetry-bridge

visualizer:
	cd visualizer-3d && pnpm install && pnpm dev

bench-p1:
	bench/p1.sh

bench-p2:
	bench/p2.sh

bench-p3:
	bench/p3.sh

EXP ?= p1
bench-sum:
	go run ./cmd/benchsum bench/results/$(EXP)

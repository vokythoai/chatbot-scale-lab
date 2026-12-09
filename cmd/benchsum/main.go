// Command benchsum turns bench/run.sh output into numbers.
//
//	benchsum -result <run-dir> [-prom URL]   write <run-dir>/result.json from the run's raw files
//	benchsum <results/exp-dir>               print markdown tables (median and min–max over runs), one per profile family
//
// Raw files read by -result: loadgen.json or coldstart.json, samples.csv, and when present
// groups.csv + jobs.json (Stage 03 consumer group), chaos.json (pod removed mid-load) and
// vllm.json (Prometheus vLLM queue stats; queried and written when -prom is set).
package main

import (
	"encoding/csv"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
)

var errorClasses = []string{
	"http_400", "http_429", "http_502", "http_503", "http_504",
	"http_other", "client_timeout", "conn_error", "stream_error",
}

// appDeployments are the autoscaled deployments, in the order a run's "app" is picked.
var appDeployments = []string{"chatbot-api", "rag-worker"}

type loadSummary struct {
	OK               int            `json:"ok"`
	CacheHits        int            `json:"cacheHits"`
	Errors           map[string]int `json:"errors"`
	P50Ms            float64        `json:"p50Ms"`
	P95Ms            float64        `json:"p95Ms"`
	P99Ms            float64        `json:"p99Ms"`
	TTFTP50Ms        float64        `json:"ttftP50Ms"`
	TTFTP99Ms        float64        `json:"ttftP99Ms"`
	ResetStreams     int            `json:"resetStreams"`
	DuplicateStreams int            `json:"duplicateStreams"`
}

type loadgenFile struct {
	StartedAt time.Time   `json:"startedAt"`
	EndedAt   time.Time   `json:"endedAt"`
	Summary   loadSummary `json:"summary"`
}

type coldRequest struct {
	I       int     `json:"i"`
	StartMs int64   `json:"startMs"`
	EndMs   int64   `json:"endMs"`
	Status  int     `json:"status"`
	Ms      float64 `json:"ms"`
}

type coldstartFile struct {
	Requests []coldRequest `json:"requests"`
	MedianMs float64       `json:"medianMs"`
}

type deploymentStats struct {
	MaxReady        int     `json:"maxReady"`
	TimeToMaxSec    float64 `json:"timeToMaxSec"`
	PodSecondsLoad  float64 `json:"podSecondsLoad"`
	PodSecondsTail  float64 `json:"podSecondsTail"`
	samplesInWindow int
}

// jobStats is the Stage 03 consumer-group accounting written by run.sh (jobs.json) plus the
// maxima of its 2 s group samples (groups.csv).
type jobStats struct {
	Added             int     `json:"added"`
	AddedInRange      int     `json:"addedInRange"`
	PendingAfterDrain int     `json:"pendingAfterDrain"`
	LagAfterDrain     int     `json:"lagAfterDrain"`
	DrainSec          float64 `json:"drainSec"`
	MaxLag            int     `json:"maxLag"`
	MaxPending        int     `json:"maxPending"`
}

type vllmStats struct {
	MaxWaiting    float64 `json:"maxWaiting"`
	MeanWaiting   float64 `json:"meanWaiting"`
	MaxRunning    float64 `json:"maxRunning"`
	MaxPodWaiting float64 `json:"maxPodWaiting"`
}

type chaosInfo struct {
	Mode      string  `json:"mode"`
	Target    string  `json:"target"`
	Pod       string  `json:"pod"`
	Node      string  `json:"node"`
	AtMs      int64   `json:"atMs"`
	OffsetSec float64 `json:"offsetSec"`
	JobsHeld  *int    `json:"jobsHeld"` // rag-worker: PEL entries; chatbot-api / ws-gateway: in-flight streams
	Error     string  `json:"error,omitempty"`
}

type result struct {
	Exp         string                      `json:"exp"`
	Variant     string                      `json:"variant"`
	Profile     string                      `json:"profile"`
	Run         string                      `json:"run"`
	LoadStartMs int64                       `json:"loadStartMs"`
	LoadEndMs   int64                       `json:"loadEndMs"`
	TailEndMs   int64                       `json:"tailEndMs"`
	Summary     *loadSummary                `json:"summary,omitempty"`
	Coldstart   *coldstartFile              `json:"coldstart,omitempty"`
	Deployments map[string]*deploymentStats `json:"deployments"`
	MaxHPACPU   *float64                    `json:"maxHpaCpuPct,omitempty"`
	Jobs        *jobStats                   `json:"jobs,omitempty"`
	VLLM        *vllmStats                  `json:"vllm,omitempty"`
	Chaos       *chaosInfo                  `json:"chaos,omitempty"`

	requests []requestRecord // from the sibling loadgen.json, loaded for the tables only
}

// requestRecord is one loadgen.json request: t = start, ms since load start.
type requestRecord struct {
	T     int64   `json:"t"`
	Ms    float64 `json:"ms"`
	Class string  `json:"class"`
}

// servingDeployments carry user traffic; their ready pod-seconds are the cost of serving.
// Backends and infra (mock-vllm, redis, prometheus, postgres, floci) are never counted.
var servingDeployments = []string{"chatbot-api", "ws-gateway", "rag-worker"}

// steadyFromMs is where the steady-state window starts: after the 25 s ramp and the first
// scale-out have settled, and after the t=30 s chaos point.
const steadyFromMs = 35_000

// pct matches loadgen's percentile: the value at index (n-1)·p of the sorted sample.
func pct(v []float64, p float64) float64 {
	if len(v) == 0 {
		return 0
	}
	s := slices.Clone(v)
	slices.Sort(s)
	return s[int(float64(len(s)-1)*p)]
}

// steadyWindow returns OK/s and the 200 OK latencies of requests that started at t ≥ 35 s.
func (r result) steadyWindow() (okPerSec float64, lat []float64, ok bool) {
	secs := float64(r.LoadEndMs-r.LoadStartMs-steadyFromMs) / 1000
	if r.requests == nil || secs <= 0 {
		return 0, nil, false
	}
	for _, q := range r.requests {
		if q.T >= steadyFromMs && q.Class == "ok" {
			lat = append(lat, q.Ms)
		}
	}
	return float64(len(lat)) / secs, lat, true
}

// app is the autoscaled deployment the run's replica columns describe.
func (r result) app() string {
	for _, name := range appDeployments {
		if r.Deployments[name] != nil {
			return name
		}
	}
	return ""
}

type sample struct {
	ms     int64
	ready  int
	hpaCPU float64
	hasCPU bool
}

func main() {
	resultDir := flag.String("result", "", "run directory to summarise into result.json")
	promURL := flag.String("prom", "", "Prometheus base URL; with -result, query vLLM queue stats for the load window into vllm.json")
	flag.Parse()
	var err error
	switch {
	case *resultDir != "":
		err = writeResult(*resultDir, *promURL)
	case flag.NArg() == 1:
		err = printTables(os.Stdout, flag.Arg(0))
	default:
		err = errors.New("usage: benchsum -result <run-dir> [-prom URL] | benchsum <results/exp-dir>")
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "benchsum:", err)
		os.Exit(1)
	}
}

func readJSON(path string, v any) error {
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	return json.Unmarshal(data, v)
}

// readOptionalJSON reads path into v, reporting false when the file does not exist.
func readOptionalJSON(path string, v any) (bool, error) {
	err := readJSON(path, v)
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("%s: %w", path, err)
	}
	return true, nil
}

func writeJSON(path string, v any) error {
	data, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, append(data, '\n'), 0o644)
}

func writeResult(dir, promURL string) error {
	abs, err := filepath.Abs(dir)
	if err != nil {
		return err
	}
	parts := strings.Split(filepath.Clean(abs), string(filepath.Separator))
	if len(parts) < 4 {
		return fmt.Errorf("%s: want .../<exp>/<variant>/<profile>/run-<n>", dir)
	}
	n := len(parts)
	res := result{Exp: parts[n-4], Variant: parts[n-3], Profile: parts[n-2], Run: strings.TrimPrefix(parts[n-1], "run-")}

	var lg loadgenFile
	var cs coldstartFile
	switch err := readJSON(filepath.Join(dir, "loadgen.json"), &lg); {
	case err == nil:
		res.Summary = &lg.Summary
		res.LoadStartMs, res.LoadEndMs = lg.StartedAt.UnixMilli(), lg.EndedAt.UnixMilli()
	case errors.Is(err, os.ErrNotExist):
		if err := readJSON(filepath.Join(dir, "coldstart.json"), &cs); err != nil {
			return fmt.Errorf("%s: neither loadgen.json nor a readable coldstart.json: %w", dir, err)
		}
		if len(cs.Requests) == 0 {
			return fmt.Errorf("%s: coldstart.json has no requests", dir)
		}
		res.Coldstart = &cs
		res.LoadStartMs, res.LoadEndMs = cs.Requests[0].StartMs, cs.Requests[len(cs.Requests)-1].EndMs
	default:
		return err
	}

	samples, err := readSamples(filepath.Join(dir, "samples.csv"))
	if err != nil {
		return err
	}
	res.TailEndMs = res.LoadEndMs
	for _, ss := range samples {
		if last := ss[len(ss)-1].ms; last > res.TailEndMs {
			res.TailEndMs = last
		}
	}

	res.Deployments = make(map[string]*deploymentStats, len(samples))
	inWindow := 0
	for name, ss := range samples {
		st := &deploymentStats{
			PodSecondsLoad: podSeconds(ss, res.LoadStartMs, res.LoadEndMs),
			PodSecondsTail: podSeconds(ss, res.LoadEndMs, res.TailEndMs),
		}
		for _, s := range ss {
			if s.ms < res.LoadStartMs {
				continue
			}
			st.samplesInWindow++
			if s.ready > st.MaxReady {
				st.MaxReady = s.ready
				st.TimeToMaxSec = float64(s.ms-res.LoadStartMs) / 1000
			}
			if s.hasCPU && (res.MaxHPACPU == nil || s.hpaCPU > *res.MaxHPACPU) {
				v := s.hpaCPU
				res.MaxHPACPU = &v
			}
		}
		inWindow += st.samplesInWindow
		res.Deployments[name] = st
	}
	if inWindow == 0 {
		return fmt.Errorf("%s: samples.csv has no samples inside the load window", dir)
	}

	var jobs jobStats
	if ok, err := readOptionalJSON(filepath.Join(dir, "jobs.json"), &jobs); err != nil {
		return err
	} else if ok {
		if err := groupMaxima(filepath.Join(dir, "groups.csv"), res.LoadStartMs, &jobs); err != nil {
			return err
		}
		res.Jobs = &jobs
	}

	var chaos chaosInfo
	if ok, err := readOptionalJSON(filepath.Join(dir, "chaos.json"), &chaos); err != nil {
		return err
	} else if ok {
		if chaos.AtMs > 0 {
			chaos.OffsetSec = float64(chaos.AtMs-res.LoadStartMs) / 1000
		}
		res.Chaos = &chaos
	}

	vllmPath := filepath.Join(dir, "vllm.json")
	if promURL != "" && res.Summary != nil {
		st, err := queryVLLM(promURL, res.LoadStartMs, res.LoadEndMs)
		if err != nil {
			return err
		}
		if err := writeJSON(vllmPath, st); err != nil {
			return err
		}
	}
	var vllm vllmStats
	if ok, err := readOptionalJSON(vllmPath, &vllm); err != nil {
		return err
	} else if ok {
		res.VLLM = &vllm
	}

	return writeJSON(filepath.Join(dir, "result.json"), res)
}

// groupMaxima folds the epoch_ms,lag,pending rows of groups.csv from loadStart on into jobs.
func groupMaxima(path string, loadStartMs int64, jobs *jobStats) error {
	f, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer f.Close()
	r := csv.NewReader(f)
	r.FieldsPerRecord = -1
	for {
		rec, err := r.Read()
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return fmt.Errorf("%s: %w", path, err)
		}
		if len(rec) < 3 || rec[0] == "epoch_ms" {
			continue
		}
		ms, err := strconv.ParseInt(rec[0], 10, 64)
		if err != nil || ms < loadStartMs {
			continue
		}
		lag, _ := strconv.Atoi(rec[1]) // empty lag (group not yet readable) counts as 0
		pending, _ := strconv.Atoi(rec[2])
		jobs.MaxLag = max(jobs.MaxLag, lag)
		jobs.MaxPending = max(jobs.MaxPending, pending)
	}
}

// queryVLLM reads the vLLM scheduler queue over [from, to] from Prometheus at a 2 s step.
func queryVLLM(base string, fromMs, toMs int64) (vllmStats, error) {
	series := func(query string) ([]float64, error) {
		q := url.Values{
			"query": {query},
			"start": {strconv.FormatFloat(float64(fromMs)/1000, 'f', 3, 64)},
			"end":   {strconv.FormatFloat(float64(toMs)/1000, 'f', 3, 64)},
			"step":  {"2"},
		}
		client := &http.Client{Timeout: 15 * time.Second}
		resp, err := client.Get(strings.TrimRight(base, "/") + "/api/v1/query_range?" + q.Encode())
		if err != nil {
			return nil, fmt.Errorf("prometheus %s: %w", query, err)
		}
		defer resp.Body.Close()
		var body struct {
			Status string `json:"status"`
			Error  string `json:"error"`
			Data   struct {
				Result []struct {
					Values [][2]any `json:"values"`
				} `json:"result"`
			} `json:"data"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
			return nil, fmt.Errorf("prometheus %s: %w", query, err)
		}
		if body.Status != "success" {
			return nil, fmt.Errorf("prometheus %s: %s", query, body.Error)
		}
		var out []float64
		for _, s := range body.Data.Result {
			for _, v := range s.Values {
				str, _ := v[1].(string)
				if x, err := strconv.ParseFloat(str, 64); err == nil {
					out = append(out, x)
				}
			}
		}
		return out, nil
	}
	var st vllmStats
	waiting, err := series(`sum(vllm_num_requests_waiting{app="mock-vllm"})`)
	if err != nil {
		return st, err
	}
	running, err := series(`sum(vllm_num_requests_running{app="mock-vllm"})`)
	if err != nil {
		return st, err
	}
	podWaiting, err := series(`max(vllm_num_requests_waiting{app="mock-vllm"})`)
	if err != nil {
		return st, err
	}
	if len(waiting) > 0 {
		st.MaxWaiting = slices.Max(waiting)
		var sum float64
		for _, w := range waiting {
			sum += w
		}
		st.MeanWaiting = sum / float64(len(waiting))
	}
	if len(running) > 0 {
		st.MaxRunning = slices.Max(running)
	}
	if len(podWaiting) > 0 {
		st.MaxPodWaiting = slices.Max(podWaiting)
	}
	return st, nil
}

// readSamples parses epoch_ms,deployment,replicas,readyReplicas,hpaCpuPct rows, grouped by deployment and sorted by time.
func readSamples(path string) (map[string][]sample, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	r := csv.NewReader(f)
	r.FieldsPerRecord = -1
	out := map[string][]sample{}
	for {
		rec, err := r.Read()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, fmt.Errorf("%s: %w", path, err)
		}
		if len(rec) < 4 || rec[0] == "epoch_ms" {
			continue
		}
		ms, err := strconv.ParseInt(rec[0], 10, 64)
		if err != nil {
			return nil, fmt.Errorf("%s: bad epoch_ms %q", path, rec[0])
		}
		s := sample{ms: ms}
		if rec[3] != "" {
			if s.ready, err = strconv.Atoi(rec[3]); err != nil {
				return nil, fmt.Errorf("%s: bad readyReplicas %q", path, rec[3])
			}
		}
		if len(rec) > 4 && rec[4] != "" {
			if s.hpaCPU, err = strconv.ParseFloat(rec[4], 64); err == nil {
				s.hasCPU = true
			}
		}
		out[rec[1]] = append(out[rec[1]], s)
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("%s: no samples", path)
	}
	for _, ss := range out {
		sort.Slice(ss, func(a, b int) bool { return ss[a].ms < ss[b].ms })
	}
	return out, nil
}

// podSeconds integrates ready replicas over [from, to), holding each sample until the next one.
func podSeconds(ss []sample, from, to int64) float64 {
	var total float64
	for i, s := range ss {
		end := to
		if i+1 < len(ss) {
			end = min(ss[i+1].ms, to)
		}
		start := max(s.ms, from)
		if end > start {
			total += float64(s.ready) * float64(end-start) / 1000
		}
	}
	return total
}

func median(v []float64) float64 {
	s := slices.Clone(v)
	slices.Sort(s)
	n := len(s)
	if n == 0 {
		return 0
	}
	if n%2 == 1 {
		return s[n/2]
	}
	return (s[n/2-1] + s[n/2]) / 2
}

// cell renders "median (min–max)" over runs, or the single value when all runs agree.
func cell(v []float64, decimals int) string {
	if len(v) == 0 {
		return "–"
	}
	f := func(x float64) string { return strconv.FormatFloat(x, 'f', decimals, 64) }
	lo, hi := slices.Min(v), slices.Max(v)
	if lo == hi {
		return f(lo)
	}
	return fmt.Sprintf("%s (%s–%s)", f(median(v)), f(lo), f(hi))
}

// family groups profiles that share a table: steady and steady-u64, chaos-kill-<target>, ...
func family(profile string) string {
	for _, f := range []string{"chaos-kill", "chaos-grace"} {
		if strings.HasPrefix(profile, f) {
			return f
		}
	}
	f, _, _ := strings.Cut(profile, "-")
	return f
}

var familyOrder = []string{"steady", "burst0", "burst", "chaos-kill", "chaos-grace"}

// column is one optional table column: get returns a run's value, false when the run has none.
type column struct {
	header   string
	decimals int
	get      func(r result) (float64, bool)
}

func summaryCol(header string, get func(s *loadSummary) float64) column {
	return column{header: header, get: func(r result) (float64, bool) {
		if r.Summary == nil {
			return 0, false
		}
		return get(r.Summary), true
	}}
}

func appCol(header string, decimals int, get func(d *deploymentStats) float64) column {
	return column{header: header, decimals: decimals, get: func(r result) (float64, bool) {
		d := r.Deployments[r.app()]
		if d == nil {
			return 0, false
		}
		return get(d), true
	}}
}

func jobsCol(header string, get func(j *jobStats) float64) column {
	return column{header: header, get: func(r result) (float64, bool) {
		if r.Jobs == nil {
			return 0, false
		}
		return get(r.Jobs), true
	}}
}

func vllmCol(header string, decimals int, get func(v *vllmStats) float64) column {
	return column{header: header, decimals: decimals, get: func(r result) (float64, bool) {
		if r.VLLM == nil {
			return 0, false
		}
		return get(r.VLLM), true
	}}
}

func printTables(w io.Writer, expDir string) error {
	paths, err := filepath.Glob(filepath.Join(expDir, "*", "*", "run-*", "result.json"))
	if err != nil {
		return err
	}
	if len(paths) == 0 {
		return fmt.Errorf("no */*/run-*/result.json under %s", expDir)
	}
	type key struct{ variant, profile string }
	groups := map[key][]result{}
	for _, p := range paths {
		var r result
		if err := readJSON(p, &r); err != nil {
			return fmt.Errorf("%s: %w", p, err)
		}
		if r.Summary != nil {
			var lg struct {
				Requests []requestRecord `json:"requests"`
			}
			if ok, err := readOptionalJSON(filepath.Join(filepath.Dir(p), "loadgen.json"), &lg); err != nil {
				return err
			} else if ok {
				r.requests = lg.Requests
				if r.requests == nil {
					r.requests = []requestRecord{}
				}
			}
		}
		k := key{r.Variant, r.Profile}
		groups[k] = append(groups[k], r)
	}
	keys := make([]key, 0, len(groups))
	for k := range groups {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(a, b int) bool {
		if keys[a].profile != keys[b].profile {
			return keys[a].profile < keys[b].profile
		}
		return keys[a].variant < keys[b].variant
	})

	exp := filepath.Base(filepath.Clean(expDir))
	families := map[string][]key{}
	var coldKeys []key
	for _, k := range keys {
		if groups[k][0].Coldstart != nil {
			coldKeys = append(coldKeys, k)
			continue
		}
		f := family(k.profile)
		families[f] = append(families[f], k)
	}
	var famNames []string
	for f := range families {
		famNames = append(famNames, f)
	}
	sort.Slice(famNames, func(a, b int) bool {
		ia, ib := slices.Index(familyOrder, famNames[a]), slices.Index(familyOrder, famNames[b])
		if ia < 0 {
			ia = len(familyOrder)
		}
		if ib < 0 {
			ib = len(familyOrder)
		}
		if ia != ib {
			return ia < ib
		}
		return famNames[a] < famNames[b]
	})

	for _, fam := range famNames {
		fkeys := families[fam]
		var runs []result
		for _, k := range fkeys {
			runs = append(runs, groups[k]...)
		}
		has := func(pred func(r result) bool) bool { return slices.ContainsFunc(runs, pred) }

		cols := []column{summaryCol("OK", func(s *loadSummary) float64 { return float64(s.OK) })}
		// Error classes that are non-zero anywhere in the family get a column.
		var shown []string
		for _, cls := range errorClasses {
			if has(func(r result) bool { return r.Summary != nil && r.Summary.Errors[cls] > 0 }) {
				shown = append(shown, cls)
				cols = append(cols, summaryCol(cls, func(s *loadSummary) float64 { return float64(s.Errors[cls]) }))
			}
		}
		if strings.HasPrefix(fam, "burst") {
			cols = append(cols, column{header: "OK/s", decimals: 1, get: func(r result) (float64, bool) {
				secs := float64(r.LoadEndMs-r.LoadStartMs) / 1000
				if r.Summary == nil || secs <= 0 {
					return 0, false
				}
				return float64(r.Summary.OK) / secs, true
			}})
		}
		cols = append(cols,
			summaryCol("P50 ms", func(s *loadSummary) float64 { return s.P50Ms }),
			summaryCol("P95 ms", func(s *loadSummary) float64 { return s.P95Ms }),
			summaryCol("P99 ms", func(s *loadSummary) float64 { return s.P99Ms }),
		)
		burst := strings.HasPrefix(fam, "burst")
		if burst {
			// Latency of every request, errors included: a fast 504 must not read as a fast answer.
			allPct := func(p float64) func(r result) (float64, bool) {
				return func(r result) (float64, bool) {
					if len(r.requests) == 0 {
						return 0, false
					}
					ms := make([]float64, len(r.requests))
					for i, q := range r.requests {
						ms[i] = q.Ms
					}
					return pct(ms, p), true
				}
			}
			cols = append(cols,
				column{header: "P50 all ms", get: allPct(0.50)},
				column{header: "P99 all ms", get: allPct(0.99)},
			)
		}
		steady := fam == "steady" || strings.HasPrefix(fam, "chaos-")
		if steady {
			windowPct := func(p float64) func(r result) (float64, bool) {
				return func(r result) (float64, bool) {
					_, lat, ok := r.steadyWindow()
					if !ok || len(lat) == 0 {
						return 0, false
					}
					return pct(lat, p), true
				}
			}
			cols = append(cols,
				column{header: "OK/s ≥35s", decimals: 1, get: func(r result) (float64, bool) {
					perSec, _, ok := r.steadyWindow()
					return perSec, ok
				}},
				column{header: "P50 ≥35s", get: windowPct(0.50)},
				column{header: "P99 ≥35s", get: windowPct(0.99)},
			)
		}
		if has(func(r result) bool {
			return r.Jobs != nil || (r.Summary != nil && r.Summary.ResetStreams+r.Summary.DuplicateStreams > 0)
		}) {
			cols = append(cols,
				summaryCol("reset streams", func(s *loadSummary) float64 { return float64(s.ResetStreams) }),
				summaryCol("dup streams", func(s *loadSummary) float64 { return float64(s.DuplicateStreams) }),
			)
		}
		if has(func(r result) bool { return r.Chaos != nil }) {
			cols = append(cols, column{header: "victim held", get: func(r result) (float64, bool) {
				if r.Chaos == nil || r.Chaos.JobsHeld == nil {
					return 0, false
				}
				return float64(*r.Chaos.JobsHeld), true
			}})
		}
		if has(func(r result) bool { return r.Jobs != nil }) {
			cols = append(cols,
				jobsCol("jobs added", func(j *jobStats) float64 { return float64(j.Added) }),
				jobsCol("stuck after drain", func(j *jobStats) float64 { return float64(j.PendingAfterDrain + j.LagAfterDrain) }),
				jobsCol("max lag", func(j *jobStats) float64 { return float64(j.MaxLag) }),
			)
		}
		if has(func(r result) bool { return r.VLLM != nil }) {
			cols = append(cols,
				vllmCol("vLLM wait max", 0, func(v *vllmStats) float64 { return v.MaxWaiting }),
				vllmCol("vLLM wait mean", 1, func(v *vllmStats) float64 { return v.MeanWaiting }),
				vllmCol("vLLM run max", 0, func(v *vllmStats) float64 { return v.MaxRunning }),
				vllmCol("pod wait max", 0, func(v *vllmStats) float64 { return v.MaxPodWaiting }),
			)
		}
		cols = append(cols,
			appCol("max replicas", 0, func(d *deploymentStats) float64 { return float64(d.MaxReady) }),
			appCol("t→max s", 0, func(d *deploymentStats) float64 { return d.TimeToMaxSec }),
			appCol("pod-s load", 0, func(d *deploymentStats) float64 { return d.PodSecondsLoad }),
			appCol("pod-s tail", 0, func(d *deploymentStats) float64 { return d.PodSecondsTail }),
			column{header: "total pod-s load", get: func(r result) (float64, bool) {
				var sum float64
				found := false
				for _, name := range servingDeployments {
					if d := r.Deployments[name]; d != nil {
						sum += d.PodSecondsLoad
						found = true
					}
				}
				return sum, found
			}},
		)
		if has(func(r result) bool { return r.MaxHPACPU != nil }) {
			cols = append(cols, column{header: "max HPA CPU %", get: func(r result) (float64, bool) {
				if r.MaxHPACPU == nil {
					return 0, false
				}
				return *r.MaxHPACPU, true
			}})
		}

		fmt.Fprintf(w, "## %s: %s (median (min–max) over runs; replica columns are the row's app)\n\n", exp, fam)
		header := []string{"variant", "profile", "app", "runs"}
		for _, c := range cols {
			header = append(header, c.header)
		}
		fmt.Fprintf(w, "| %s |\n|%s\n", strings.Join(header, " | "), strings.Repeat("---|", len(header)))
		for _, k := range fkeys {
			rs := groups[k]
			row := []string{k.variant, k.profile, rs[0].app(), strconv.Itoa(len(rs))}
			for _, c := range cols {
				var v []float64
				for _, r := range rs {
					if x, ok := c.get(r); ok {
						v = append(v, x)
					}
				}
				row = append(row, cell(v, c.decimals))
			}
			fmt.Fprintf(w, "| %s |\n", strings.Join(row, " | "))
		}
		fmt.Fprintln(w)
		if len(shown) < len(errorClasses) {
			fmt.Fprintln(w, "Error classes without a column were 0 in every run of this table.")
		}
		fmt.Fprintf(w, "P50/P95/P99 ms count 200 OK only.")
		if burst {
			fmt.Fprintf(w, " \"all\" counts every request, errors included.")
		}
		if steady {
			fmt.Fprintf(w, " \"≥35s\" columns use only requests that started at t ≥ 35 s (load start = 0).")
		}
		fmt.Fprintf(w, "\ntotal pod-s load = ready pod-seconds during the load of %s (whichever the variant runs).\n", strings.Join(servingDeployments, " + "))
		if has(func(r result) bool { return r.Chaos != nil }) {
			fmt.Fprintln(w)
			for _, k := range fkeys {
				for _, r := range groups[k] {
					if c := r.Chaos; c != nil {
						if c.Error != "" {
							fmt.Fprintf(w, "- %s %s run-%s: no pod removed: %s\n", k.variant, k.profile, r.Run, c.Error)
							continue
						}
						fmt.Fprintf(w, "- %s %s run-%s: %s %s at t=%.0fs\n", k.variant, k.profile, r.Run, c.Mode, c.Pod, c.OffsetSec)
					}
				}
			}
		}
		fmt.Fprintln(w)
	}

	if len(coldKeys) > 0 {
		fmt.Fprintf(w, "## %s: coldstart (one request after the app rests at its floor for 10 s)\n\n", exp)
		fmt.Fprintf(w, "| variant | run | N | latencies ms | statuses | median ms |\n|---|---|---|---|---|---|\n")
		for _, k := range coldKeys {
			for _, r := range groups[k] {
				lat := make([]string, len(r.Coldstart.Requests))
				st := make([]string, len(r.Coldstart.Requests))
				for i, q := range r.Coldstart.Requests {
					lat[i] = strconv.FormatFloat(q.Ms, 'f', 0, 64)
					st[i] = strconv.Itoa(q.Status)
				}
				fmt.Fprintf(w, "| %s | %s | %d | %s | %s | %.0f |\n",
					k.variant, r.Run, len(lat), strings.Join(lat, ", "), strings.Join(st, ", "), r.Coldstart.MedianMs)
			}
		}
		fmt.Fprintln(w)
	}
	return nil
}

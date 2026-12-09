// Command benchsum turns bench/run.sh output into numbers.
//
//	benchsum -result <run-dir>   write <run-dir>/result.json from loadgen.json|coldstart.json + samples.csv
//	benchsum <results/exp-dir>   print markdown tables (median and min–max over runs) for one experiment
package main

import (
	"encoding/csv"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
)

// targetDeployment is the autoscaled deployment the tables report on.
const targetDeployment = "chatbot-api"

var errorClasses = []string{
	"http_400", "http_429", "http_502", "http_503", "http_504",
	"http_other", "client_timeout", "conn_error", "stream_error",
}

type loadSummary struct {
	OK        int            `json:"ok"`
	CacheHits int            `json:"cacheHits"`
	Errors    map[string]int `json:"errors"`
	P50Ms     float64        `json:"p50Ms"`
	P95Ms     float64        `json:"p95Ms"`
	P99Ms     float64        `json:"p99Ms"`
	TTFTP50Ms float64        `json:"ttftP50Ms"`
	TTFTP99Ms float64        `json:"ttftP99Ms"`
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
}

type sample struct {
	ms     int64
	ready  int
	hpaCPU float64
	hasCPU bool
}

func main() {
	resultDir := flag.String("result", "", "run directory to summarise into result.json")
	flag.Parse()
	var err error
	switch {
	case *resultDir != "":
		err = writeResult(*resultDir)
	case flag.NArg() == 1:
		err = printTables(os.Stdout, flag.Arg(0))
	default:
		err = errors.New("usage: benchsum -result <run-dir> | benchsum <results/exp-dir>")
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

func writeResult(dir string) error {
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
		res.Deployments[name] = st
	}
	if st := res.Deployments[targetDeployment]; st == nil || st.samplesInWindow == 0 {
		return fmt.Errorf("%s: samples.csv has no %s samples inside the load window", dir, targetDeployment)
	}

	data, err := json.MarshalIndent(res, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, "result.json"), append(data, '\n'), 0o644)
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

	// Error classes that are non-zero anywhere in the experiment get a column.
	var classes []string
	for _, cls := range errorClasses {
		for _, rs := range groups {
			if slices.ContainsFunc(rs, func(r result) bool { return r.Summary != nil && r.Summary.Errors[cls] > 0 }) {
				classes = append(classes, cls)
				break
			}
		}
	}

	exp := filepath.Base(filepath.Clean(expDir))
	var loadKeys, coldKeys []key
	for _, k := range keys {
		if groups[k][0].Coldstart != nil {
			coldKeys = append(coldKeys, k)
		} else {
			loadKeys = append(loadKeys, k)
		}
	}

	if len(loadKeys) > 0 {
		fmt.Fprintf(w, "## %s: load profiles (median (min–max) over runs; %s replicas)\n\n", exp, targetDeployment)
		header := []string{"variant", "profile", "runs", "OK"}
		header = append(header, classes...)
		header = append(header, "P50 ms", "P95 ms", "P99 ms", "max replicas", "t→max s", "pod-s load", "pod-s tail", "max HPA CPU %")
		fmt.Fprintf(w, "| %s |\n|%s\n", strings.Join(header, " | "), strings.Repeat("---|", len(header)))
		for _, k := range loadKeys {
			rs := groups[k]
			col := func(get func(r result) (float64, bool)) []float64 {
				var v []float64
				for _, r := range rs {
					if x, ok := get(r); ok {
						v = append(v, x)
					}
				}
				return v
			}
			sum := func(get func(s *loadSummary) float64) []float64 {
				return col(func(r result) (float64, bool) { return get(r.Summary), true })
			}
			dep := func(get func(d *deploymentStats) float64) []float64 {
				return col(func(r result) (float64, bool) {
					d := r.Deployments[targetDeployment]
					if d == nil {
						return 0, false
					}
					return get(d), true
				})
			}
			row := []string{k.variant, k.profile, strconv.Itoa(len(rs)), cell(sum(func(s *loadSummary) float64 { return float64(s.OK) }), 0)}
			for _, cls := range classes {
				row = append(row, cell(sum(func(s *loadSummary) float64 { return float64(s.Errors[cls]) }), 0))
			}
			row = append(row,
				cell(sum(func(s *loadSummary) float64 { return s.P50Ms }), 0),
				cell(sum(func(s *loadSummary) float64 { return s.P95Ms }), 0),
				cell(sum(func(s *loadSummary) float64 { return s.P99Ms }), 0),
				cell(dep(func(d *deploymentStats) float64 { return float64(d.MaxReady) }), 0),
				cell(dep(func(d *deploymentStats) float64 { return d.TimeToMaxSec }), 0),
				cell(dep(func(d *deploymentStats) float64 { return d.PodSecondsLoad }), 0),
				cell(dep(func(d *deploymentStats) float64 { return d.PodSecondsTail }), 0),
				cell(col(func(r result) (float64, bool) {
					if r.MaxHPACPU == nil {
						return 0, false
					}
					return *r.MaxHPACPU, true
				}), 0),
			)
			fmt.Fprintf(w, "| %s |\n", strings.Join(row, " | "))
		}
		if len(classes) < len(errorClasses) {
			fmt.Fprintf(w, "\nError classes without a column were 0 in every run.\n")
		}
		fmt.Fprintln(w)
	}

	if len(coldKeys) > 0 {
		fmt.Fprintf(w, "## %s: coldstart (one request after %s rests at its floor for 10 s)\n\n", exp, targetDeployment)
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

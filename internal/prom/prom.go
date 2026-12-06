package prom

import (
	"fmt"
	"io"
	"math"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
)

// Counter is a lock-free monotonically increasing Prometheus counter.
type Counter struct {
	name string
	help string
	val  atomic.Uint64
}

func NewCounter(name, help string) *Counter {
	return &Counter{name: name, help: help}
}

func (c *Counter) Inc()             { c.val.Add(1) }
func (c *Counter) Add(delta uint64) { c.val.Add(delta) }
func (c *Counter) Value() uint64    { return c.val.Load() }

// Gauge is a thread-safe floating-point Prometheus gauge.
type Gauge struct {
	name string
	help string
	bits atomic.Uint64
}

func NewGauge(name, help string) *Gauge {
	return &Gauge{name: name, help: help}
}

func (g *Gauge) Set(v float64) {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return
	}
	g.bits.Store(math.Float64bits(v))
}

func (g *Gauge) Value() float64 { return math.Float64frombits(g.bits.Load()) }

func (g *Gauge) Add(delta float64) {
	if math.IsNaN(delta) || math.IsInf(delta, 0) {
		return
	}
	for {
		oldBits := g.bits.Load()
		oldVal := math.Float64frombits(oldBits)
		newVal := oldVal + delta
		if g.bits.CompareAndSwap(oldBits, math.Float64bits(newVal)) {
			return
		}
	}
}

// Registry writes registered gauges and counters in Prometheus text format 0.0.4.
type Registry struct {
	mu       sync.RWMutex
	counters []*Counter
	gauges   []*Gauge
	labels   map[string]string
}

func NewRegistry(staticLabels map[string]string) *Registry {
	cp := make(map[string]string, len(staticLabels))
	for k, v := range staticLabels {
		cp[k] = v
	}
	return &Registry{labels: cp}
}

func (r *Registry) RegisterCounter(c *Counter) *Counter {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.counters = append(r.counters, c)
	return c
}

func (r *Registry) RegisterGauge(g *Gauge) *Gauge {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.gauges = append(r.gauges, g)
	return g
}

func escapeHelp(s string) string {
	s = strings.ReplaceAll(s, `\`, `\\`)
	s = strings.ReplaceAll(s, "\n", `\n`)
	return s
}

func escapeLabelValue(s string) string {
	s = strings.ReplaceAll(s, `\`, `\\`)
	s = strings.ReplaceAll(s, `"`, `\"`)
	s = strings.ReplaceAll(s, "\n", `\n`)
	return s
}

func (r *Registry) labelSuffix() string {
	if len(r.labels) == 0 {
		return ""
	}
	keys := make([]string, 0, len(r.labels))
	for k := range r.labels {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var b strings.Builder
	b.WriteByte('{')
	for i, k := range keys {
		if i > 0 {
			b.WriteByte(',')
		}
		fmt.Fprintf(&b, `%s="%s"`, k, escapeLabelValue(r.labels[k]))
	}
	b.WriteByte('}')
	return b.String()
}

func (r *Registry) WriteText(w io.Writer) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	lbl := r.labelSuffix()

	for _, g := range r.gauges {
		fmt.Fprintf(w, "# HELP %s %s\n", g.name, escapeHelp(g.help))
		fmt.Fprintf(w, "# TYPE %s gauge\n", g.name)
		fmt.Fprintf(w, "%s%s %.6g\n", g.name, lbl, g.Value())
	}
	for _, c := range r.counters {
		fmt.Fprintf(w, "# HELP %s %s\n", c.name, escapeHelp(c.help))
		fmt.Fprintf(w, "# TYPE %s counter\n", c.name)
		fmt.Fprintf(w, "%s%s %d\n", c.name, lbl, c.Value())
	}
}

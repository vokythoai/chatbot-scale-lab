package prom

import (
	"bytes"
	"math"
	"strings"
	"testing"
)

func TestRegistryFormattingAndEscaping(t *testing.T) {
	reg := NewRegistry(map[string]string{
		"pod": `my-"pod"\1`,
	})
	g := reg.RegisterGauge(NewGauge("test_gauge", "line1\nline2"))
	c := reg.RegisterCounter(NewCounter("test_counter", "counter help"))

	g.Set(42.5)
	g.Set(math.NaN()) // Must be ignored rather than corrupting output
	c.Add(3)

	var buf bytes.Buffer
	reg.WriteText(&buf)
	out := buf.String()

	if !strings.Contains(out, `# HELP test_gauge line1\nline2`) {
		t.Fatalf("expected escaped HELP newline, got:\n%s", out)
	}
	if !strings.Contains(out, `test_gauge{pod="my-\"pod\"\\1"} 42.5`) {
		t.Fatalf("expected Prometheus-escaped label value, got:\n%s", out)
	}
	if !strings.Contains(out, `test_counter{pod="my-\"pod\"\\1"} 3`) {
		t.Fatalf("expected counter value 3, got:\n%s", out)
	}
}

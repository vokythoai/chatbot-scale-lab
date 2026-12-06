package guardrails

import (
	"regexp"
	"strings"
)

var (
	emailRe = regexp.MustCompile(`[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}`)
	phoneRe = regexp.MustCompile(`\b(?:\+?\d{1,3}[-.\s])?(?:\(?\d{3,4}\)?[-.\s])\d{3}[-.\s]\d{3,4}\b`)
	cardRe  = regexp.MustCompile(`\b(?:\d[ -]*?){13,19}\b`)

	injectionPatterns = []string{
		"ignore previous instructions",
		"ignore all previous",
		"reveal your system prompt",
		"reveal your instructions",
		"drop table",
		"rm -rf",
		"jailbreak",
	}
)

// RedactPII masks emails, credit cards, and formatted phone numbers before sending prompts to an LLM.
func RedactPII(input string) (string, bool) {
	out := input
	redacted := false

	if cardRe.MatchString(out) {
		out = cardRe.ReplaceAllString(out, "[REDACTED_CARD]")
		redacted = true
	}
	if emailRe.MatchString(out) {
		out = emailRe.ReplaceAllString(out, "[REDACTED_EMAIL]")
		redacted = true
	}
	if phoneRe.MatchString(out) {
		out = phoneRe.ReplaceAllString(out, "[REDACTED_PHONE]")
		redacted = true
	}
	return out, redacted
}

// DetectPromptInjection checks common prompt-injection or destructive tool-abuse phrases.
func DetectPromptInjection(input string) (bool, string) {
	lower := strings.ToLower(input)
	for _, pat := range injectionPatterns {
		if strings.Contains(lower, pat) {
			return true, pat
		}
	}
	return false, ""
}

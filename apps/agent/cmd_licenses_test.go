package main

import (
	"os"
	"regexp"
	"strings"
	"testing"
)

// A module that is added or updated brings its licence text along.
func TestEveryModuleHasItsLicence(t *testing.T) {
	mod, err := os.ReadFile("go.mod")
	if err != nil {
		t.Fatal(err)
	}
	mods := regexp.MustCompile(`(?m)^(?:require)?\s+(\S+\.\S+/\S+ v\S+)`).FindAllStringSubmatch(string(mod), -1)
	if len(mods) < 8 {
		t.Fatalf("read only %d modules from go.mod", len(mods))
	}
	for _, m := range mods {
		if !strings.Contains(licenses, "\n"+m[1]+"\n") {
			t.Errorf("%s is not in third-party.txt: node tooling/attribution/notices.mjs --write agent", m[1])
		}
	}
	for _, s := range []string{"The Go standard library and runtime", "GNU AFFERO GENERAL PUBLIC LICENSE", "END OF TERMS AND CONDITIONS"} {
		if !strings.Contains(licenses, s) {
			t.Errorf("third-party.txt has no %q", s)
		}
	}
}

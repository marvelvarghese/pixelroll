// Package version says which build this is. The release workflow sets the
// variables with -ldflags; a build without them is a development build.
package version

import (
	"strconv"
	"strings"
)

// Dev is the version of a build that did not come from a release.
const Dev = "0.0.0-dev"

var (
	// Version is X.Y.Z in a release.
	Version = Dev
	// Commit is the source the build was made from.
	Commit = "unknown"
	// UpdateURL is where the signed list of the newest release is.
	UpdateURL = ""
	// UpdateKey is the Ed25519 public key (base64) that list must be signed
	// with. While it is empty this build never updates itself.
	UpdateKey = ""
)

// Parse reads X.Y.Z, and nothing looser: a version that is not one is never newer.
func Parse(s string) (v [3]int, ok bool) {
	parts := strings.Split(s, ".")
	if len(parts) != 3 {
		return v, false
	}
	for i, p := range parts {
		n, err := strconv.Atoi(p)
		if err != nil || n < 0 || strconv.Itoa(n) != p {
			return v, false
		}
		v[i] = n
	}
	return v, true
}

// Newer reports whether a is a later release than b.
func Newer(a, b string) bool {
	x, ok := Parse(a)
	y, ok2 := Parse(b)
	if !ok || !ok2 {
		return false
	}
	for i := range x {
		if x[i] != y[i] {
			return x[i] > y[i]
		}
	}
	return false
}

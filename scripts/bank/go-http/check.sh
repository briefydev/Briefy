#!/bin/sh
# Hidden check: a test file the worker never saw, added to a copy of its work, then the whole package's tests.
W=$1; T=$(mktemp -d)
cp -R "$W/." "$T/" && rm -rf "$T/.git"
cat > "$T/zz_hidden_bank_test.go" <<'GO'
package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func hit(path string) (*httptest.ResponseRecorder, map[string]any) {
	r := httptest.NewRecorder()
	NewMux().ServeHTTP(r, httptest.NewRequest(http.MethodGet, path, nil))
	var body map[string]any
	_ = json.Unmarshal(r.Body.Bytes(), &body)
	return r, body
}

func TestHiddenBank(t *testing.T) {
	r, b := hit("/health")
	if r.Code != 200 || b["status"] != "ok" || !strings.HasPrefix(r.Header().Get("Content-Type"), "application/json") {
		t.Fatalf("/health: %d %v %q", r.Code, b, r.Header().Get("Content-Type"))
	}
	r, b = hit("/sum?a=-7&b=12")
	if r.Code != 200 || b["sum"] != float64(5) || !strings.HasPrefix(r.Header().Get("Content-Type"), "application/json") {
		t.Fatalf("/sum: %d %v", r.Code, b)
	}
	for _, p := range []string{"/sum?a=1", "/sum?a=x&b=2", "/sum?a=1.5&b=2"} {
		if r, _ := hit(p); r.Code != 400 {
			t.Fatalf("%s: %d, wanted 400", p, r.Code)
		}
	}
}
GO
(cd "$T" && GOFLAGS=-mod=mod GOPROXY=off go test ./... > "$T/out" 2>&1)
code=$?
[ "$code" = 0 ] || { tail -n 30 "$T/out"; exit 1; }

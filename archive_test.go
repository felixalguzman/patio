package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestTimeline(t *testing.T) {
	data := buildTimeline([]interval{{40, 50, 128}, {11, 20, 512 | 1024}, {1, 10, 512}, {18, 21, 4}}, []interval{{10, 19, 0}, {12, 19, 0}, {10, 20, 0}})
	if fmt.Sprint(data.Coverage) != "[[1 21] [40 50]]" {
		t.Fatal(data)
	}
	for kind, want := range map[string]string{"person": "[[19 19] [20 20]]", "motion": "[[18 21]]", "line": "[[1 20]]", "intrusion": "[[11 20]]"} {
		if fmt.Sprint(data.Tags[kind]) != want {
			t.Fatal(kind, data.Tags)
		}
	}
}

func TestArchiveAuthorizationAndBounds(t *testing.T) {
	key := strings.Repeat("a", 32)
	h := handler(key, false, Config{Cameras: []Camera{{Channel: 2, Name: "Test"}}})
	for _, test := range []struct {
		path   string
		auth   bool
		status int
	}{
		{"play/2?from=1&to=3", false, 401}, {"thumb/2?from=1&to=3", false, 401},
		{"play/2?from=1&to=602", true, 400}, {"thumb/2?from=1&to=5", true, 400},
		{"play/2?from=1&to=61&download=1", true, 400}, {"thumb/3?from=1&to=3", true, 400},
		{"day/2?from=1&to=3", false, 401}, {"clip/2?from=1&to=3", false, 401},
		{"clip/2?from=1&to=62", true, 400}, {"clip/2?from=10&to=1", true, 400},
		{"clip/3?from=1&to=3", true, 400}, {"day/2?from=1&to=99999", true, 400},
		{"day/2?from=wrong&to=3", true, 400}, {"day/3?from=1&to=3", true, 400},
	} {
		req := httptest.NewRequest("GET", "/archive/"+test.path, nil)
		if test.auth {
			req.AddCookie(&http.Cookie{Name: "patio", Value: key})
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != test.status {
			t.Errorf("%s got %d", test.path, w.Code)
		}
	}
}

func TestArchiveSplitAndUnavailablePeople(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" {
			t.Error("write")
		}
		q := r.URL.Query()
		if strings.HasSuffix(r.URL.Path, "Target") {
			if q.Get("Types") != "8" {
				t.Error("wrong target")
			}
			http.Error(w, "not supported", 404)
			return
		}
		rows := []interval{{1, 500, 512}}
		if q.Get("Begin") == "10" && q.Get("End") == "200" {
			rows = make([]interval, 100)
		}
		json.NewEncoder(w).Encode(map[string]any{"Response": map[string]any{"ResponseCode": 0, "Data": map[string]any{"Nums": len(rows), "RecordInfos": rows}}})
	}))
	defer server.Close()
	a := newArchive(Config{Host: strings.TrimPrefix(server.URL, "http://"), Cameras: []Camera{{Channel: 2, Name: "Test"}}})
	r := httptest.NewRequest("GET", "/?from=10&to=200", nil)
	r.SetPathValue("channel", "2")
	r.SetPathValue("kind", "day")
	w := httptest.NewRecorder()
	a.query(w, r)
	var data timeline
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &data) != nil || !data.PeopleUnavailable || fmt.Sprint(data.Coverage) != "[[10 200]]" {
		t.Fatal(w.Code, w.Body)
	}
	if _, err := a.records(context.Background(), 2, 10, 200, false, 7); err == nil {
		t.Fatal("unbounded pagination")
	}
}

func TestReplayPriority(t *testing.T) {
	a := newArchive(Config{})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	if !a.reserve(ctx, cancel) || a.reserve(ctx, cancel) {
		t.Fatal("expected one thumbnail")
	}
	done := make(chan bool, 1)
	go func() { done <- a.reserve(context.Background(), nil) }()
	select {
	case <-ctx.Done():
		a.release(true)
	case <-done:
		t.Fatal("thumbnail was not preempted")
	}
	if !<-done || a.reserve(context.Background(), cancel) {
		t.Fatal("playback lost priority")
	}
	a.release(false)
}

func TestGroupedReplayBound(t *testing.T) {
	c := Camera{Groups: []string{"Area"}}
	a := newArchive(Config{Cameras: []Camera{c, c, c, c}})
	if cap(a.slots) != 3 {
		t.Fatal("expected three slots")
	}
	for range 3 {
		if !a.reserve(context.Background(), nil) {
			t.Fatal("missing playback slot")
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if a.reserve(ctx, nil) {
		t.Fatal("fourth session admitted")
	}
	a.release(false)
	if a.reserve(ctx, cancel) {
		t.Fatal("thumbnail during replay")
	}
	a.release(false)
	a.release(false)
}

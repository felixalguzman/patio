package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestViewer(t *testing.T) {
	cams := []Camera{{2, "Sample"}}
	h := handler(strings.Repeat("x", 30), true, cams)
	for _, path := range []string{"/view/2sd", "/session", "/camera.json", "/key", "/relay.yaml", "/api/streams"} {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest("GET", path, nil)
		h.ServeHTTP(rec, req)
		if rec.Code < 400 {
			t.Fatal(path)
		}
	}
	r := httptest.NewRequest("POST", "/login", nil)
	r.Header.Set("X-Patio", strings.Repeat("x", 30))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, r)
	if rec.Code != 204 {
		t.Fatal(rec.Code)
	}
	cookie := rec.Result().Cookies()[0]
	if !cookie.HttpOnly || !cookie.Secure || cookie.SameSite != http.SameSiteStrictMode {
		t.Fatal("cookie")
	}
	for _, name := range []string{"8hd", "2raw", "2sd?invalid", "1hd", "4exec"} {
		if allows(cams, name) {
			t.Fatal(name)
		}
	}
}

func TestCameraConfig(t *testing.T) {
	c := Config{Host: "192.0.2.10", Username: "demo", Password: "demo", Cameras: []Camera{{1, "One"}, {8, "Eight"}}}
	if c.validate() != nil || !allows(c.Cameras, "8hd") || allows(c.Cameras, "2sd") {
		t.Fatal("channel selection")
	}
	t.Chdir(t.TempDir())
	t.Setenv("PATIO_ENCODER", "cpu")
	data, err := config(c)
	if err != nil || strings.Contains(string(data), "demo") || !strings.Contains(string(data), "source-8sd.ffconcat") {
		t.Fatal("invalid relay config")
	}
	for _, ch := range []int{1, 0, 65} {
		c.Cameras[1].Channel = ch
		if c.validate() == nil {
			t.Errorf("accepted channel %d", ch)
		}
	}
}
func TestPrivateSession(t *testing.T) {
	key := strings.Repeat("x", 32)
	h := handler(key, false, []Camera{{1, "Sample"}})
	for _, tc := range []struct {
		path, method string
		auth         bool
		want         int
	}{
		{"/session", "GET", false, 401}, {"/session", "GET", true, 200},
		{"/view/1sd", "POST", false, 401}, {"/view/7sd", "POST", true, 400},
	} {
		r := httptest.NewRequest(tc.method, tc.path, strings.NewReader("v=0"))
		r.Header.Set("Content-Type", "application/sdp")
		if tc.auth {
			r.AddCookie(&http.Cookie{Name: "patio", Value: key})
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != tc.want || strings.Contains(w.Body.String(), key) {
			t.Errorf("%v got %d", tc, w.Code)
		}
	}
}

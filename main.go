package main

import (
	"crypto/rand"
	"crypto/subtle"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"strings"
	"syscall"
	"time"
)

//go:embed web
var files embed.FS

type Camera struct {
	Groups  []string `json:"groups,omitempty"`
	Channel int      `json:"channel"`
	Name    string   `json:"name"`
	Mirror  bool     `json:"mirror,omitempty"`
}
type Config struct {
	Host, Username, Password string
	Cameras                  []Camera
	FrameRate                int `json:"frameRate"`
}

func (c Config) validate() error {
	if net.ParseIP(c.Host).To4() == nil || c.Password == "" || c.Username == "" || len(c.Cameras) == 0 {
		return errors.New("supply an IPv4 address, credentials and cameras")
	}
	if c.FrameRate < 0 || c.FrameRate > 60 {
		return errors.New("invalid frameRate")
	}
	seen := map[int]bool{}
	for _, cam := range c.Cameras {
		if cam.Channel < 1 || cam.Channel > 64 || seen[cam.Channel] || strings.TrimSpace(cam.Name) == "" {
			return errors.New("each camera needs a name and unique channel from 1 to 64")
		}
		seen[cam.Channel] = true
	}
	return nil
}
func allows(cams []Camera, id string) bool {
	for _, cam := range cams {
		if id == fmt.Sprint(cam.Channel, "sd") || id == fmt.Sprint(cam.Channel, "hd") {
			return true
		}
	}
	return false
}
func encoderFlags(mode string) (string, string, error) {
	if mode == "" || mode == "cpu" {
		return "", "-c:v libx264 -preset ultrafast -tune zerolatency -threads 2 -pix_fmt yuv420p", nil
	}
	return hardwareEncoder(mode)
}
func config(c Config) ([]byte, error) {
	input, encoder, err := encoderFlags(os.Getenv("PATIO_ENCODER"))
	if err != nil {
		return nil, err
	}
	// A short probe can return an invalid nominal rate for RTSP. Pass the
	// known camera rate to the encoder and normalize outgoing timestamps.
	rateFlags := ""
	if os.Getenv("PATIO_ENCODER") == "qsv" {
		input += " -readrate 1 -readrate_initial_burst 0.001 -readrate_catchup 1.15"
	}
	if c.FrameRate > 0 {
		rateFlags = fmt.Sprintf(" -r:v %d -fps_mode cfr", c.FrameRate)
	}
	streams := map[string]string{}
	preload := map[string]string{}
	for _, cam := range c.Cameras {
		n := cam.Channel
		for i, q := range []string{"hd", "sd"} {
			id := fmt.Sprint(n, q)
			u := fmt.Sprintf("rtsp://%s@%s:554/unicast/c%d/s%d/live", url.UserPassword(c.Username, c.Password), c.Host, n, i)
			file := "source-" + id + ".ffconcat"
			if err := os.WriteFile(file, []byte("ffconcat version 1.0\nfile '"+u+"'\noption rtsp_transport tcp\noption timeout 7000000\noption analyzeduration 1\noption fpsprobesize 0\noption probesize 16384\n"), 0600); err != nil {
				return nil, err
			}
			gop := "15"
			if q == "sd" && os.Getenv("PATIO_PRELOAD") == "1" {
				preload[id] = "video"
				gop = "5"
			}
			rate := "600k"
			if q == "hd" {
				rate = "4M"
			}
			streams[id] = "exec:ffmpeg -nostdin -hide_banner -loglevel error " + input + " -f concat -safe 0 -protocol_whitelist file,tcp,udp,rtp,rtsp -analyzeduration 1 -fpsprobesize 0 -probesize 16384 -i " + file + " -map 0:v:0 -an " + encoder + rateFlags + " -bf 0 -g " + gop + " -b:v " + rate + " -flush_packets 1 -muxdelay 0 -f rtsp -rtsp_transport tcp {output}"

		}
	}
	return json.Marshal(map[string]any{"api": map[string]any{"listen": "127.0.0.1:11984"}, "rtsp": map[string]string{"listen": "127.0.0.1:18554"}, "webrtc": map[string]any{"listen": ":18555", "ice_servers": []string{}}, "preload": preload, "streams": streams, "log": map[string]string{"level": "error"}})
}

type offerHandler func(http.ResponseWriter, *http.Request, string, []byte)

var nativeServe func(string, bool, string, Config) error

func handler(key string, tls bool, cfg Config) http.Handler {
	return withOffer(key, tls, cfg, relayOffer)
}
func withOffer(key string, tls bool, cfg Config, offer offerHandler) http.Handler {
	cams := cfg.Cameras
	mux := http.NewServeMux()
	mux.HandleFunc("GET /archive/{kind}/{channel}", newArchive(cfg).query)
	assets, _ := fs.Sub(files, "web")
	mux.Handle("GET /", http.FileServer(http.FS(assets)))
	mux.HandleFunc("POST /login", func(w http.ResponseWriter, r *http.Request) {
		if subtle.ConstantTimeCompare([]byte(r.Header.Get("X-Patio")), []byte(key)) != 1 {
			w.WriteHeader(401)
			return
		}
		http.SetCookie(w, &http.Cookie{Name: "patio", Value: key, Path: "/", MaxAge: 2592000, HttpOnly: true, SameSite: http.SameSiteStrictMode, Secure: tls})
		w.WriteHeader(204)
	})
	mux.HandleFunc("POST /logout", func(w http.ResponseWriter, r *http.Request) {
		http.SetCookie(w, &http.Cookie{Name: "patio", Path: "/", MaxAge: -1, Secure: tls, HttpOnly: true})
		w.WriteHeader(204)
	})
	mux.HandleFunc("GET /session", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(cams)
	})
	mux.HandleFunc("POST /view/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !allows(cams, id) || r.Header.Get("Content-Type") != "application/sdp" {
			w.WriteHeader(400)
			return
		}
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 32768))
		if err != nil || !strings.HasPrefix(string(body), "v=0") {
			w.WriteHeader(400)
			return
		}
		offer(w, r, id, body)
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Sec-Fetch-Site") == "cross-site" {
			w.WriteHeader(403)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; media-src 'self' blob:; frame-ancestors 'self'; object-src 'none'; base-uri 'none'")
		w.Header().Set("Referrer-Policy", "no-referrer")
		if strings.HasPrefix(r.URL.Path, "/archive/") || r.URL.Path == "/session" || strings.HasPrefix(r.URL.Path, "/view/") {
			c, e := r.Cookie("patio")
			if e != nil || subtle.ConstantTimeCompare([]byte(c.Value), []byte(key)) != 1 {
				w.WriteHeader(401)
				return
			}
		}
		mux.ServeHTTP(w, r)
	})
}
func relayOffer(w http.ResponseWriter, r *http.Request, id string, body []byte) {
	req, _ := http.NewRequestWithContext(r.Context(), "POST", "http://127.0.0.1:11984/api/webrtc?src="+id, strings.NewReader(string(body)))
	req.Header.Set("Content-Type", "application/sdp")
	res, err := (&http.Client{Timeout: 12 * time.Second}).Do(req)
	if err != nil {
		w.WriteHeader(503)
		return
	}
	defer res.Body.Close()
	if res.StatusCode/100 != 2 {
		w.WriteHeader(502)
		return
	}
	w.Header().Set("Content-Type", "application/sdp")
	io.Copy(w, io.LimitReader(res.Body, 65536))
}
func main() {
	addr := os.Getenv("PATIO_ADDR")
	if addr == "" {
		addr = "127.0.0.1:8944"
	}
	h, _, err := net.SplitHostPort(addr)
	if err != nil {
		log.Fatal(err)
	}
	tls := !net.ParseIP(h).IsLoopback()
	if tls && !net.ParseIP(h).IsPrivate() {
		log.Fatal("Bind only to LAN or loopback")
	}
	b, err := os.ReadFile("key")
	if os.IsNotExist(err) {
		b = []byte(rand.Text())
		err = os.WriteFile("key", b, 0600)
	}
	if err != nil || len(strings.TrimSpace(string(b))) < 24 {
		log.Fatal("Invalid key")
	}
	var c Config
	raw, e := os.ReadFile("camera.json")
	if e != nil || json.Unmarshal(raw, &c) != nil {
		log.Fatal("Invalid camera.json")
	}
	if e = c.validate(); e != nil {
		log.Fatal(e)
	}
	if e = serve(addr, tls, strings.TrimSpace(string(b)), c); e != nil {
		log.Fatal(e)
	}
}
func serve(addr string, tls bool, key string, c Config) error {
	if os.Getenv("PATIO_ENGINE") == "native" {
		if nativeServe == nil {
			return fmt.Errorf("rebuild with -tags native on Linux")
		}
		return nativeServe(addr, tls, key, c)
	}
	for _, cam := range c.Cameras {
		for _, q := range []string{"hd", "sd"} {
			defer os.Remove(fmt.Sprint("source-", cam.Channel, q, ".ffconcat"))
		}
	}
	conf, err := config(c)
	if err != nil {
		return err
	}
	if err = os.WriteFile("relay.yaml", conf, 0600); err != nil {
		return err
	}
	defer os.Remove("relay.yaml")

	relay := exec.Command("./go2rtc", "-config", "relay.yaml")
	relay.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if err = relay.Start(); err != nil {
		return err
	}
	defer syscall.Kill(-relay.Process.Pid, syscall.SIGTERM)
	srv := http.Server{Addr: addr, Handler: handler(key, tls, c), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, WriteTimeout: 20 * time.Second}
	sig := make(chan os.Signal, 1)
	signal.Notify(sig, os.Interrupt, syscall.SIGTERM)
	defer signal.Stop(sig)
	go func() { <-sig; srv.Close() }()
	go func() { relay.Wait(); srv.Close() }()
	log.Print("Patio ", addr)
	if tls {
		err = srv.ListenAndServeTLS("cert.pem", "key.pem")
	} else {
		err = srv.ListenAndServe()
	}
	if err == http.ErrServerClosed {
		return nil
	}
	return err
}

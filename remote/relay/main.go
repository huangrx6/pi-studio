package main

import (
	"context"
	"encoding/json"
	"flag"
	"io"
	"net/http"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"
)

// SafeLogger emits structured JSON logs containing ONLY timestamp, event,
// truncated route prefix (<= 8 chars), error code, and byte count.
// Tokens, plaintext, and client IPs are never accepted or logged.
type SafeLogger struct {
	mu  sync.Mutex
	out io.Writer
}

func NewSafeLogger(out io.Writer) *SafeLogger {
	return &SafeLogger{out: out}
}

func (l *SafeLogger) Log(event, routeID, errCode string, bytes int) {
	if l == nil || l.out == nil {
		return
	}
	prefix := routeID
	if len(prefix) > 8 {
		prefix = prefix[:8]
	}
	entry := map[string]any{
		"ts":    time.Now().UTC().Format("2006-01-02T15:04:05.000Z"),
		"event": event,
	}
	if prefix != "" {
		entry["route"] = prefix
	}
	if errCode != "" {
		entry["err"] = errCode
	}
	if bytes > 0 {
		entry["bytes"] = bytes
	}
	line, err := json.Marshal(entry)
	if err != nil {
		return
	}
	line = append(line, '\n')
	l.mu.Lock()
	_, _ = l.out.Write(line)
	l.mu.Unlock()
}

func main() {
	cfg := DefaultConfig()
	flag.StringVar(&cfg.ListenAddr, "listen", cfg.ListenAddr, "listen address (loopback recommended)")
	flag.StringVar(&cfg.DBPath, "db", cfg.DBPath, "sqlite database path")
	flag.Parse()

	logger := NewSafeLogger(os.Stdout)
	store, err := OpenStore(cfg.DBPath)
	if err != nil {
		logger.Log("relay.db_open_failed", "", "db_error", 0)
		os.Exit(1)
	}
	defer func() { _ = store.Close() }()

	srv := NewServer(cfg, store, logger)
	httpServer := &http.Server{
		Addr:              cfg.ListenAddr,
		Handler:           srv.Routes(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)

	ticker := time.NewTicker(cfg.CleanupInterval)
	defer ticker.Stop()
	go func() {
		for range ticker.C {
			srv.Prune(time.Now())
		}
	}()

	go func() {
		logger.Log("relay.started", "", "", 0)
		if err := httpServer.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			logger.Log("relay.listen_failed", "", "listen_error", 0)
			os.Exit(1)
		}
	}()

	<-stop
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = httpServer.Shutdown(ctx)
	logger.Log("relay.stopped", "", "", 0)
}

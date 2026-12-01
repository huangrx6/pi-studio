package main

import (
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

// ExtractClientIP enforces Section 12.1:
// Only trust X-Forwarded-For when RemoteAddr is loopback (Caddy), taking the
// rightmost IP written by Caddy's `header_up X-Forwarded-For {remote_host}`.
// Never log the returned IP.
func ExtractClientIP(r *http.Request, trustLoopbackXFF bool) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	ip := net.ParseIP(strings.TrimSpace(host))
	if trustLoopbackXFF && ip != nil && ip.IsLoopback() {
		xff := strings.TrimSpace(r.Header.Get("X-Forwarded-For"))
		if xff != "" {
			parts := strings.Split(xff, ",")
			candidate := strings.TrimSpace(parts[len(parts)-1])
			if parsed := net.ParseIP(candidate); parsed != nil {
				return parsed.String()
			}
		}
	}
	if ip != nil {
		return ip.String()
	}
	return host
}

type SlidingWindowLimiter struct {
	mu      sync.Mutex
	window  time.Duration
	limit   int
	buckets map[string][]time.Time
}

func NewSlidingWindowLimiter(window time.Duration, limit int) *SlidingWindowLimiter {
	return &SlidingWindowLimiter{
		window:  window,
		limit:   limit,
		buckets: make(map[string][]time.Time),
	}
}

func (l *SlidingWindowLimiter) Allow(key string, now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	cutoff := now.Add(-l.window)
	list := l.buckets[key]
	kept := list[:0]
	for _, ts := range list {
		if ts.After(cutoff) {
			kept = append(kept, ts)
		}
	}
	if len(kept) >= l.limit {
		l.buckets[key] = kept
		return false
	}
	kept = append(kept, now)
	l.buckets[key] = kept
	return true
}

func (l *SlidingWindowLimiter) Prune(now time.Time) {
	l.mu.Lock()
	defer l.mu.Unlock()
	cutoff := now.Add(-l.window)
	for key, list := range l.buckets {
		kept := list[:0]
		for _, ts := range list {
			if ts.After(cutoff) {
				kept = append(kept, ts)
			}
		}
		if len(kept) == 0 {
			delete(l.buckets, key)
		} else {
			l.buckets[key] = kept
		}
	}
}

type TokenBucket struct {
	mu       sync.Mutex
	rate     float64
	burst    float64
	tokens   float64
	lastTime time.Time
}

func NewTokenBucket(ratePerSec, burst float64, now time.Time) *TokenBucket {
	return &TokenBucket{
		rate:     ratePerSec,
		burst:    burst,
		tokens:   burst,
		lastTime: now,
	}
}

func (b *TokenBucket) Allow(cost float64, now time.Time) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	if now.After(b.lastTime) {
		elapsed := now.Sub(b.lastTime).Seconds()
		b.tokens += elapsed * b.rate
		if b.tokens > b.burst {
			b.tokens = b.burst
		}
		b.lastTime = now
	}
	if b.tokens < cost {
		return false
	}
	b.tokens -= cost
	return true
}

type NonceCache struct {
	mu      sync.Mutex
	ttl     time.Duration
	entries map[string]time.Time
}

func NewNonceCache(ttl time.Duration) *NonceCache {
	return &NonceCache{
		ttl:     ttl,
		entries: make(map[string]time.Time),
	}
}

// MarkIfFresh returns true iff key has not been seen within TTL.
func (c *NonceCache) MarkIfFresh(key string, now time.Time) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	if exp, exists := c.entries[key]; exists && exp.After(now) {
		return false
	}
	c.entries[key] = now.Add(c.ttl)
	return true
}

func (c *NonceCache) Prune(now time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for k, exp := range c.entries {
		if !exp.After(now) {
			delete(c.entries, k)
		}
	}
}

type IPConnTracker struct {
	mu       sync.Mutex
	maxTotal int
	maxUnauth int
	total    map[string]int
	unauth   map[string]int
}

func NewIPConnTracker(maxTotal, maxUnauth int) *IPConnTracker {
	return &IPConnTracker{
		maxTotal:  maxTotal,
		maxUnauth: maxUnauth,
		total:     make(map[string]int),
		unauth:    make(map[string]int),
	}
}

func (t *IPConnTracker) AcquireUnauth(ip string) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.total[ip] >= t.maxTotal || t.unauth[ip] >= t.maxUnauth {
		return false
	}
	t.total[ip]++
	t.unauth[ip]++
	return true
}

func (t *IPConnTracker) PromoteAuth(ip string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.unauth[ip] > 0 {
		t.unauth[ip]--
		if t.unauth[ip] == 0 {
			delete(t.unauth, ip)
		}
	}
}

func (t *IPConnTracker) Release(ip string, wasAuthed bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if !wasAuthed && t.unauth[ip] > 0 {
		t.unauth[ip]--
		if t.unauth[ip] == 0 {
			delete(t.unauth, ip)
		}
	}
	if t.total[ip] > 0 {
		t.total[ip]--
		if t.total[ip] == 0 {
			delete(t.total, ip)
		}
	}
}

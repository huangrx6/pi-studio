package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

type testHost struct {
	pub    ed25519.PublicKey
	priv   ed25519.PrivateKey
	hostID string
}

func newTestHost(t *testing.T) testHost {
	t.Helper()
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return testHost{pub: pub, priv: priv, hostID: deriveHostID(pub)}
}

func (h testHost) signedRequest(t *testing.T, baseURL, method, path string, body any) *http.Response {
	t.Helper()
	var raw []byte
	if body != nil {
		var err error
		raw, err = json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
	}
	nonceBytes := make([]byte, 16)
	_, _ = rand.Read(nonceBytes)
	nonce := hex.EncodeToString(nonceBytes)
	ts := fmt.Sprintf("%d", time.Now().UnixMilli())
	signingInput := fmt.Sprintf("%s\n%s\n%s\n%s\n%s", method, path, ts, nonce, sha256HexBytes(raw))
	sig := base64.RawURLEncoding.EncodeToString(ed25519.Sign(h.priv, []byte(signingInput)))

	req, err := http.NewRequest(method, baseURL+path, bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Pi-Host", h.hostID)
	req.Header.Set("X-Pi-Ts", ts)
	req.Header.Set("X-Pi-Nonce", nonce)
	req.Header.Set("X-Pi-Sig", sig)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	return resp
}

func randToken(t *testing.T) (b64 string, hashHex string) {
	t.Helper()
	raw := make([]byte, 32)
	_, _ = rand.Read(raw)
	return base64.RawURLEncoding.EncodeToString(raw), sha256HexBytes(raw)
}

func startTestRelay(t *testing.T, modify func(*Config)) (*Server, *httptest.Server, *bytes.Buffer) {
	t.Helper()
	cfg := DefaultConfig()
	cfg.DBPath = ":memory:"
	if modify != nil {
		modify(&cfg)
	}
	store, err := OpenStore(cfg.DBPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	var logBuf bytes.Buffer
	srv := NewServer(cfg, store, NewSafeLogger(&logBuf))
	ts := httptest.NewServer(srv.Routes())
	t.Cleanup(ts.Close)
	return srv, ts, &logBuf
}

func dialAndAuth(t *testing.T, httpURL string, frame authFrame) (*websocket.Conn, map[string]any) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	wsURL := "ws" + strings.TrimPrefix(httpURL, "http") + "/v1/ws"
	conn, _, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{Subprotocols: []string{RelaySubprotocol}})
	if err != nil {
		t.Fatalf("dial failed: %v", err)
	}
	raw, _ := json.Marshal(frame)
	if err := conn.Write(ctx, websocket.MessageText, raw); err != nil {
		t.Fatalf("write auth failed: %v", err)
	}
	_, respBytes, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("read auth response failed: %v", err)
	}
	var resp map[string]any
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		t.Fatalf("parse auth response failed: %v", err)
	}
	return conn, resp
}

func TestXFFExtractionPreventsSpoofing(t *testing.T) {
	// Non-loopback RemoteAddr MUST ignore X-Forwarded-For
	r1 := httptest.NewRequest("GET", "/v1/health", nil)
	r1.RemoteAddr = "203.0.113.5:12345"
	r1.Header.Set("X-Forwarded-For", "198.51.100.99")
	if got := ExtractClientIP(r1, true); got != "203.0.113.5" {
		t.Fatalf("expected direct IP 203.0.113.5, got %s", got)
	}

	// Loopback RemoteAddr (Caddy) MUST use rightmost XFF entry written by Caddy
	r2 := httptest.NewRequest("GET", "/v1/health", nil)
	r2.RemoteAddr = "127.0.0.1:54321"
	r2.Header.Set("X-Forwarded-For", "1.2.3.4, 198.51.100.77")
	if got := ExtractClientIP(r2, true); got != "198.51.100.77" {
		t.Fatalf("expected rightmost XFF 198.51.100.77, got %s", got)
	}
}

func TestControlAuthRouteStateMachineAndTokenFirstOracleProtection(t *testing.T) {
	_, ts, logBuf := startTestRelay(t, nil)
	host := newTestHost(t)

	// 1. Register host (proof of possession)
	resp := host.signedRequest(t, ts.URL, "POST", "/v1/hosts", map[string]string{
		"sigPub": base64.RawURLEncoding.EncodeToString(host.pub),
	})
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("expected 201 on register, got %d", resp.StatusCode)
	}
	_ = resp.Body.Close()

	// Idempotent re-register returns 200
	resp = host.signedRequest(t, ts.URL, "POST", "/v1/hosts", map[string]string{
		"sigPub": base64.RawURLEncoding.EncodeToString(host.pub),
	})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on idempotent register, got %d", resp.StatusCode)
	}
	_ = resp.Body.Close()

	// 2. Create pairing + pending route
	proofTok, proofHash := randToken(t)
	hostTok, hostTokHash := randToken(t)
	devTok, devTokHash := randToken(t)
	wrongTok, _ := randToken(t)
	routeID := "route_test_0001"
	pairingID := "pair_test_0001"

	resp = host.signedRequest(t, ts.URL, "POST", "/v1/pairings", map[string]any{
		"pairingId":   pairingID,
		"hostId":      host.hostID,
		"proofHash":   proofHash,
		"routeId":     routeID,
		"hostTokHash": hostTokHash,
		"devTokHash":  devTokHash,
	})
	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(resp.Body)
		t.Fatalf("expected 200 on create pairing, got %d: %s", resp.StatusCode, string(body))
	}
	_ = resp.Body.Close()

	// Token-first: wrong token on pending route MUST return bad_auth (never route_pending)
	cBad, rBad := dialAndAuth(t, ts.URL, authFrame{V: 1, Role: "device", Route: routeID, Token: wrongTok})
	_ = cBad.Close(websocket.StatusNormalClosure, "")
	if rBad["code"] != "bad_auth" {
		t.Fatalf("expected bad_auth for wrong token, got %v", rBad)
	}

	// Token-first: nonexistent route MUST also return bad_auth
	cMiss, rMiss := dialAndAuth(t, ts.URL, authFrame{V: 1, Role: "device", Route: "route_does_not_exist", Token: wrongTok})
	_ = cMiss.Close(websocket.StatusNormalClosure, "")
	if rMiss["code"] != "bad_auth" {
		t.Fatalf("expected bad_auth for missing route, got %v", rMiss)
	}

	// Valid token on pending route sees route_pending
	cPend, rPend := dialAndAuth(t, ts.URL, authFrame{V: 1, Role: "device", Route: routeID, Token: devTok})
	_ = cPend.Close(websocket.StatusNormalClosure, "")
	if rPend["code"] != "route_pending" {
		t.Fatalf("expected route_pending for valid token, got %v", rPend)
	}

	// 3. Pair channel: host + device attach, second pair-device gets pairing_busy, closing consumes pairing
	pHost, rPH := dialAndAuth(t, ts.URL, authFrame{V: 1, Role: "pair-host", Token: proofTok})
	if rPH["t"] != "ok" {
		t.Fatalf("pair-host auth failed: %v", rPH)
	}
	pDev, rPD := dialAndAuth(t, ts.URL, authFrame{V: 1, Role: "pair-device", Token: proofTok})
	if rPD["t"] != "ok" {
		t.Fatalf("pair-device auth failed: %v", rPD)
	}
	pDup, rDup := dialAndAuth(t, ts.URL, authFrame{V: 1, Role: "pair-device", Token: proofTok})
	_ = pDup.Close(websocket.StatusNormalClosure, "")
	if rDup["code"] != "pairing_busy" {
		t.Fatalf("expected pairing_busy, got %v", rDup)
	}

	// Read peer_online on both sides and forward binary frame blindly
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	_, msgH, _ := pHost.Read(ctx)
	_, msgD, _ := pDev.Read(ctx)
	if !strings.Contains(string(msgH), "peer_online") || !strings.Contains(string(msgD), "peer_online") {
		t.Fatalf("expected peer_online, got %s / %s", string(msgH), string(msgD))
	}
	sample := []byte{0xde, 0xad, 0xbe, 0xef, 0x01}
	if err := pDev.Write(ctx, websocket.MessageBinary, sample); err != nil {
		t.Fatal(err)
	}
	mType, echoed, err := pHost.Read(ctx)
	if err != nil || mType != websocket.MessageBinary || !bytes.Equal(echoed, sample) {
		t.Fatalf("expected exact binary forward, got err=%v type=%v data=%x", err, mType, echoed)
	}

	// Close pair channel -> pairing consumed (single-use)
	_ = pHost.Close(websocket.StatusNormalClosure, "done")
	_ = pDev.Close(websocket.StatusNormalClosure, "done")
	time.Sleep(50 * time.Millisecond)

	pReuse, rReuse := dialAndAuth(t, ts.URL, authFrame{V: 1, Role: "pair-device", Token: proofTok})
	_ = pReuse.Close(websocket.StatusNormalClosure, "")
	if rReuse["code"] != "bad_auth" {
		t.Fatalf("expected bad_auth after pairing consumed, got %v", rReuse)
	}

	// 4. Activate route via PUT
	resp = host.signedRequest(t, ts.URL, "PUT", "/v1/routes/"+routeID, map[string]string{
		"hostTokHash": hostTokHash,
		"devTokHash":  devTokHash,
	})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on PUT active, got %d", resp.StatusCode)
	}
	_ = resp.Body.Close()

	// Connect host & device on active route
	rHost, rhOk := dialAndAuth(t, ts.URL, authFrame{V: 1, Role: "host", Route: routeID, Token: hostTok})
	rDev, rdOk := dialAndAuth(t, ts.URL, authFrame{V: 1, Role: "device", Route: routeID, Token: devTok})
	if rhOk["t"] != "ok" || rdOk["t"] != "ok" {
		t.Fatalf("active route auth failed: %v / %v", rhOk, rdOk)
	}
	_, _, _ = rHost.Read(ctx) // peer_online
	_, _, _ = rDev.Read(ctx)  // peer_online

	// 5. Revoke route via DELETE -> live sockets receive revoked & close; revoked is terminal
	resp = host.signedRequest(t, ts.URL, "DELETE", "/v1/routes/"+routeID, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on DELETE revoke, got %d", resp.StatusCode)
	}
	_ = resp.Body.Close()

	_, revMsg, _ := rDev.Read(ctx)
	if !strings.Contains(string(revMsg), "revoked") {
		t.Fatalf("expected revoked frame on live device, got %s", string(revMsg))
	}
	_ = rHost.Close(websocket.StatusNormalClosure, "")
	_ = rDev.Close(websocket.StatusNormalClosure, "")

	// Valid token sees route_revoked; wrong token STILL sees bad_auth
	cRevValid, rRevValid := dialAndAuth(t, ts.URL, authFrame{V: 1, Role: "device", Route: routeID, Token: devTok})
	_ = cRevValid.Close(websocket.StatusNormalClosure, "")
	if rRevValid["code"] != "route_revoked" {
		t.Fatalf("expected route_revoked for valid token, got %v", rRevValid)
	}
	cRevBad, rRevBad := dialAndAuth(t, ts.URL, authFrame{V: 1, Role: "device", Route: routeID, Token: wrongTok})
	_ = cRevBad.Close(websocket.StatusNormalClosure, "")
	if rRevBad["code"] != "bad_auth" {
		t.Fatalf("expected bad_auth for wrong token on revoked route, got %v", rRevBad)
	}

	// PUT on revoked route MUST return 409 (terminal invariant 8)
	resp = host.signedRequest(t, ts.URL, "PUT", "/v1/routes/"+routeID, map[string]string{
		"hostTokHash": hostTokHash,
		"devTokHash":  devTokHash,
	})
	if resp.StatusCode != http.StatusConflict {
		t.Fatalf("expected 409 on PUT revoked route, got %d", resp.StatusCode)
	}
	_ = resp.Body.Close()

	// Security assertion: logs NEVER contain tokens or loopback IP
	logs := logBuf.String()
	for _, secret := range []string{proofTok, hostTok, devTok, "127.0.0.1"} {
		if strings.Contains(logs, secret) {
			t.Fatalf("relay log leaked forbidden value %q", secret)
		}
	}
}

func TestLastWriterWinsReplacementAndStormRateLimit(t *testing.T) {
	_, ts, _ := startTestRelay(t, func(cfg *Config) {
		cfg.RouteReplacesPerMin = 2
	})
	host := newTestHost(t)
	resp := host.signedRequest(t, ts.URL, "POST", "/v1/hosts", map[string]string{
		"sigPub": base64.RawURLEncoding.EncodeToString(host.pub),
	})
	_ = resp.Body.Close()

	hostTok, hostTokHash := randToken(t)
	devTok, devTokHash := randToken(t)
	routeID := "route_replace_01"
	resp = host.signedRequest(t, ts.URL, "PUT", "/v1/routes/"+routeID, map[string]string{
		"hostTokHash": hostTokHash,
		"devTokHash":  devTokHash,
	})
	_ = resp.Body.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	hConn, _ := dialAndAuth(t, ts.URL, authFrame{V: 1, Role: "host", Route: routeID, Token: hostTok})
	defer func() { _ = hConn.Close(websocket.StatusNormalClosure, "") }()

	d1, _ := dialAndAuth(t, ts.URL, authFrame{V: 1, Role: "device", Route: routeID, Token: devTok})
	_, _, _ = hConn.Read(ctx) // peer_online
	_, _, _ = d1.Read(ctx)    // peer_online

	// Replacement #1: d2 replaces d1 -> d1 closed with 4001, host receives peer_offline then peer_online
	d2, r2 := dialAndAuth(t, ts.URL, authFrame{V: 1, Role: "device", Route: routeID, Token: devTok})
	if r2["t"] != "ok" {
		t.Fatalf("replacement #1 failed: %v", r2)
	}
	_, _, err := d1.Read(ctx)
	if websocket.CloseStatus(err) != websocket.StatusCode(CloseCodeReplaced) {
		t.Fatalf("expected old device close code 4001, got %v (%v)", websocket.CloseStatus(err), err)
	}
	_, offMsg, _ := hConn.Read(ctx)
	_, onMsg, _ := hConn.Read(ctx)
	if !strings.Contains(string(offMsg), "peer_offline") || !strings.Contains(string(onMsg), "peer_online") {
		t.Fatalf("expected peer_offline then peer_online on host, got %s / %s", string(offMsg), string(onMsg))
	}
	_, _, _ = d2.Read(ctx) // peer_online

	// Replacement #2 succeeds (limit = 2)
	d3, r3 := dialAndAuth(t, ts.URL, authFrame{V: 1, Role: "device", Route: routeID, Token: devTok})
	if r3["t"] != "ok" {
		t.Fatalf("replacement #2 failed: %v", r3)
	}
	defer func() { _ = d3.Close(websocket.StatusNormalClosure, "") }()

	// Replacement #3 hits storm rate limit!
	d4, r4 := dialAndAuth(t, ts.URL, authFrame{V: 1, Role: "device", Route: routeID, Token: devTok})
	_ = d4.Close(websocket.StatusNormalClosure, "")
	if r4["code"] != "rate_limited" {
		t.Fatalf("expected rate_limited on replacement storm, got %v", r4)
	}
}

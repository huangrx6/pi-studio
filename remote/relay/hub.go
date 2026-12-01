package main

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
)

type authFrame struct {
	V     int    `json:"v"`
	Role  string `json:"role"`
	Route string `json:"route"`
	Token string `json:"token"`
}

type peerConn struct {
	conn      *websocket.Conn
	writeMu   sync.Mutex
	role      string
	key       string // routeID or pairingID
	isPairing bool
	closed    atomic.Bool
}

func (p *peerConn) sendText(ctx context.Context, payload []byte) error {
	p.writeMu.Lock()
	defer p.writeMu.Unlock()
	wctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	return p.conn.Write(wctx, websocket.MessageText, payload)
}

func (p *peerConn) sendBinary(ctx context.Context, payload []byte) error {
	p.writeMu.Lock()
	defer p.writeMu.Unlock()
	wctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	return p.conn.Write(wctx, websocket.MessageBinary, payload)
}

func (p *peerConn) close(code websocket.StatusCode, reason string) {
	if p.closed.CompareAndSwap(false, true) {
		go func() {
			_ = p.conn.Close(code, reason)
		}()
	}
}

type routeSlot struct {
	host    *peerConn
	device  *peerConn
	limiter *TokenBucket
}

type pairSlot struct {
	pairingID string
	routeID   string
	host      *peerConn
	device    *peerConn
	limiter   *TokenBucket
	waitTimer *time.Timer
}

type Hub struct {
	cfg           Config
	store         *Store
	logger        *SafeLogger
	now           func() time.Time
	ipTracker     *IPConnTracker
	replaceLimit  *SlidingWindowLimiter
	connected     atomic.Int64
	mu            sync.Mutex
	routes        map[string]*routeSlot
	pairings      map[string]*pairSlot
}

func NewHub(cfg Config, store *Store, logger *SafeLogger, now func() time.Time) *Hub {
	return &Hub{
		cfg:          cfg,
		store:        store,
		logger:       logger,
		now:          now,
		ipTracker:    NewIPConnTracker(cfg.MaxWSPerIP, cfg.MaxUnauthWSPerIP),
		replaceLimit: NewSlidingWindowLimiter(time.Minute, cfg.RouteReplacesPerMin),
		routes:       make(map[string]*routeSlot),
		pairings:     make(map[string]*pairSlot),
	}
}

func (h *Hub) ConnectedSockets() int64 {
	return h.connected.Load()
}

func (h *Hub) Prune(now time.Time) {
	h.replaceLimit.Prune(now)
}

func (h *Hub) RevokeRoute(routeID string) {
	h.mu.Lock()
	slot := h.routes[routeID]
	delete(h.routes, routeID)
	var pairToDrop []*pairSlot
	for pid, ps := range h.pairings {
		if ps.routeID == routeID {
			pairToDrop = append(pairToDrop, ps)
			delete(h.pairings, pid)
		}
	}
	h.mu.Unlock()

	revokedMsg := []byte(`{"t":"revoked"}`)
	if slot != nil {
		if slot.host != nil {
			_ = slot.host.sendText(context.Background(), revokedMsg)
			slot.host.close(websocket.StatusCode(CloseCodeRevoked), "revoked")
		}
		if slot.device != nil {
			_ = slot.device.sendText(context.Background(), revokedMsg)
			slot.device.close(websocket.StatusCode(CloseCodeRevoked), "revoked")
		}
	}
	for _, ps := range pairToDrop {
		if ps.waitTimer != nil {
			ps.waitTimer.Stop()
		}
		if ps.host != nil {
			ps.host.close(websocket.StatusCode(CloseCodeRevoked), "revoked")
		}
		if ps.device != nil {
			ps.device.close(websocket.StatusCode(CloseCodeRevoked), "revoked")
		}
	}
}

func (h *Hub) HandleWS(w http.ResponseWriter, r *http.Request) {
	clientIP := ExtractClientIP(r, h.cfg.TrustLoopbackXFF)
	if !h.ipTracker.AcquireUnauth(clientIP) {
		writeError(w, http.StatusTooManyRequests, "rate_limited")
		return
	}
	authed := false
	defer func() { h.ipTracker.Release(clientIP, authed) }()

	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		Subprotocols:       []string{RelaySubprotocol},
		InsecureSkipVerify: true, // Cross-origin PWA clients connect to separate relay origin
	})
	if err != nil {
		return
	}
	conn.SetReadLimit(h.cfg.MaxWSMessageBytes)
	h.connected.Add(1)
	defer h.connected.Add(-1)

	ctx := r.Context()
	authCtx, cancelAuth := context.WithTimeout(ctx, h.cfg.AuthTimeout)
	msgType, rawAuth, err := conn.Read(authCtx)
	cancelAuth()
	if err != nil || msgType != websocket.MessageText {
		_ = conn.Close(websocket.StatusPolicyViolation, "bad_auth")
		return
	}

	var frame authFrame
	if err := json.Unmarshal(rawAuth, &frame); err != nil || frame.V != 1 || frame.Token == "" {
		_ = sendAuthErr(ctx, conn, "bad_auth")
		return
	}
	tokenBytes, err := base64.RawURLEncoding.DecodeString(frame.Token)
	if err != nil || len(tokenBytes) == 0 {
		_ = sendAuthErr(ctx, conn, "bad_auth")
		return
	}
	tokenHashSum := sha256.Sum256(tokenBytes)
	tokenHashHex := hex.EncodeToString(tokenHashSum[:])

	now := h.now()
	nowMs := now.UnixMilli()

	switch frame.Role {
	case "host", "device":
		if !isSafeID(frame.Route) {
			_ = sendAuthErr(ctx, conn, "bad_auth")
			return
		}
		routeRec, err := h.store.GetRoute(frame.Route, nowMs)
		if err != nil {
			// Section 6.1: token-first, never leak route existence.
			_ = sendAuthErr(ctx, conn, "bad_auth")
			return
		}
		expectedHash := routeRec.HostTokHash
		if frame.Role == "device" {
			expectedHash = routeRec.DevTokHash
		}
		if !ConstantTimeHexEqual(tokenHashHex, expectedHash) {
			_ = sendAuthErr(ctx, conn, "bad_auth")
			return
		}
		// Only reveal state AFTER token matches!
		switch routeRec.State {
		case "pending":
			_ = sendAuthErr(ctx, conn, "route_pending")
			return
		case "revoked":
			_ = sendAuthErr(ctx, conn, "route_revoked")
			return
		case "active":
			// proceed
		default:
			_ = sendAuthErr(ctx, conn, "bad_auth")
			return
		}

		peer := &peerConn{conn: conn, role: frame.Role, key: frame.Route, isPairing: false}
		oldPeer, oppPeer, replaced, errCode := h.attachRoutePeer(frame.Route, peer, now)
		if errCode != "" {
			_ = sendAuthErr(ctx, conn, errCode)
			return
		}
		authed = true
		h.ipTracker.PromoteAuth(clientIP)

		if err := peer.sendText(ctx, []byte(`{"t":"ok"}`)); err != nil {
			h.detachRoutePeer(frame.Route, peer)
			peer.close(websocket.StatusInternalError, "write_failed")
			return
		}
		if oldPeer != nil {
			oldPeer.close(websocket.StatusCode(CloseCodeReplaced), "replaced")
		}
		if oppPeer != nil {
			if replaced {
				_ = oppPeer.sendText(context.Background(), []byte(`{"t":"peer_offline"}`))
			}
			_ = oppPeer.sendText(context.Background(), []byte(`{"t":"peer_online"}`))
			_ = peer.sendText(ctx, []byte(`{"t":"peer_online"}`))
		}
		h.logger.Log("ws.connected", frame.Route, "", 0)
		h.pumpRoute(ctx, peer)
		h.detachRoutePeer(frame.Route, peer)

	case "pair-host", "pair-device":
		pairRec, err := h.store.GetPairingByProofHash(tokenHashHex, nowMs)
		if err != nil {
			_ = sendAuthErr(ctx, conn, "bad_auth")
			return
		}
		peer := &peerConn{conn: conn, role: frame.Role, key: pairRec.PairingID, isPairing: true}
		oppPeer, errCode := h.attachPairPeer(pairRec, peer, now)
		if errCode != "" {
			_ = sendAuthErr(ctx, conn, errCode)
			return
		}
		authed = true
		h.ipTracker.PromoteAuth(clientIP)

		if err := peer.sendText(ctx, []byte(`{"t":"ok"}`)); err != nil {
			h.detachPairPeer(pairRec.PairingID, peer)
			peer.close(websocket.StatusInternalError, "write_failed")
			return
		}
		if oppPeer != nil {
			_ = oppPeer.sendText(context.Background(), []byte(`{"t":"peer_online"}`))
			_ = peer.sendText(ctx, []byte(`{"t":"peer_online"}`))
		}
		h.logger.Log("ws.pair_connected", pairRec.RouteID, "", 0)
		h.pumpPair(ctx, peer, pairRec.RouteID)
		h.detachPairPeer(pairRec.PairingID, peer)

	default:
		_ = sendAuthErr(ctx, conn, "bad_auth")
	}
}

func sendAuthErr(ctx context.Context, conn *websocket.Conn, code string) error {
	payload, _ := json.Marshal(map[string]string{"t": "err", "code": code})
	wctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	_ = conn.Write(wctx, websocket.MessageText, payload)
	return conn.Close(websocket.StatusPolicyViolation, code)
}

func (h *Hub) attachRoutePeer(routeID string, peer *peerConn, now time.Time) (oldPeer *peerConn, oppPeer *peerConn, replaced bool, errCode string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	slot := h.routes[routeID]
	if slot == nil {
		slot = &routeSlot{limiter: NewTokenBucket(h.cfg.RouteBytesPerSec, h.cfg.RouteBurstBytes, now)}
		h.routes[routeID] = slot
	}
	if peer.role == "host" {
		if slot.host != nil {
			if !h.replaceLimit.Allow(routeID+":host", now) {
				return nil, nil, false, "rate_limited"
			}
			oldPeer = slot.host
			replaced = true
		}
		slot.host = peer
		oppPeer = slot.device
	} else {
		if slot.device != nil {
			if !h.replaceLimit.Allow(routeID+":device", now) {
				return nil, nil, false, "rate_limited"
			}
			oldPeer = slot.device
			replaced = true
		}
		slot.device = peer
		oppPeer = slot.host
	}
	return oldPeer, oppPeer, replaced, ""
}

func (h *Hub) detachRoutePeer(routeID string, peer *peerConn) {
	h.mu.Lock()
	slot := h.routes[routeID]
	var opp *peerConn
	if slot != nil {
		if peer.role == "host" && slot.host == peer {
			slot.host = nil
			opp = slot.device
		} else if peer.role == "device" && slot.device == peer {
			slot.device = nil
			opp = slot.host
		}
		if slot.host == nil && slot.device == nil {
			delete(h.routes, routeID)
		}
	}
	h.mu.Unlock()
	if opp != nil {
		_ = opp.sendText(context.Background(), []byte(`{"t":"peer_offline"}`))
	}
}

func (h *Hub) attachPairPeer(rec *PairingRecord, peer *peerConn, now time.Time) (*peerConn, string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	slot := h.pairings[rec.PairingID]
	if slot == nil {
		slot = &pairSlot{
			pairingID: rec.PairingID,
			routeID:   rec.RouteID,
			limiter:   NewTokenBucket(h.cfg.RouteBytesPerSec, h.cfg.RouteBurstBytes, now),
		}
		h.pairings[rec.PairingID] = slot
	}
	if peer.role == "pair-host" {
		if slot.host != nil {
			return nil, "pairing_busy"
		}
		slot.host = peer
	} else {
		if slot.device != nil {
			return nil, "pairing_busy"
		}
		slot.device = peer
	}
	if slot.host != nil && slot.device != nil {
		if slot.waitTimer != nil {
			slot.waitTimer.Stop()
			slot.waitTimer = nil
		}
		if peer.role == "pair-host" {
			return slot.device, ""
		}
		return slot.host, ""
	}
	// First side waits at most PairWaitTimeout (60s).
	wait := h.cfg.PairWaitTimeout
	rem := time.Duration(rec.ExpiresAt-now.UnixMilli()) * time.Millisecond
	if rem > 0 && rem < wait {
		wait = rem
	}
	pairingID := rec.PairingID
	slot.waitTimer = time.AfterFunc(wait, func() {
		h.expireWaitingPair(pairingID)
	})
	return nil, ""
}

func (h *Hub) expireWaitingPair(pairingID string) {
	h.mu.Lock()
	slot := h.pairings[pairingID]
	if slot != nil && (slot.host == nil || slot.device == nil) {
		delete(h.pairings, pairingID)
	} else {
		slot = nil
	}
	h.mu.Unlock()
	if slot != nil {
		h.store.DeletePairing(pairingID)
		if slot.host != nil {
			slot.host.close(websocket.StatusNormalClosure, "pairing_timeout")
		}
		if slot.device != nil {
			slot.device.close(websocket.StatusNormalClosure, "pairing_timeout")
		}
	}
}

func (h *Hub) detachPairPeer(pairingID string, peer *peerConn) {
	h.mu.Lock()
	slot := h.pairings[pairingID]
	var opp *peerConn
	if slot != nil {
		if slot.waitTimer != nil {
			slot.waitTimer.Stop()
			slot.waitTimer = nil
		}
		if slot.host == peer {
			slot.host = nil
			opp = slot.device
		} else if slot.device == peer {
			slot.device = nil
			opp = slot.host
		}
		delete(h.pairings, pairingID)
	}
	h.mu.Unlock()
	// Section 5.3: delete pairing record as soon as pair channel closes (single-use).
	h.store.DeletePairing(pairingID)
	if opp != nil {
		_ = opp.sendText(context.Background(), []byte(`{"t":"peer_offline"}`))
		opp.close(websocket.StatusNormalClosure, "pair_closed")
	}
}

func (h *Hub) pumpRoute(ctx context.Context, peer *peerConn) {
	for {
		msgType, data, err := peer.conn.Read(ctx)
		if err != nil {
			return
		}
		if msgType == websocket.MessageText {
			if !isPingFrame(data) {
				peer.close(websocket.StatusPolicyViolation, "invalid_text_frame")
				return
			}
			_ = peer.sendText(ctx, []byte(`{"t":"pong"}`))
			continue
		}
		if msgType != websocket.MessageBinary {
			peer.close(websocket.StatusPolicyViolation, "invalid_frame")
			return
		}
		h.mu.Lock()
		slot := h.routes[peer.key]
		var opp *peerConn
		var limiter *TokenBucket
		if slot != nil {
			limiter = slot.limiter
			if peer.role == "host" {
				opp = slot.device
			} else {
				opp = slot.host
			}
		}
		h.mu.Unlock()
		if limiter == nil || !limiter.Allow(float64(len(data)), h.now()) {
			_ = peer.sendText(ctx, []byte(`{"t":"err","code":"rate_limited"}`))
			peer.close(websocket.StatusPolicyViolation, "rate_limited")
			h.logger.Log("ws.rate_limited", peer.key, "rate_limited", len(data))
			return
		}
		if opp == nil {
			_ = peer.sendText(ctx, []byte(`{"t":"peer_offline"}`))
			continue
		}
		if err := opp.sendBinary(ctx, data); err != nil {
			if !errors.Is(err, context.Canceled) {
				_ = peer.sendText(ctx, []byte(`{"t":"peer_offline"}`))
			}
		}
	}
}

func (h *Hub) pumpPair(ctx context.Context, peer *peerConn, routeID string) {
	for {
		msgType, data, err := peer.conn.Read(ctx)
		if err != nil {
			return
		}
		if msgType == websocket.MessageText {
			if !isPingFrame(data) {
				peer.close(websocket.StatusPolicyViolation, "invalid_text_frame")
				return
			}
			_ = peer.sendText(ctx, []byte(`{"t":"pong"}`))
			continue
		}
		if msgType != websocket.MessageBinary {
			peer.close(websocket.StatusPolicyViolation, "invalid_frame")
			return
		}
		h.mu.Lock()
		slot := h.pairings[peer.key]
		var opp *peerConn
		var limiter *TokenBucket
		if slot != nil {
			limiter = slot.limiter
			if peer.role == "pair-host" {
				opp = slot.device
			} else {
				opp = slot.host
			}
		}
		h.mu.Unlock()
		if limiter == nil || !limiter.Allow(float64(len(data)), h.now()) {
			_ = peer.sendText(ctx, []byte(`{"t":"err","code":"rate_limited"}`))
			peer.close(websocket.StatusPolicyViolation, "rate_limited")
			h.logger.Log("ws.pair_rate_limited", routeID, "rate_limited", len(data))
			return
		}
		if opp == nil {
			_ = peer.sendText(ctx, []byte(`{"t":"peer_offline"}`))
			continue
		}
		_ = opp.sendBinary(ctx, data)
	}
}

func isPingFrame(data []byte) bool {
	var msg map[string]any
	if err := json.Unmarshal(data, &msg); err != nil {
		return false
	}
	if len(msg) != 1 {
		return false
	}
	t, ok := msg["t"].(string)
	return ok && t == "ping"
}

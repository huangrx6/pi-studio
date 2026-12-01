package main

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base32"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"
)

const maxControlBodyBytes = 16 * 1024

var base32LowerEncoding = base32.NewEncoding("abcdefghijklmnopqrstuvwxyz234567").WithPadding(base32.NoPadding)

func deriveHostID(sigPub []byte) string {
	sum := sha256.Sum256(sigPub)
	return base32LowerEncoding.EncodeToString(sum[:])[:26]
}

func isHex64(s string) bool {
	if len(s) != 64 {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return true
}

func isSafeID(s string) bool {
	if len(s) < 8 || len(s) > 64 {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_') {
			return false
		}
	}
	return true
}

func sha256HexBytes(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeError(w http.ResponseWriter, status int, code string) {
	writeJSON(w, status, map[string]string{"error": code})
}

type Server struct {
	cfg           Config
	store         *Store
	hub           *Hub
	logger        *SafeLogger
	now           func() time.Time
	ctrlHostLimit *SlidingWindowLimiter
	ctrlIPLimit   *SlidingWindowLimiter
	regIPLimit    *SlidingWindowLimiter
	nonces        *NonceCache
}

func NewServer(cfg Config, store *Store, logger *SafeLogger) *Server {
	nowFn := time.Now
	s := &Server{
		cfg:           cfg,
		store:         store,
		logger:        logger,
		now:           nowFn,
		ctrlHostLimit: NewSlidingWindowLimiter(time.Minute, cfg.ControlHostPerMin),
		ctrlIPLimit:   NewSlidingWindowLimiter(time.Minute, cfg.ControlIPPerMin),
		regIPLimit:    NewSlidingWindowLimiter(24*time.Hour, cfg.RegisterIPPerDay),
		nonces:        NewNonceCache(cfg.NonceTTL),
	}
	s.hub = NewHub(cfg, store, logger, func() time.Time { return s.now() })
	return s
}

func (s *Server) Routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/v1/health", s.handleHealth)
	mux.HandleFunc("/v1/ws", s.hub.HandleWS)
	mux.HandleFunc("/v1/hosts", s.handleRegisterHost)
	mux.HandleFunc("/v1/pairings", s.handleCreatePairing)
	mux.HandleFunc("/v1/routes/", s.handleRoute)
	return mux
}

func (s *Server) Prune(now time.Time) {
	s.store.Cleanup(now.UnixMilli(), s.cfg.RevokedRetention)
	s.ctrlHostLimit.Prune(now)
	s.ctrlIPLimit.Prune(now)
	s.regIPLimit.Prune(now)
	s.nonces.Prune(now)
	s.hub.Prune(now)
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method_not_allowed")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"status":           "ok",
		"version":          RelayVersion,
		"activeRoutes":     s.store.ActiveRouteCount(),
		"connectedSockets": s.hub.ConnectedSockets(),
	})
}

func (s *Server) readAndVerifyControl(w http.ResponseWriter, r *http.Request, allowUnregisteredPub func(body []byte) ([]byte, error)) (hostID string, rawBody []byte, ok bool) {
	now := s.now()
	clientIP := ExtractClientIP(r, s.cfg.TrustLoopbackXFF)
	if !s.ctrlIPLimit.Allow(clientIP, now) {
		s.logger.Log("control.rate_limited_ip", "", "rate_limited", 0)
		writeError(w, http.StatusTooManyRequests, "rate_limited")
		return "", nil, false
	}

	hostID = strings.TrimSpace(r.Header.Get("X-Pi-Host"))
	tsHeader := strings.TrimSpace(r.Header.Get("X-Pi-Ts"))
	nonce := strings.TrimSpace(r.Header.Get("X-Pi-Nonce"))
	sigHeader := strings.TrimSpace(r.Header.Get("X-Pi-Sig"))
	if len(hostID) != 26 || tsHeader == "" || len(nonce) < 16 || len(nonce) > 64 || sigHeader == "" {
		writeError(w, http.StatusUnauthorized, "bad_auth")
		return "", nil, false
	}

	tsMs, err := strconv.ParseInt(tsHeader, 10, 64)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "bad_auth")
		return "", nil, false
	}
	skew := now.UnixMilli() - tsMs
	if skew < 0 {
		skew = -skew
	}
	if skew > s.cfg.ClockSkew.Milliseconds() {
		writeError(w, http.StatusUnauthorized, "clock_skew")
		return "", nil, false
	}

	if !s.ctrlHostLimit.Allow(hostID, now) {
		s.logger.Log("control.rate_limited_host", "", "rate_limited", 0)
		writeError(w, http.StatusTooManyRequests, "rate_limited")
		return "", nil, false
	}

	limited := io.LimitReader(r.Body, maxControlBodyBytes+1)
	rawBody, err = io.ReadAll(limited)
	if err != nil || len(rawBody) > maxControlBodyBytes {
		writeError(w, http.StatusRequestEntityTooLarge, "body_too_large")
		return "", nil, false
	}

	var sigPub []byte
	if allowUnregisteredPub != nil {
		sigPub, err = allowUnregisteredPub(rawBody)
		if err != nil || len(sigPub) != ed25519.PublicKeySize {
			writeError(w, http.StatusUnauthorized, "bad_auth")
			return "", nil, false
		}
		if deriveHostID(sigPub) != hostID {
			writeError(w, http.StatusUnauthorized, "bad_auth")
			return "", nil, false
		}
	} else {
		hostRec, err := s.store.GetHost(hostID)
		if err != nil {
			writeError(w, http.StatusUnauthorized, "bad_auth")
			return "", nil, false
		}
		sigPub, err = base64.RawURLEncoding.DecodeString(hostRec.SigPub)
		if err != nil || len(sigPub) != ed25519.PublicKeySize {
			writeError(w, http.StatusUnauthorized, "bad_auth")
			return "", nil, false
		}
	}

	sigBytes, err := base64.RawURLEncoding.DecodeString(sigHeader)
	if err != nil || len(sigBytes) != ed25519.SignatureSize {
		writeError(w, http.StatusUnauthorized, "bad_auth")
		return "", nil, false
	}

	signingInput := fmt.Sprintf("%s\n%s\n%s\n%s\n%s",
		strings.ToUpper(r.Method),
		r.URL.Path,
		tsHeader,
		nonce,
		sha256HexBytes(rawBody),
	)
	if !ed25519.Verify(ed25519.PublicKey(sigPub), []byte(signingInput), sigBytes) {
		writeError(w, http.StatusUnauthorized, "bad_auth")
		return "", nil, false
	}

	nonceKey := hostID + ":" + nonce
	if !s.nonces.MarkIfFresh(nonceKey, now) {
		writeError(w, http.StatusUnauthorized, "replay_detected")
		return "", nil, false
	}
	return hostID, rawBody, true
}

func (s *Server) handleRegisterHost(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method_not_allowed")
		return
	}
	var parsed struct {
		SigPub string `json:"sigPub"`
	}
	hostID, _, ok := s.readAndVerifyControl(w, r, func(body []byte) ([]byte, error) {
		if err := json.Unmarshal(body, &parsed); err != nil {
			return nil, err
		}
		return base64.RawURLEncoding.DecodeString(parsed.SigPub)
	})
	if !ok {
		return
	}
	now := s.now()
	if _, err := s.store.GetHost(hostID); errors.Is(err, ErrNotFound) {
		clientIP := ExtractClientIP(r, s.cfg.TrustLoopbackXFF)
		if !s.regIPLimit.Allow(clientIP, now) {
			writeError(w, http.StatusTooManyRequests, "rate_limited")
			return
		}
	}
	rec, created, err := s.store.RegisterHost(hostID, parsed.SigPub, now.UnixMilli())
	if err != nil {
		if errors.Is(err, ErrHostKeyMismatch) {
			writeError(w, http.StatusConflict, "host_key_mismatch")
			return
		}
		writeError(w, http.StatusInternalServerError, "internal")
		return
	}
	s.logger.Log("host.registered", "", "", 0)
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	writeJSON(w, status, map[string]any{"hostId": rec.HostID, "created": created})
}

func (s *Server) handleCreatePairing(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method_not_allowed")
		return
	}
	hostID, rawBody, ok := s.readAndVerifyControl(w, r, nil)
	if !ok {
		return
	}
	var req struct {
		PairingID   string `json:"pairingId"`
		HostID      string `json:"hostId"`
		ProofHash   string `json:"proofHash"`
		RouteID     string `json:"routeId"`
		HostTokHash string `json:"hostTokHash"`
		DevTokHash  string `json:"devTokHash"`
		ExpiresAt   int64  `json:"expiresAt"`
	}
	if err := json.Unmarshal(rawBody, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_params")
		return
	}
	if req.HostID != "" && req.HostID != hostID {
		writeError(w, http.StatusForbidden, "forbidden")
		return
	}
	if !isSafeID(req.PairingID) || !isSafeID(req.RouteID) ||
		!isHex64(req.ProofHash) || !isHex64(req.HostTokHash) || !isHex64(req.DevTokHash) {
		writeError(w, http.StatusBadRequest, "invalid_params")
		return
	}
	nowMs := s.now().UnixMilli()
	maxPairingExp := nowMs + s.cfg.PairingTTL.Milliseconds()
	pairingExp := maxPairingExp
	if req.ExpiresAt > nowMs && req.ExpiresAt < maxPairingExp {
		pairingExp = req.ExpiresAt
	}
	routeExp := nowMs + s.cfg.PendingRouteTTL.Milliseconds()

	err := s.store.CreatePairing(hostID, req.PairingID, req.ProofHash, req.RouteID, req.HostTokHash, req.DevTokHash, nowMs, pairingExp, routeExp, s.cfg.MaxActiveRoutesHost)
	if err != nil {
		switch {
		case errors.Is(err, ErrPendingConflict):
			writeError(w, http.StatusConflict, "pairing_conflict")
		case errors.Is(err, ErrRouteRevoked):
			writeError(w, http.StatusConflict, "route_revoked")
		case errors.Is(err, ErrRouteLimit):
			writeError(w, http.StatusTooManyRequests, "limit_exceeded")
		default:
			writeError(w, http.StatusInternalServerError, "internal")
		}
		return
	}
	s.logger.Log("pairing.created", req.RouteID, "", 0)
	writeJSON(w, http.StatusOK, map[string]any{
		"pairingId":      req.PairingID,
		"routeId":        req.RouteID,
		"expiresAt":      pairingExp,
		"routeExpiresAt": routeExp,
	})
}

func (s *Server) handleRoute(w http.ResponseWriter, r *http.Request) {
	routeID := strings.TrimPrefix(r.URL.Path, "/v1/routes/")
	if !isSafeID(routeID) || strings.Contains(routeID, "/") {
		writeError(w, http.StatusBadRequest, "invalid_params")
		return
	}
	switch r.Method {
	case http.MethodPut:
		hostID, rawBody, ok := s.readAndVerifyControl(w, r, nil)
		if !ok {
			return
		}
		var req struct {
			HostTokHash string `json:"hostTokHash"`
			DevTokHash  string `json:"devTokHash"`
		}
		if err := json.Unmarshal(rawBody, &req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid_params")
			return
		}
		if !isHex64(req.HostTokHash) || !isHex64(req.DevTokHash) {
			writeError(w, http.StatusBadRequest, "invalid_params")
			return
		}
		err := s.store.UpsertActiveRoute(hostID, routeID, req.HostTokHash, req.DevTokHash, s.now().UnixMilli(), s.cfg.MaxActiveRoutesHost)
		if err != nil {
			switch {
			case errors.Is(err, ErrRouteRevoked):
				writeError(w, http.StatusConflict, "route_revoked")
			case errors.Is(err, ErrForbidden):
				writeError(w, http.StatusForbidden, "forbidden")
			case errors.Is(err, ErrRouteLimit):
				writeError(w, http.StatusTooManyRequests, "limit_exceeded")
			default:
				writeError(w, http.StatusInternalServerError, "internal")
			}
			return
		}
		s.logger.Log("route.activated", routeID, "", 0)
		writeJSON(w, http.StatusOK, map[string]any{"routeId": routeID, "state": "active"})

	case http.MethodDelete:
		hostID, _, ok := s.readAndVerifyControl(w, r, nil)
		if !ok {
			return
		}
		changed, err := s.store.RevokeRoute(hostID, routeID, s.now().UnixMilli())
		if err != nil {
			if errors.Is(err, ErrForbidden) {
				writeError(w, http.StatusForbidden, "forbidden")
				return
			}
			writeError(w, http.StatusInternalServerError, "internal")
			return
		}
		s.hub.RevokeRoute(routeID)
		s.logger.Log("route.revoked", routeID, "", 0)
		writeJSON(w, http.StatusOK, map[string]any{"routeId": routeID, "revoked": true, "existed": changed})

	default:
		writeError(w, http.StatusMethodNotAllowed, "method_not_allowed")
	}
}

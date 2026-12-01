package main

import (
	"os"
	"strconv"
	"time"
)

const (
	RelayVersion     = "0.1.0"
	RelaySubprotocol = "pi-relay.v1"

	CloseCodeReplaced = 4001
	CloseCodeRevoked  = 4002
)

type Config struct {
	ListenAddr            string
	DBPath                string
	MaxWSMessageBytes     int64
	RouteBytesPerSec      float64
	RouteBurstBytes       float64
	RouteReplacesPerMin   int
	MaxWSPerIP            int
	MaxUnauthWSPerIP      int
	AuthTimeout           time.Duration
	PairWaitTimeout       time.Duration
	MaxActiveRoutesHost   int
	MaxPendingPairHost    int
	ControlHostPerMin     int
	ControlIPPerMin       int
	RegisterIPPerDay      int
	ClockSkew             time.Duration
	NonceTTL              time.Duration
	PairingTTL            time.Duration
	PendingRouteTTL       time.Duration
	RevokedRetention      time.Duration
	CleanupInterval       time.Duration
	TrustLoopbackXFF      bool
}

func DefaultConfig() Config {
	return Config{
		ListenAddr:          envStr("PI_RELAY_LISTEN", "127.0.0.1:8787"),
		DBPath:              envStr("PI_RELAY_DB", "./pi-relay.sqlite"),
		MaxWSMessageBytes:   int64(envInt("PI_RELAY_MAX_WS_BYTES", 128*1024)),
		RouteBytesPerSec:    float64(envInt("PI_RELAY_ROUTE_BPS", 256*1024)),
		RouteBurstBytes:     float64(envInt("PI_RELAY_ROUTE_BURST", 1024*1024)),
		RouteReplacesPerMin: envInt("PI_RELAY_REPLACE_PER_MIN", 10),
		MaxWSPerIP:          envInt("PI_RELAY_MAX_WS_IP", 200),
		MaxUnauthWSPerIP:    envInt("PI_RELAY_MAX_UNAUTH_WS_IP", 20),
		AuthTimeout:         10 * time.Second,
		PairWaitTimeout:     60 * time.Second,
		MaxActiveRoutesHost: envInt("PI_RELAY_MAX_ROUTES_HOST", 10),
		MaxPendingPairHost:  1,
		ControlHostPerMin:   envInt("PI_RELAY_CTRL_HOST_MIN", 30),
		ControlIPPerMin:     envInt("PI_RELAY_CTRL_IP_MIN", 60),
		RegisterIPPerDay:    envInt("PI_RELAY_REG_IP_DAY", 20),
		ClockSkew:           120 * time.Second,
		NonceTTL:            240 * time.Second,
		PairingTTL:          300 * time.Second,
		PendingRouteTTL:     600 * time.Second,
		RevokedRetention:    30 * 24 * time.Hour,
		CleanupInterval:     time.Minute,
		TrustLoopbackXFF:    true,
	}
}

func envStr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func envInt(key string, fallback int) int {
	if v := os.Getenv(key); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			return n
		}
	}
	return fallback
}

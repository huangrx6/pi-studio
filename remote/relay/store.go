package main

import (
	"crypto/subtle"
	"database/sql"
	"errors"
	"fmt"
	"time"

	_ "modernc.org/sqlite"
)

var (
	ErrNotFound         = errors.New("not_found")
	ErrRouteRevoked     = errors.New("route_revoked")
	ErrPendingConflict  = errors.New("pending_conflict")
	ErrRouteLimit       = errors.New("route_limit")
	ErrForbidden        = errors.New("forbidden")
	ErrHostKeyMismatch  = errors.New("host_key_mismatch")
)

type HostRecord struct {
	HostID    string
	SigPub    string
	CreatedAt int64
}

type RouteRecord struct {
	RouteID     string
	HostID      string
	HostTokHash string
	DevTokHash  string
	State       string // pending | active | revoked
	ExpiresAt   *int64
	CreatedAt   int64
	RevokedAt   *int64
}

type PairingRecord struct {
	PairingID string
	ProofHash string
	RouteID   string
	ExpiresAt int64
	Consumed  bool
}

type Store struct {
	db *sql.DB
}

func OpenStore(dbPath string) (*Store, error) {
	dsn := dbPath
	if dbPath != ":memory:" {
		dsn = fmt.Sprintf("file:%s?_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)&_pragma=synchronous(NORMAL)", dbPath)
	}
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	if _, err := db.Exec(`
		CREATE TABLE IF NOT EXISTS hosts (
			host_id TEXT PRIMARY KEY,
			sig_pub TEXT NOT NULL,
			created_at INTEGER NOT NULL
		);
		CREATE TABLE IF NOT EXISTS routes (
			route_id TEXT PRIMARY KEY,
			host_id TEXT NOT NULL,
			host_tok_hash TEXT NOT NULL,
			dev_tok_hash TEXT NOT NULL,
			state TEXT NOT NULL,
			expires_at INTEGER,
			created_at INTEGER NOT NULL,
			revoked_at INTEGER
		);
		CREATE INDEX IF NOT EXISTS idx_routes_host_state ON routes(host_id, state);
		CREATE TABLE IF NOT EXISTS pairings (
			pairing_id TEXT PRIMARY KEY,
			proof_hash TEXT UNIQUE NOT NULL,
			route_id TEXT NOT NULL,
			expires_at INTEGER NOT NULL,
			consumed INTEGER NOT NULL DEFAULT 0
		);
		CREATE INDEX IF NOT EXISTS idx_pairings_route ON pairings(route_id);
	`); err != nil {
		_ = db.Close()
		return nil, err
	}
	return &Store{db: db}, nil
}

func (s *Store) Close() error {
	return s.db.Close()
}

func (s *Store) RegisterHost(hostID, sigPub string, nowMs int64) (*HostRecord, bool, error) {
	var existing HostRecord
	err := s.db.QueryRow(`SELECT host_id, sig_pub, created_at FROM hosts WHERE host_id = ?`, hostID).
		Scan(&existing.HostID, &existing.SigPub, &existing.CreatedAt)
	if err == nil {
		if existing.SigPub != sigPub {
			return nil, false, ErrHostKeyMismatch
		}
		return &existing, false, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return nil, false, err
	}
	if _, err := s.db.Exec(`INSERT INTO hosts(host_id, sig_pub, created_at) VALUES(?, ?, ?)`, hostID, sigPub, nowMs); err != nil {
		return nil, false, err
	}
	return &HostRecord{HostID: hostID, SigPub: sigPub, CreatedAt: nowMs}, true, nil
}

func (s *Store) GetHost(hostID string) (*HostRecord, error) {
	var rec HostRecord
	err := s.db.QueryRow(`SELECT host_id, sig_pub, created_at FROM hosts WHERE host_id = ?`, hostID).
		Scan(&rec.HostID, &rec.SigPub, &rec.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &rec, nil
}

func (s *Store) CreatePairing(hostID, pairingID, proofHash, routeID, hostTokHash, devTokHash string, nowMs, pairingExpiresMs, routeExpiresMs int64, maxActiveRoutes int) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	// Clean expired pairings & pending routes for this host first so they do not block new pairings.
	if _, err := tx.Exec(`DELETE FROM pairings WHERE expires_at <= ? OR consumed = 1`, nowMs); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM routes WHERE state = 'pending' AND expires_at IS NOT NULL AND expires_at <= ?`, nowMs); err != nil {
		return err
	}

	// Replace any stale unconsumed pending pairing owned by this same authenticated host
	// so desktop restarts or UI refreshes never lock the host out for 5 minutes,
	// while still strictly maintaining at most 1 pending pairing per host.
	if _, err := tx.Exec(`
		DELETE FROM pairings WHERE route_id IN (
			SELECT route_id FROM routes WHERE host_id = ? AND state = 'pending'
		)
	`, hostID); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM routes WHERE host_id = ? AND state = 'pending'`, hostID); err != nil {
		return err
	}

	var activeCount int
	if err := tx.QueryRow(`SELECT COUNT(1) FROM routes WHERE host_id = ? AND state = 'active'`, hostID).Scan(&activeCount); err != nil {
		return err
	}
	if activeCount >= maxActiveRoutes {
		return ErrRouteLimit
	}

	// Ensure route_id is not a previously revoked terminal route.
	var existingState string
	err = tx.QueryRow(`SELECT state FROM routes WHERE route_id = ?`, routeID).Scan(&existingState)
	if err == nil {
		if existingState == "revoked" {
			return ErrRouteRevoked
		}
		return ErrPendingConflict
	} else if !errors.Is(err, sql.ErrNoRows) {
		return err
	}

	if _, err := tx.Exec(
		`INSERT INTO routes(route_id, host_id, host_tok_hash, dev_tok_hash, state, expires_at, created_at) VALUES(?, ?, ?, ?, 'pending', ?, ?)`,
		routeID, hostID, hostTokHash, devTokHash, routeExpiresMs, nowMs,
	); err != nil {
		return err
	}
	if _, err := tx.Exec(
		`INSERT INTO pairings(pairing_id, proof_hash, route_id, expires_at, consumed) VALUES(?, ?, ?, ?, 0)`,
		pairingID, proofHash, routeID, pairingExpiresMs,
	); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) UpsertActiveRoute(hostID, routeID, hostTokHash, devTokHash string, nowMs int64, maxActiveRoutes int) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	var existingHost, existingState string
	err = tx.QueryRow(`SELECT host_id, state FROM routes WHERE route_id = ?`, routeID).Scan(&existingHost, &existingState)
	if err == nil {
		if existingHost != hostID {
			return ErrForbidden
		}
		if existingState == "revoked" {
			// Security Invariant 8: revoked is terminal, never resurrect.
			return ErrRouteRevoked
		}
		if existingState != "active" {
			var activeCount int
			if err := tx.QueryRow(`SELECT COUNT(1) FROM routes WHERE host_id = ? AND state = 'active'`, hostID).Scan(&activeCount); err != nil {
				return err
			}
			if activeCount >= maxActiveRoutes {
				return ErrRouteLimit
			}
		}
		if _, err := tx.Exec(
			`UPDATE routes SET host_tok_hash = ?, dev_tok_hash = ?, state = 'active', expires_at = NULL WHERE route_id = ?`,
			hostTokHash, devTokHash, routeID,
		); err != nil {
			return err
		}
		return tx.Commit()
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return err
	}

	var activeCount int
	if err := tx.QueryRow(`SELECT COUNT(1) FROM routes WHERE host_id = ? AND state = 'active'`, hostID).Scan(&activeCount); err != nil {
		return err
	}
	if activeCount >= maxActiveRoutes {
		return ErrRouteLimit
	}
	if _, err := tx.Exec(
		`INSERT INTO routes(route_id, host_id, host_tok_hash, dev_tok_hash, state, expires_at, created_at) VALUES(?, ?, ?, ?, 'active', NULL, ?)`,
		routeID, hostID, hostTokHash, devTokHash, nowMs,
	); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) RevokeRoute(hostID, routeID string, nowMs int64) (bool, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback() }()

	var existingHost, existingState string
	err = tx.QueryRow(`SELECT host_id, state FROM routes WHERE route_id = ?`, routeID).Scan(&existingHost, &existingState)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if existingHost != hostID {
		return false, ErrForbidden
	}
	if existingState == "pending" {
		// Pending routes rejected/cancelled during pairing can be cleanly removed along with pairing.
		if _, err := tx.Exec(`DELETE FROM pairings WHERE route_id = ?`, routeID); err != nil {
			return false, err
		}
		if _, err := tx.Exec(`DELETE FROM routes WHERE route_id = ?`, routeID); err != nil {
			return false, err
		}
		return true, tx.Commit()
	}
	if existingState != "revoked" {
		if _, err := tx.Exec(`UPDATE routes SET state = 'revoked', expires_at = NULL, revoked_at = ? WHERE route_id = ?`, nowMs, routeID); err != nil {
			return false, err
		}
	}
	if _, err := tx.Exec(`DELETE FROM pairings WHERE route_id = ?`, routeID); err != nil {
		return false, err
	}
	return true, tx.Commit()
}

func (s *Store) GetRoute(routeID string, nowMs int64) (*RouteRecord, error) {
	var rec RouteRecord
	var expiresAt, revokedAt sql.NullInt64
	err := s.db.QueryRow(
		`SELECT route_id, host_id, host_tok_hash, dev_tok_hash, state, expires_at, created_at, revoked_at FROM routes WHERE route_id = ?`,
		routeID,
	).Scan(&rec.RouteID, &rec.HostID, &rec.HostTokHash, &rec.DevTokHash, &rec.State, &expiresAt, &rec.CreatedAt, &revokedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	if expiresAt.Valid {
		v := expiresAt.Int64
		rec.ExpiresAt = &v
		if rec.State == "pending" && v <= nowMs {
			_, _ = s.db.Exec(`DELETE FROM routes WHERE route_id = ? AND state = 'pending'`, routeID)
			return nil, ErrNotFound
		}
	}
	if revokedAt.Valid {
		v := revokedAt.Int64
		rec.RevokedAt = &v
	}
	return &rec, nil
}

func (s *Store) GetPairingByProofHash(proofHash string, nowMs int64) (*PairingRecord, error) {
	var rec PairingRecord
	var consumed int
	err := s.db.QueryRow(
		`SELECT pairing_id, proof_hash, route_id, expires_at, consumed FROM pairings WHERE proof_hash = ?`,
		proofHash,
	).Scan(&rec.PairingID, &rec.ProofHash, &rec.RouteID, &rec.ExpiresAt, &consumed)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	rec.Consumed = consumed != 0
	if rec.Consumed || rec.ExpiresAt <= nowMs {
		_, _ = s.db.Exec(`DELETE FROM pairings WHERE pairing_id = ?`, rec.PairingID)
		return nil, ErrNotFound
	}
	return &rec, nil
}

func (s *Store) DeletePairing(pairingID string) {
	_, _ = s.db.Exec(`DELETE FROM pairings WHERE pairing_id = ?`, pairingID)
}

func (s *Store) ActiveRouteCount() int {
	var n int
	_ = s.db.QueryRow(`SELECT COUNT(1) FROM routes WHERE state = 'active'`).Scan(&n)
	return n
}

func (s *Store) Cleanup(nowMs int64, revokedRetention time.Duration) {
	revokedCutoff := nowMs - revokedRetention.Milliseconds()
	_, _ = s.db.Exec(`DELETE FROM pairings WHERE consumed = 1 OR expires_at <= ?`, nowMs)
	_, _ = s.db.Exec(`DELETE FROM routes WHERE state = 'pending' AND expires_at IS NOT NULL AND expires_at <= ?`, nowMs)
	_, _ = s.db.Exec(`DELETE FROM routes WHERE state = 'revoked' AND revoked_at IS NOT NULL AND revoked_at <= ?`, revokedCutoff)
}

func ConstantTimeHexEqual(a, b string) bool {
	if len(a) != len(b) || len(a) == 0 {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1
}

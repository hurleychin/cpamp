package monitoring

import (
	"crypto/rand"
	"encoding/base64"
	"maps"
	"slices"
	"sync"
	"time"
	"weak"
)

const (
	sessionSectionTree        = "tree"
	sessionSectionTimeline    = "timeline"
	sessionSectionComposition = "composition"
	sessionSectionRequests    = "requests"
	sessionSectionList        = "list"

	sessionSnapshotTTL      = 5 * time.Minute
	maxSessionSnapshots     = 8
	maxSessionSnapshotBytes = 64 << 20
	maxSessionCacheBytes    = 128 << 20
	maxSessionCacheEvents   = 200_000
	sessionTokenLength      = 24 // 18 random bytes, unpadded base64url
)

var (
	sessionSnapshots        = sessionSnapshotCache{snapshots: make(map[string]*sessionSnapshot)}
	sessionBuildSlots       = make(chan struct{}, 2)
	sessionReconcileMu      sync.Mutex
	sessionReconcileSecrets = make(map[weak.Pointer[Service]][32]byte)
)

type sessionRootDetail struct {
	nodes       []AnalyticsSessionNode
	timeline    []AnalyticsSessionTimelineRow
	bucketMS    int64
	composition []AnalyticsSessionCompositionRow
	requests    []AnalyticsSessionRequestRow
}

type sessionCursorPosition struct {
	section string
	root    int
	offset  int
}

type sessionSnapshot struct {
	id      string
	result  AnalyticsSessionsResponse
	roots   map[string]int
	details []sessionRootDetail
	bytes   int
	events  int

	// All fields below are protected by the process cache mutex. Service owns
	// one manager database scope; equal IDs/tickets cannot cross that boundary.
	owner     *Service
	listLimit int
	expiresAt time.Time
	timer     *time.Timer
	cursors   map[string]sessionCursorPosition
	tickets   map[sessionCursorPosition]string
}

type sessionSnapshotCache struct {
	mu        sync.Mutex
	snapshots map[string]*sessionSnapshot
	bytes     int
	events    int
}

func newSessionToken() string {
	var random [18]byte
	rand.Read(random[:])
	return base64.RawURLEncoding.EncodeToString(random[:])
}

// The secret outlives individual snapshots without extending the service's
// lifetime. A new service, even on the same store, gets a separate scope.
func sessionReconcileSecret(owner *Service) [32]byte {
	sessionReconcileMu.Lock()
	defer sessionReconcileMu.Unlock()
	key := weak.Make(owner)
	if secret, ok := sessionReconcileSecrets[key]; ok {
		return secret
	}
	for existing := range sessionReconcileSecrets {
		if existing.Value() == nil {
			delete(sessionReconcileSecrets, existing)
		}
	}
	var secret [32]byte
	rand.Read(secret[:])
	sessionReconcileSecrets[key] = secret
	return secret
}

func splitSessionToken(token string) (string, bool) {
	if len(token) != 2*sessionTokenLength+1 || token[sessionTokenLength] != '.' {
		return "", false
	}
	return token[:sessionTokenLength], true
}

func (c *sessionSnapshotCache) publish(owner *Service, s *sessionSnapshot, limit, page int, selectedKey *string) (*AnalyticsSessionsResponse, error) {
	if s.bytes > maxSessionSnapshotBytes || s.events > maxSessionCacheEvents {
		return nil, ErrSessionQueryBudget
	}
	s.listLimit = limit
	if len(s.result.Rows) == 0 {
		s.result.GeneratedAtMS = time.Now().UnixMilli()
		return s.listPage(page), nil
	}
	// Reconcile only against the new filtered roots, independently of the
	// requested page. Neither the old snapshot nor its detail ref is needed.
	var selected *AnalyticsSessionRow
	if selectedKey != nil && *selectedKey != "" {
		for i := range s.result.Rows {
			if s.result.Rows[i].ReconcileKey == *selectedKey {
				selected = new(cloneSessionRow(s.result.Rows[i]))
				break
			}
		}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	now := time.Now()
	for id, candidate := range c.snapshots {
		if !now.Before(candidate.expiresAt) {
			c.evict(id)
		}
	}
	for len(c.snapshots) >= maxSessionSnapshots || c.bytes+s.bytes > maxSessionCacheBytes || c.events+s.events > maxSessionCacheEvents {
		var oldest *sessionSnapshot
		for _, candidate := range c.snapshots {
			if oldest == nil || candidate.expiresAt.Before(oldest.expiresAt) {
				oldest = candidate
			}
		}
		c.evict(oldest.id)
	}
	s.owner = owner
	s.result.GeneratedAtMS = now.UnixMilli()
	s.expiresAt = now.Add(sessionSnapshotTTL)
	s.cursors = make(map[string]sessionCursorPosition)
	s.tickets = make(map[sessionCursorPosition]string)
	c.snapshots[s.id] = s
	c.bytes += s.bytes
	c.events += s.events
	// Do not wait for another user's request to release expired evidence.
	id := s.id
	s.timer = time.AfterFunc(sessionSnapshotTTL, func() {
		c.mu.Lock()
		defer c.mu.Unlock()
		if candidate := c.snapshots[id]; candidate == s {
			c.evict(id)
		}
	})
	result := s.listPage(page)
	result.SelectedSession = selected
	return result, nil
}

func (c *sessionSnapshotCache) evict(id string) {
	s := c.snapshots[id]
	if s == nil {
		return
	}
	if s.timer != nil {
		s.timer.Stop()
	}
	delete(c.snapshots, id)
	c.bytes -= s.bytes
	c.events -= s.events
}

func (c *sessionSnapshotCache) authorizedSnapshot(owner *Service, token string) *sessionSnapshot {
	id, ok := splitSessionToken(token)
	if !ok {
		return nil
	}
	s := c.snapshots[id]
	if s == nil || s.owner != owner {
		return nil
	}
	if !time.Now().Before(s.expiresAt) {
		c.evict(id)
		return nil
	}
	return s
}

func (c *sessionSnapshotCache) listPage(owner *Service, cursor string, limit *int) (*AnalyticsSessionsResponse, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	s := c.authorizedSnapshot(owner, cursor)
	if s == nil {
		return nil, ErrSessionExpired
	}
	position, found := s.cursors[cursor]
	if !found || position.section != sessionSectionList {
		return nil, ErrSessionExpired
	}
	// The same page boundaries must work in either direction. An omitted
	// limit inherits the snapshot size; changing it requires a new snapshot.
	if limit != nil && *limit != s.listLimit {
		return nil, ErrSessionRequest
	}
	return s.listPage(position.offset/s.listLimit + 1), nil
}

func (s *sessionSnapshot) listPage(page int) *AnalyticsSessionsResponse {
	// Clamp before computing an offset, even for the largest requested page.
	total, limit := len(s.result.Rows), s.listLimit
	page = min(page, max(1, (total+limit-1)/limit))
	offset := (page - 1) * limit
	result := s.result
	result.Page = page
	end := min(offset+limit, total)
	result.Rows = make([]AnalyticsSessionRow, 0, end-offset)
	for _, row := range s.result.Rows[offset:end] {
		result.Rows = append(result.Rows, cloneSessionRow(row))
	}
	copySessionSummary(&result.Summary)
	result.NextCursor = s.nextCursor(sessionSectionList, 0, end, total)
	if page > 1 {
		result.PreviousCursor = s.nextCursor(sessionSectionList, 0, offset-limit, total)
	}
	return &result
}

func (c *sessionSnapshotCache) detailPage(owner *Service, req AnalyticsSessionDetailRequest, limit int) (*AnalyticsSessionDetailResponse, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	s := c.authorizedSnapshot(owner, req.SessionRef)
	if s == nil {
		return nil, ErrSessionExpired
	}
	root, found := s.roots[req.SessionRef]
	if !found {
		return nil, ErrSessionExpired
	}
	offset := 0
	if req.Cursor != nil {
		if len(*req.Cursor) != 2*sessionTokenLength+1 {
			return nil, ErrSessionExpired
		}
		position, found := s.cursors[*req.Cursor]
		if !found || position.root != root || position.section != req.Section {
			return nil, ErrSessionExpired
		}
		offset = position.offset
	}
	result := &AnalyticsSessionDetailResponse{
		Session: cloneSessionRow(s.result.Rows[root]), Section: req.Section,
		Nodes: []AnalyticsSessionNode{}, Timeline: []AnalyticsSessionTimelineRow{},
		Composition: []AnalyticsSessionCompositionRow{}, Requests: []AnalyticsSessionRequestRow{},
	}
	detail := s.details[root]
	var end, total int
	switch req.Section {
	case sessionSectionTree:
		total = len(detail.nodes)
		end = min(offset+limit, total)
		for _, node := range detail.nodes[offset:end] {
			node.ParentRef = cloneSessionPointer(node.ParentRef)
			node.Anomalies = slices.Clone(node.Anomalies)
			copySessionMetrics(&node.Own)
			copySessionMetrics(&node.Inclusive)
			result.Nodes = append(result.Nodes, node)
		}
	case sessionSectionTimeline:
		result.TimelineBucketMS = new(detail.bucketMS)
		total = len(detail.timeline)
		end = min(offset+limit, total)
		for _, point := range detail.timeline[offset:end] {
			copySessionMetrics(&point.Metrics)
			result.Timeline = append(result.Timeline, point)
		}
	case sessionSectionComposition:
		total = len(detail.composition)
		end = min(offset+limit, total)
		for _, item := range detail.composition[offset:end] {
			copySessionMetrics(&item.Metrics)
			result.Composition = append(result.Composition, item)
		}
	case sessionSectionRequests:
		total = len(detail.requests)
		end = min(offset+limit, total)
		for _, item := range detail.requests[offset:end] {
			item.CostUSD = cloneSessionPointer(item.CostUSD)
			item.CacheHitRate = cloneSessionPointer(item.CacheHitRate)
			result.Requests = append(result.Requests, item)
		}
	}
	result.Total = total
	result.NextCursor = s.nextCursor(req.Section, root, end, total)
	return result, nil
}

func (s *sessionSnapshot) nextCursor(section string, root, offset, total int) *string {
	if offset >= total {
		return nil
	}
	position := sessionCursorPosition{section: section, root: root, offset: offset}
	if existing := s.tickets[position]; existing != "" {
		return &existing
	}
	ticket := s.id + "." + newSessionToken()
	s.cursors[ticket] = position
	s.tickets[position] = ticket
	return &ticket
}

func cloneSessionRow(row AnalyticsSessionRow) AnalyticsSessionRow {
	row.ClientCategories = slices.Clone(row.ClientCategories)
	row.Models = slices.Clone(row.Models)
	row.Anomalies = slices.Clone(row.Anomalies)
	copySessionMetrics(&row.Own)
	copySessionMetrics(&row.Inclusive)
	return row
}

func copySessionSummary(summary *AnalyticsSessionSummary) {
	summary.Anomalies = maps.Clone(summary.Anomalies)
	copySessionMetrics(&summary.RootMetrics)
	copySessionMetrics(&summary.ChildMetrics)
}

func copySessionMetrics(metrics *SessionMetrics) {
	metrics.CostUSD = cloneSessionPointer(metrics.CostUSD)
	metrics.CacheHitRate = cloneSessionPointer(metrics.CacheHitRate)
}

func cloneSessionPointer[T any](value *T) *T {
	if value == nil {
		return nil
	}
	return new(*value)
}

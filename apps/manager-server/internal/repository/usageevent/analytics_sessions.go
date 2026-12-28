package usageevent

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"strings"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/usage"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/usageidentity"
)
const (
	maxSessionIDBytes                = 512
	maxSessionDisplayFieldBytes      = 192
	maxSessionIdentityFieldBytes     = 64 * 1024
	maxSessionOversizedIdentityBytes = 4 * 1024 * 1024
	maxSessionUserAgentChars         = 512
	maxSessionWindowRows             = 100_000
	maxSessionAncestorRows           = 1_000_000
	maxSessionAncestorIdentities     = maxSessionWindowRows
	sessionAncestorBatchSize     = 128
	maxUnindexedSessionRows      = 20_000
	sessionAncestorIndex         = "idx_usage_events_session_ancestry"

	// Match strings.TrimSpace's Unicode White_Space set. SQLite lower only
	// needs to handle ASCII: a valid Key digest has 64 ASCII hex digits.
	// Keep these expressions in sync with the registered partial index.
	sessionKeySQL            = `lower(trim(api_key_hash, char(9,10,11,12,13,32,133,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288)))`
	sessionIDSQL             = `cast(session_id as text) collate binary`
	sessionIndexPredicateSQL = `length(cast(api_key_hash as blob)) <= 128
		and length(cast(session_id as blob)) between 1 and 512`
)

var (
	ErrSessionScanBudget = errors.New("session event scan exceeds work limits")
	// ErrSessionAncestorIndexUnavailable is not resolved by narrowing the activity window.
	ErrSessionAncestorIndexUnavailable = errors.New("session ancestor lookup requires database index preparation")
)

// SessionIdentity is meaningful only inside the enclosing manager's event database.
// The digest is from the client Key column, never from the upstream credential.
// These values are transient and must never be serialized to the client.
type SessionIdentity struct {
	KeyDigest string
	SessionID string
}

// SessionEdge is independent of analytics activity filters. An invalid parent
// cannot be treated as a root declaration.
type SessionEdge struct {
	Identity      SessionIdentity
	ParentID      string
	InvalidParent bool
}

type SessionEvent struct {
	Identity             SessionIdentity
	TimestampMS          int64
	AnalyticsModel       string
	RequestedModel       string
	BillingModel         string
	Provider             string
	RawProvider          string
	RawProviderOversized bool
	Credential           string
	AuthFile             string
	AuthIndex            string
	AuthLabel            string
	Account              string
	ClientCategory       string
	ServiceTier          string
	Failed         bool
	TotalTokens    int64
	InputTokens    int64
	OutputTokens   int64
	Reasoning      int64
	CachedTokens   int64
	CacheRead      int64
	CacheCreation  int64
	CacheHitTokens int64
	CacheHitInput  int64
}

func SessionEventWatermarkTx(ctx context.Context, tx *sql.Tx) (int64, error) {
	var watermark int64
	err := tx.QueryRowContext(ctx, `select coalesce(max(id), 0) from usage_events`).Scan(&watermark)
	return watermark, err
}

// StreamSessionEventsTx enumerates matched requests once in stable time/row-ID
// order, without materializing headers, bodies, request IDs or upstream secrets.
func StreamSessionEventsTx(ctx context.Context, tx *sql.Tx, filter AnalyticsFilter, watermark int64, visit func(SessionEvent) error) error {
	wantedClientCategories := normalizeLowerFilterValues(filter.ClientCategories)
	var wantedClientSet map[string]struct{}
	sqlFilter := filter
	if len(wantedClientCategories) > 0 {
		wantedClientSet = make(map[string]struct{}, len(wantedClientCategories))
		for _, cat := range wantedClientCategories {
			wantedClientSet[cat] = struct{}{}
		}
		sqlFilter.ClientCategories = nil
	}
	where, args := analyticsWhere(sqlFilter)
	_, wantsUnknown := wantedClientSet["unknown"]
	if len(wantedClientCategories) > 0 && !wantsUnknown {
		// Include blank stored client_category rows so read-time User-Agent fallback
		// classification remains consistent with client_category filters without
		// mutating historical rows. When filtering for "unknown", skip SQL pre-filtering
		// so non-canonical legacy values classify identically to unfiltered queries.
		clause := "(trim(coalesce(client_category, '')) = '' or lower(trim(client_category)) in (select value from json_each(?)))"
		if where == "" {
			where = "where " + clause
		} else {
			where += " and " + clause
		}
		args = append(args, encodeJSONFilterValues(wantedClientCategories))
	}
	if where == "" {
		where = "where 1=1"
	}
	analyticsModel := usageidentity.SQLRequestAnalyticsModelExpression("model", "requested_model")
	requestedModel := usageidentity.SQLEffectiveRequestedModelExpression("model", "requested_model")
	rawProviderExpr := "coalesce(nullif(trim(auth_provider_snapshot), ''), trim(coalesce(provider, '')), '')"
	normProviderExpr := NormalizedEventProviderSQL("")
	boundedProviderSQL := fmt.Sprintf(
		"case when length(cast(%s as blob)) <= %d then %s else '' end",
		normProviderExpr, maxSessionDisplayFieldBytes, normProviderExpr,
	)
	boundedRawProviderSQL := fmt.Sprintf(
		"case when length(cast(%s as blob)) <= %d then %s else '' end",
		rawProviderExpr, maxSessionDisplayFieldBytes, rawProviderExpr,
	)
	rawProviderOversizedSQL := fmt.Sprintf(
		"length(cast(%s as blob)) > %d",
		rawProviderExpr, maxSessionDisplayFieldBytes,
	)
	// Stream exact bounded identity bytes (up to maxSessionIdentityFieldBytes) for
	// per-row SHA-256 grouping without CTE materialization or SQLite sorting; rows
	// exceeding the field cap trigger ErrSessionScanBudget before scanning the value.
	providerKeySQL := fmt.Sprintf(
		"case when length(cast(%s as blob)) <= %d and length(cast(%s as blob)) <= %d then 'n:' || %s when length(cast(%s as blob)) <= %d then 'r:' || %s else '' end",
		rawProviderExpr, maxSessionDisplayFieldBytes, normProviderExpr, maxSessionDisplayFieldBytes, normProviderExpr,
		rawProviderExpr, maxSessionIdentityFieldBytes, rawProviderExpr,
	)
	authFileKeySQL := fmt.Sprintf(
		"case when length(cast(trim(coalesce(auth_file_snapshot, '')) as blob)) <= %d then trim(coalesce(auth_file_snapshot, '')) else '' end",
		maxSessionIdentityFieldBytes,
	)
	authIndexKeySQL := fmt.Sprintf(
		"case when length(cast(trim(coalesce(auth_index, '')) as blob)) <= %d then trim(coalesce(auth_index, '')) else '' end",
		maxSessionIdentityFieldBytes,
	)
	identityOverCapSQL := fmt.Sprintf(
		"((trim(coalesce(auth_file_snapshot, '')) <> '' or trim(coalesce(auth_index, '')) <> '' or length(cast(trim(coalesce(auth_label_snapshot, '')) as blob)) between 1 and %d or length(cast(trim(coalesce(account_snapshot, '')) as blob)) between 1 and %d) and (length(cast(%s as blob)) > %d or length(cast(trim(coalesce(auth_file_snapshot, '')) as blob)) > %d or length(cast(trim(coalesce(auth_index, '')) as blob)) > %d))",
		maxSessionDisplayFieldBytes, maxSessionDisplayFieldBytes,
		rawProviderExpr, maxSessionIdentityFieldBytes,
		maxSessionIdentityFieldBytes, maxSessionIdentityFieldBytes,
	)
	query := fmt.Sprintf(`select
		timestamp_ms,
		case when length(cast(api_key_hash as blob)) <= 128 then api_key_hash end,
		case when length(cast(session_id as blob)) <= %d then session_id end,
		%s, %s, coalesce(nullif(resolved_model, ''), %s),
		%s, %s, %s,
		%s, %s, %s, %s,
		case when length(cast(trim(auth_file_snapshot) as blob)) between 1 and %d then trim(auth_file_snapshot) else '' end,
		case when length(cast(trim(auth_index) as blob)) between 1 and 128 then trim(auth_index) else '' end,
		case when length(cast(trim(auth_label_snapshot) as blob)) between 1 and %d then trim(auth_label_snapshot) else '' end,
		case when length(cast(trim(account_snapshot) as blob)) between 1 and %d then trim(account_snapshot) else '' end,
		coalesce(client_category, ''),
		case when trim(coalesce(client_category, '')) = '' then substr(coalesce(user_agent, ''), 1, %d) else '' end,
		coalesce(service_tier, ''), failed != 0,
		coalesce(total_tokens, 0), coalesce(normalized_total_input_tokens, input_tokens, 0),
		coalesce(output_tokens, 0), coalesce(reasoning_tokens, 0),
		coalesce(cached_tokens, 0), coalesce(cache_tokens, 0),
		coalesce(cache_read_tokens, 0), coalesce(cache_creation_tokens, 0),
		normalized_cache_read_tokens
	from usage_events
	%s and id <= ? order by timestamp_ms, id limit ?`,
		maxSessionIDBytes, analyticsModel, requestedModel, analyticsModel,
		boundedProviderSQL, boundedRawProviderSQL, rawProviderOversizedSQL,
		providerKeySQL, authFileKeySQL, authIndexKeySQL, identityOverCapSQL,
		maxSessionDisplayFieldBytes, maxSessionDisplayFieldBytes, maxSessionDisplayFieldBytes,
		maxSessionUserAgentChars, where)
	rows, err := tx.QueryContext(ctx, query, append(args, watermark, maxSessionWindowRows+1)...)
	if err != nil {
		return err
	}
	defer rows.Close()

	var oversizedIdentityBytes int
	for count := 0; rows.Next(); count++ {
		if count == maxSessionWindowRows {
			return ErrSessionScanBudget
		}
		var event SessionEvent
		var digest, sessionID sql.NullString
		var providerKey, authFileKey, authIndexKey string
		var identityOverCap bool
		var rawCategory, rawUserAgent string
		var cached, cache int64
		var normalizedRead sql.NullInt64
		if err := rows.Scan(&event.TimestampMS, &digest, &sessionID,
			&event.AnalyticsModel, &event.RequestedModel, &event.BillingModel,
			&event.Provider, &event.RawProvider, &event.RawProviderOversized,
			&providerKey, &authFileKey, &authIndexKey, &identityOverCap,
			&event.AuthFile, &event.AuthIndex, &event.AuthLabel, &event.Account,
			&rawCategory, &rawUserAgent, &event.ServiceTier, &event.Failed,
			&event.TotalTokens, &event.InputTokens, &event.OutputTokens, &event.Reasoning,
			&cached, &cache, &event.CacheRead, &event.CacheCreation, &normalizedRead); err != nil {
			return err
		}
		if identityOverCap {
			return ErrSessionScanBudget
		}
		if len(providerKey) > maxSessionDisplayFieldBytes+2 || len(authFileKey) > 512 || len(authIndexKey) > 512 {
			oversizedIdentityBytes += len(providerKey) + len(authFileKey) + len(authIndexKey)
			if oversizedIdentityBytes > maxSessionOversizedIdentityBytes {
				return ErrSessionScanBudget
			}
		}
		event.Credential = sessionEventCredentialDigest(providerKey, authFileKey, authIndexKey, event.AuthLabel, event.Account)
		event.ClientCategory = usage.NormalizeClientCategory(rawCategory)
		if event.ClientCategory == "" && strings.TrimSpace(rawCategory) == "" && strings.TrimSpace(rawUserAgent) != "" {
			event.ClientCategory = usage.ClassifyUserAgent(rawUserAgent)
		}
		if len(wantedClientSet) > 0 {
			effective := event.ClientCategory
			if effective == "" {
				effective = "unknown"
			}
			if _, ok := wantedClientSet[effective]; !ok {
				continue
			}
		}
		event.Identity = strictSessionIdentity(digest.String, sessionID.String)
		event.CachedTokens = usage.CompatibleCachedTokens(cached, cache, event.CacheRead, event.CacheCreation)
		// The normalized bucket already includes compatible legacy cached tokens.
		cacheHitLegacy, cacheHitRead := event.CachedTokens, event.CacheRead
		if normalizedRead.Valid {
			cacheHitLegacy, cacheHitRead = 0, normalizedRead.Int64
		}
		event.CacheHitTokens, event.CacheHitInput = usage.CacheHitTotals(event.BillingModel, event.InputTokens, cacheHitLegacy, cacheHitRead, event.CacheCreation)
		if err := visit(event); err != nil {
			return err
		}
	}
	return rows.Err()
}

// StreamSessionAncestorEdgesTx visits each observed declaration for the seeds
// and their transitive parents under the same client Key and row watermark.
// It does not apply the activity window or other activity filters. Repeated
// declarations may be emitted; each identity is looked up only once. The
// caller must discard visited edges if this call returns an error.
func StreamSessionAncestorEdgesTx(ctx context.Context, tx *sql.Tx, watermark int64, seeds []SessionIdentity, visit func(SessionEdge) error) error {
	return streamSessionAncestorEdgesTx(ctx, tx, watermark, seeds, maxSessionAncestorRows, visit)
}

func streamSessionAncestorEdgesTx(ctx context.Context, tx *sql.Tx, watermark int64, seeds []SessionIdentity, rowBudget int, visit func(SessionEdge) error) error {
	var pending []SessionIdentity
	seen := make(map[SessionIdentity]struct{})
	enqueue := func(identity SessionIdentity) error {
		if _, ok := seen[identity]; ok {
			return nil
		}
		if len(seen) == maxSessionAncestorIdentities {
			return ErrSessionScanBudget
		}
		seen[identity] = struct{}{}
		pending = append(pending, identity)
		return nil
	}
	for _, seed := range seeds {
		if id := strictSessionIdentity(seed.KeyDigest, seed.SessionID); id != (SessionIdentity{}) {
			if err := enqueue(id); err != nil {
				return err
			}
		}
	}
	if len(pending) == 0 {
		return nil
	}

	var indexed bool
	if err := tx.QueryRowContext(ctx, `select exists(select 1 from sqlite_master
		where type = 'index' and tbl_name = 'usage_events' and name = ?)`, sessionAncestorIndex).Scan(&indexed); err != nil {
		return err
	}
	var fallback map[SessionIdentity][]SessionEdge
	if !indexed {
		keys := make(map[string]struct{})
		for _, seed := range pending {
			keys[seed.KeyDigest] = struct{}{}
		}
		var err error
		fallback, err = loadSessionAncestorFallback(ctx, tx, watermark, keys)
		if err != nil {
			return err
		}
	}

	for len(pending) != 0 {
		if err := ctx.Err(); err != nil {
			return err
		}
		batch := pending[:min(len(pending), sessionAncestorBatchSize)]
		pending = pending[len(batch):]
		accept := func(edge SessionEdge) error {
			if rowBudget == 0 {
				return ErrSessionScanBudget
			}
			rowBudget--
			if !edge.InvalidParent && edge.ParentID != "" {
				if err := enqueue(SessionIdentity{KeyDigest: edge.Identity.KeyDigest, SessionID: edge.ParentID}); err != nil {
					return err
				}
			}
			return visit(edge)
		}
		if indexed {
			if err := streamSessionAncestorBatch(ctx, tx, watermark, batch, rowBudget+1, accept); err != nil {
				return err
			}
			continue
		}
		for _, identity := range batch {
			for _, edge := range fallback[identity] {
				if err := accept(edge); err != nil {
					return err
				}
			}
		}
	}
	return ctx.Err()
}

const sessionParentColumnsSQL = `case when length(cast(parent_session_id as blob)) <= 512 then parent_session_id end,
	coalesce(length(cast(parent_session_id as blob)) > 512, 0)`

func sessionAncestorBatchQuery(size int) string {
	// Keep the tuples on the outside and require the lookup index: a plan
	// that scans unrelated retained rows does not satisfy the work bound.
	return `with seeds(key_digest, sid) as (values ` + strings.Repeat(`(?,?),`, size-1) + `(?,?))
		select seeds.key_digest, seeds.sid, ` + sessionParentColumnsSQL + `
		from seeds cross join usage_events indexed by ` + sessionAncestorIndex + `
		where ` + sessionKeySQL + ` = seeds.key_digest and ` + sessionIDSQL + ` = seeds.sid
		and ` + sessionIndexPredicateSQL + ` and id <= ? limit ?`
}

func streamSessionAncestorBatch(ctx context.Context, tx *sql.Tx, watermark int64, batch []SessionIdentity, limit int, visit func(SessionEdge) error) error {
	args := make([]any, 0, 2*len(batch)+2)
	for _, id := range batch {
		args = append(args, id.KeyDigest, id.SessionID)
	}
	rows, err := tx.QueryContext(ctx, sessionAncestorBatchQuery(len(batch)), append(args, watermark, limit)...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		edge, err := scanSessionEdge(rows)
		if err != nil {
			return err
		}
		if err := visit(edge); err != nil {
			return err
		}
	}
	return rows.Err()
}

func loadSessionAncestorFallback(ctx context.Context, tx *sql.Tx, watermark int64, keys map[string]struct{}) (map[SessionIdentity][]SessionEdge, error) {
	// Probe at most maxUnindexedSessionRows+1 PK entries in this snapshot.
	// A global fallback limit is not a selected-ancestry budget failure.
	var tooLarge bool
	if err := tx.QueryRowContext(ctx, `select exists(select 1 from usage_events not indexed
		where id <= ? limit 1 offset ?)`, watermark, maxUnindexedSessionRows).Scan(&tooLarge); err != nil {
		return nil, err
	}
	if tooLarge {
		return nil, ErrSessionAncestorIndexUnavailable
	}
	rows, err := tx.QueryContext(ctx, `select api_key_hash, session_id, `+sessionParentColumnsSQL+`
		from usage_events not indexed where id <= ? and `+sessionIndexPredicateSQL, watermark)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	edges := make(map[SessionIdentity][]SessionEdge)
	for rows.Next() {
		edge, err := scanSessionEdge(rows)
		if err != nil {
			return nil, err
		}
		edge.Identity = strictSessionIdentity(edge.Identity.KeyDigest, edge.Identity.SessionID)
		if _, selected := keys[edge.Identity.KeyDigest]; selected {
			edges[edge.Identity] = append(edges[edge.Identity], edge)
		}
	}
	return edges, rows.Err()
}

func scanSessionEdge(rows *sql.Rows) (SessionEdge, error) {
	var parentID sql.NullString
	var edge SessionEdge
	if err := rows.Scan(&edge.Identity.KeyDigest, &edge.Identity.SessionID, &parentID, &edge.InvalidParent); err != nil {
		return SessionEdge{}, err
	}
	if strings.TrimSpace(parentID.String) != "" {
		edge.ParentID = parentID.String
	}
	return edge, nil
}

func strictSessionIdentity(digest, sessionID string) SessionIdentity {
	digest = strings.ToLower(strings.TrimSpace(digest))
	if !usage.IsCanonicalSHA256Hex(digest) || strings.TrimSpace(sessionID) == "" || len(sessionID) > maxSessionIDBytes {
		return SessionIdentity{}
	}
	// Keep session IDs byte-exact; only the digest is normalized.
	return SessionIdentity{KeyDigest: digest, SessionID: sessionID}
}

func sessionEventCredentialDigest(providerKey, authFileKey, authIndexKey, authLabel, account string) string {
	provID := strings.TrimSpace(providerKey)
	fileID := strings.TrimSpace(authFileKey)
	indexID := strings.TrimSpace(authIndexKey)
	labelID := strings.TrimSpace(authLabel)
	accountID := strings.TrimSpace(account)
	if fileID == "" && indexID == "" && labelID == "" && accountID == "" {
		return ""
	}
	h := sha256.New()
	writePart := func(tag, value string) {
		var n [4]byte
		binary.LittleEndian.PutUint32(n[:], uint32(len(value)))
		_, _ = h.Write([]byte(tag))
		_, _ = h.Write(n[:])
		_, _ = h.Write([]byte(value))
	}
	writePart("p", provID)
	if fileID != "" || indexID != "" {
		writePart("f", fileID)
		writePart("i", indexID)
	} else {
		writePart("l", labelID)
		writePart("a", accountID)
	}
	var sum [sha256.Size]byte
	return "cred:" + base64.RawURLEncoding.EncodeToString(h.Sum(sum[:0]))
}

package gcs

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	defaultAPIBase  = "https://storage.googleapis.com"
	storageScope    = "https://www.googleapis.com/auth/devstorage.read_only"
	maxObjectBytes  = 32 << 20
	maxMetaBytes    = 1 << 20
	maxTokenBytes   = 1 << 20
	tokenRefreshPad = 2 * time.Minute
)

var (
	ErrNotFound     = errors.New("gcs object not found")
	ErrTooLarge     = errors.New("gcs object exceeds max size")
	ErrUnauthorized = errors.New("gcs credentials missing or rejected")
)

type ObjectMeta struct {
	Name         string
	ContentType  string
	CacheControl string
	ETag         string
	Generation   string
	Size         int64
	Metadata     map[string]string
}

type Object struct {
	ObjectMeta
	Body []byte
}

type ObjectStore interface {
	Stat(ctx context.Context, bucket, object string) (*ObjectMeta, error)
	Get(ctx context.Context, bucket, object string) (*Object, error)
}

type externalAccountConfig struct {
	Type                           string `json:"type"`
	Audience                       string `json:"audience"`
	SubjectTokenType               string `json:"subject_token_type"`
	TokenURL                       string `json:"token_url"`
	ServiceAccountImpersonationURL string `json:"service_account_impersonation_url"`
	CredentialSource               struct {
		File string `json:"file"`
	} `json:"credential_source"`
}

type Client struct {
	baseURL    string
	httpClient *http.Client
	ext        *externalAccountConfig
	emulator   bool
	now        func() time.Time

	mu        sync.Mutex
	token     string
	expiresAt time.Time
}

func NewClientFromEnv(httpClient *http.Client) (*Client, error) {
	if httpClient == nil {
		httpClient = &http.Client{Timeout: 15 * time.Second}
	}
	if emu := strings.TrimSpace(os.Getenv("STORAGE_EMULATOR_HOST")); emu != "" {
		if !strings.Contains(emu, "://") {
			emu = "http://" + emu
		}
		return &Client{
			baseURL:    strings.TrimRight(emu, "/"),
			httpClient: httpClient,
			emulator:   true,
			now:        time.Now,
		}, nil
	}

	credPath := strings.TrimSpace(os.Getenv("GOOGLE_APPLICATION_CREDENTIALS"))
	if credPath == "" {
		return nil, fmt.Errorf("%w: set GOOGLE_APPLICATION_CREDENTIALS or STORAGE_EMULATOR_HOST", ErrUnauthorized)
	}
	raw, err := os.ReadFile(credPath)
	if err != nil {
		return nil, fmt.Errorf("read credentials %s: %w", credPath, err)
	}
	var cfg externalAccountConfig
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return nil, fmt.Errorf("parse credentials %s: %w", credPath, err)
	}
	if cfg.Type != "external_account" {
		return nil, fmt.Errorf("%w: unsupported credential type %q", ErrUnauthorized, cfg.Type)
	}
	if cfg.Audience == "" || cfg.SubjectTokenType == "" || cfg.TokenURL == "" || cfg.CredentialSource.File == "" {
		return nil, fmt.Errorf("%w: incomplete external_account fields", ErrUnauthorized)
	}
	return &Client{
		baseURL:    defaultAPIBase,
		httpClient: httpClient,
		ext:        &cfg,
		now:        time.Now,
	}, nil
}

func (c *Client) objectURL(bucket, object string, media bool) string {
	u := fmt.Sprintf("%s/storage/v1/b/%s/o/%s", c.baseURL, url.PathEscape(bucket), url.PathEscape(object))
	if media {
		return u + "?alt=media"
	}
	return u
}

func (c *Client) Stat(ctx context.Context, bucket, object string) (*ObjectMeta, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.objectURL(bucket, object, false), nil)
	if err != nil {
		return nil, err
	}
	if err := c.authorize(ctx, req); err != nil {
		return nil, err
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusNotFound {
		return nil, ErrNotFound
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return nil, fmt.Errorf("gcs stat %d: %s", resp.StatusCode, strings.TrimSpace(string(msg)))
	}

	raw, err := readLimited(resp.Body, maxMetaBytes)
	if err != nil {
		return nil, err
	}
	var payload struct {
		Name         string            `json:"name"`
		ContentType  string            `json:"contentType"`
		CacheControl string            `json:"cacheControl"`
		ETag         string            `json:"etag"`
		Generation   json.RawMessage   `json:"generation"`
		Size         json.RawMessage   `json:"size"`
		Metadata     map[string]string `json:"metadata"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return nil, fmt.Errorf("decode gcs metadata: %w", err)
	}
	return &ObjectMeta{
		Name:         payload.Name,
		ContentType:  payload.ContentType,
		CacheControl: payload.CacheControl,
		ETag:         payload.ETag,
		Generation:   parseFlexString(payload.Generation),
		Size:         parseFlexInt64(payload.Size),
		Metadata:     payload.Metadata,
	}, nil
}

func (c *Client) Get(ctx context.Context, bucket, object string) (*Object, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.objectURL(bucket, object, true), nil)
	if err != nil {
		return nil, err
	}
	if err := c.authorize(ctx, req); err != nil {
		return nil, err
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusNotFound {
		return nil, ErrNotFound
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return nil, fmt.Errorf("gcs get %d: %s", resp.StatusCode, strings.TrimSpace(string(msg)))
	}

	body, err := readLimited(resp.Body, maxObjectBytes)
	if err != nil {
		return nil, err
	}
	return &Object{
		ObjectMeta: ObjectMeta{
			Name:         object,
			ContentType:  resp.Header.Get("Content-Type"),
			CacheControl: resp.Header.Get("Cache-Control"),
			ETag:         resp.Header.Get("ETag"),
			Generation:   resp.Header.Get("X-Goog-Generation"),
			Size:         int64(len(body)),
		},
		Body: body,
	}, nil
}

func (c *Client) authorize(ctx context.Context, req *http.Request) error {
	if c.emulator {
		return nil
	}
	tok, err := c.accessToken(ctx)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+tok)
	return nil
}

func (c *Client) accessToken(ctx context.Context) (string, error) {
	c.mu.Lock()
	if c.token != "" && c.now().Add(tokenRefreshPad).Before(c.expiresAt) {
		tok := c.token
		c.mu.Unlock()
		return tok, nil
	}
	c.mu.Unlock()

	subjectBytes, err := os.ReadFile(c.ext.CredentialSource.File)
	if err != nil {
		return "", fmt.Errorf("read subject token %s: %w", c.ext.CredentialSource.File, err)
	}
	subjectToken := strings.TrimSpace(string(subjectBytes))
	if subjectToken == "" {
		return "", fmt.Errorf("%w: empty subject token", ErrUnauthorized)
	}

	exchangeScope := storageScope
	if c.ext.ServiceAccountImpersonationURL != "" {
		exchangeScope = "https://www.googleapis.com/auth/iam"
	}

	form := url.Values{
		"grant_type":           {"urn:ietf:params:oauth:grant-type:token-exchange"},
		"requested_token_type": {"urn:ietf:params:oauth:token-type:access_token"},
		"audience":             {c.ext.Audience},
		"scope":                {exchangeScope},
		"subject_token_type":   {c.ext.SubjectTokenType},
		"subject_token":        {subjectToken},
	}
	stsReq, err := http.NewRequestWithContext(ctx, http.MethodPost, c.ext.TokenURL, strings.NewReader(form.Encode()))
	if err != nil {
		return "", err
	}
	stsReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	stsResp, err := c.httpClient.Do(stsReq)
	if err != nil {
		return "", fmt.Errorf("sts token exchange: %w", err)
	}
	defer stsResp.Body.Close()

	stsRaw, err := readLimited(stsResp.Body, maxTokenBytes)
	if err != nil {
		return "", err
	}
	if stsResp.StatusCode < 200 || stsResp.StatusCode >= 300 {
		return "", fmt.Errorf("sts token exchange %d: %s", stsResp.StatusCode, strings.TrimSpace(string(stsRaw)))
	}
	var stsBody struct {
		AccessToken string `json:"access_token"`
		ExpiresIn   int64  `json:"expires_in"`
	}
	if err := json.Unmarshal(stsRaw, &stsBody); err != nil || stsBody.AccessToken == "" {
		return "", fmt.Errorf("decode sts response: %w", err)
	}

	tok := stsBody.AccessToken
	ttl := time.Duration(stsBody.ExpiresIn) * time.Second
	if ttl <= 0 {
		ttl = 30 * time.Minute
	}
	exp := c.now().Add(ttl)

	if c.ext.ServiceAccountImpersonationURL != "" {
		bodyBytes, _ := json.Marshal(struct {
			Scope []string `json:"scope"`
		}{Scope: []string{storageScope}})
		iamReq, err := http.NewRequestWithContext(ctx, http.MethodPost, c.ext.ServiceAccountImpersonationURL, bytes.NewReader(bodyBytes))
		if err != nil {
			return "", err
		}
		iamReq.Header.Set("Authorization", "Bearer "+stsBody.AccessToken)
		iamReq.Header.Set("Content-Type", "application/json")
		iamResp, err := c.httpClient.Do(iamReq)
		if err != nil {
			return "", fmt.Errorf("iam impersonation: %w", err)
		}
		defer iamResp.Body.Close()

		iamRaw, err := readLimited(iamResp.Body, maxTokenBytes)
		if err != nil {
			return "", err
		}
		if iamResp.StatusCode < 200 || iamResp.StatusCode >= 300 {
			return "", fmt.Errorf("iam impersonation %d: %s", iamResp.StatusCode, strings.TrimSpace(string(iamRaw)))
		}
		var iamBody struct {
			AccessToken string `json:"accessToken"`
			ExpireTime  string `json:"expireTime"`
		}
		if err := json.Unmarshal(iamRaw, &iamBody); err != nil || iamBody.AccessToken == "" {
			return "", fmt.Errorf("decode iam response: %w", err)
		}
		tok = iamBody.AccessToken
		if parsed, err := time.Parse(time.RFC3339, iamBody.ExpireTime); err == nil {
			exp = parsed
		}
	}

	c.mu.Lock()
	c.token = tok
	c.expiresAt = exp
	c.mu.Unlock()
	return tok, nil
}

func readLimited(r io.Reader, limit int64) ([]byte, error) {
	b, err := io.ReadAll(io.LimitReader(r, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(b)) > limit {
		return nil, ErrTooLarge
	}
	return b, nil
}

func parseFlexString(raw json.RawMessage) string {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" {
		return ""
	}
	var s string
	if err := json.Unmarshal(raw, &s); err == nil {
		return s
	}
	return strings.Trim(trimmed, `"`)
}

func parseFlexInt64(raw json.RawMessage) int64 {
	s := parseFlexString(raw)
	if s == "" {
		return 0
	}
	n, _ := strconv.ParseInt(s, 10, 64)
	return n
}

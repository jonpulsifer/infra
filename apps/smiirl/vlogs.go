package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"time"
)

var vlogsURL = envOr("SMIIRL_VICTORIALOGS_URL", "http://victoria-logs-server.monitoring.svc.cluster.local:9428")

const vlogsAccountID = "1"

const screenedStream = `{namespace="pbx",container="asterisk"} "pbx-event kind=screened" -"Executing"`

var robocallsEvery = time.Minute

var vlogsClient = &http.Client{Timeout: 5 * time.Second}

func robocallsCount(now time.Time, loc *time.Location) (int, error) {
	y, m, d := now.In(loc).Date()
	since := time.Date(y, m, d, 0, 0, 0, 0, loc)
	q := fmt.Sprintf("_time:[%s, now] %s | stats count() as hits", since.Format(time.RFC3339), screenedStream)

	req, err := http.NewRequest(http.MethodGet, vlogsURL+"/select/logsql/query?"+url.Values{"query": {q}}.Encode(), nil)
	if err != nil {
		return 0, err
	}
	req.Header.Set("AccountID", vlogsAccountID)
	resp, err := vlogsClient.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<12))
		return 0, fmt.Errorf("logsql: %s: %s", resp.Status, b)
	}
	var body struct {
		Hits string `json:"hits"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&body); err != nil {
		return 0, err
	}
	return strconv.Atoi(body.Hits)
}

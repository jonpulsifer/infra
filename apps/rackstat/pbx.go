package main

import (
	"context"
	"strconv"
	"strings"
)

type PBX struct {
	Lines []PhoneLine `json:"lines"`
	OnAir bool        `json:"on_air"`
}

type PhoneLine struct {
	Line    int  `json:"line"`
	Handset bool `json:"handset"`
	Trunk   bool `json:"trunk"`
}

const (
	queryPBXEndpoints = `asterisk_endpoints_state{namespace="pbx", resource=~"line[1-4]"}`
	queryPBXTrunks    = `asterisk_pjsip_outbound_registration_status{namespace="pbx"}`
	queryPBXCalls     = `asterisk_calls_count{namespace="pbx"}`
)

var lineSubAccount = map[int]string{
	1: "168847_cathy",
	2: "168847_recorded",
	3: "168847_sandbox",
	4: "168847_1994",
}

func collectPBX(ctx context.Context, src promSource) (*PBX, error) {
	endpoints, err := src.Query(ctx, queryPBXEndpoints)
	if err != nil {
		return nil, err
	}
	trunks, _ := src.Query(ctx, queryPBXTrunks)
	calls, _ := src.Query(ctx, queryPBXCalls)

	handsetOnline := map[int]bool{}
	for _, sm := range endpoints {
		n := lineNumber(sm.Metric["resource"])
		if n == 0 {
			continue
		}
		handsetOnline[n] = sm.Value == 2
	}

	trunkRegistered := map[string]bool{}
	for _, sm := range trunks {
		acct := subAccount(sm.Metric["username"])
		if acct == "" {
			continue
		}
		trunkRegistered[acct] = sm.Value == 1
	}

	lines := make([]PhoneLine, 4)
	for i := 1; i <= 4; i++ {
		lines[i-1] = PhoneLine{
			Line:    i,
			Handset: handsetOnline[i],
			Trunk:   trunkRegistered[lineSubAccount[i]],
		}
	}

	onAir := false
	for _, sm := range calls {
		if sm.Value > 0 {
			onAir = true
			break
		}
	}

	return &PBX{Lines: lines, OnAir: onAir}, nil
}

func lineNumber(resource string) int {
	rest, ok := strings.CutPrefix(resource, "line")
	if !ok {
		return 0
	}
	n, err := strconv.Atoi(rest)
	if err != nil {
		return 0
	}
	return n
}

func subAccount(username string) string {
	rest, ok := strings.CutPrefix(username, "sip:")
	if !ok {
		return ""
	}
	acct, _, _ := strings.Cut(rest, "@")
	return acct
}

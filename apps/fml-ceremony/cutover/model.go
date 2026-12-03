package cutover

import (
	"fmt"
	"slices"
)

type gen uint8

const (
	genOld gen = iota
	genNew
)

func (g gen) String() string {
	if g == genNew {
		return "new"
	}
	return "old"
}

const (
	folly = iota
	offsite
	numClusters
)

var clusterName = [numClusters]string{"folly", "offsite"}

type chain struct{ CA, Int, Root gen }

func (c chain) homogeneous() bool { return c.CA == c.Int && c.Int == c.Root }

func (c chain) String() string {
	return fmt.Sprintf("{ca:%s int:%s root:%s}", c.CA, c.Int, c.Root)
}

type State struct {
	Minted    bool
	PathLenOK bool
	OldEscrow bool
	OPAnchors gen
	OldBurned bool

	TFSigned gen

	FileRoot  gen
	FileInt   gen
	FileCA    [numClusters]gen
	FileChain [numClusters]chain
	JWKS      [numClusters]int
	Committed bool
	Verified  bool

	FileBundleOffsiteCA  gen
	FileBundleFollyChain chain
	LiveBundleOffsiteCA  gen
	LiveBundleFollyChain chain

	ClosureCA    [numClusters]gen
	ClosureChain [numClusters]chain
	Cfssl        [numClusters]gen
	KCMPub       [numClusters]chain
	PodCA        [numClusters]chain
	PodProc      [numClusters]chain

	CAFilePoisoned [numClusters]bool
}

type Params struct {
	Guarded bool

	RotateClusterCAKey bool
}

type action struct {
	name    string
	enabled func(State, Params) bool
	apply   func(State, Params) State
}

func always(State, Params) bool { return true }

func actions(p Params) []action {
	as := []action{
		{
			name:    "ceremony: mint anchors (pathLen 2 / 1)",
			enabled: func(s State, _ Params) bool { return !s.Minted },
			apply: func(s State, _ Params) State {
				s.Minted, s.PathLenOK = true, true
				return s
			},
		},
		{
			name:    "ceremony: mint anchors (pathLen 0 — the Go zero value)",
			enabled: func(s State, _ Params) bool { return !s.Minted },
			apply: func(s State, _ Params) State {
				s.Minted, s.PathLenOK = true, false
				return s
			},
		},
		{
			name:    "1password: preserve the superseded Intermediate item",
			enabled: func(s State, _ Params) bool { return !s.OldEscrow && s.OPAnchors == genOld },
			apply:   func(s State, _ Params) State { s.OldEscrow = true; return s },
		},
		{
			name: "1password: publish the new ca.crt and ca.key",
			enabled: func(s State, p Params) bool {
				if !s.Minted || s.OPAnchors == genNew {
					return false
				}
				return !p.Guarded || s.OldEscrow
			},
			apply: func(s State, _ Params) State { s.OPAnchors = genNew; return s },
		},
		{
			name:    "atlantis: apply terraform/pki",
			enabled: func(s State, _ Params) bool { return s.TFSigned != s.OPAnchors },
			apply:   func(s State, _ Params) State { s.TFSigned = s.OPAnchors; return s },
		},
		{
			name:    "mise run pki:verify",
			enabled: always,
			apply: func(s State, _ Params) State {
				s.Verified = s.PathLenOK && s.certsCoherent()
				return s
			},
		},
		{
			name: "git: merge terraform/pki/certs to main",
			enabled: func(s State, p Params) bool {
				if s.Committed {
					return false
				}
				return !p.Guarded || s.Verified
			},
			apply: func(s State, _ Params) State { s.Committed = true; return s },
		},
		{
			name:    "flux: reconcile the spindrift CA bundle",
			enabled: func(s State, _ Params) bool { return s.Committed },
			apply: func(s State, _ Params) State {
				s.LiveBundleOffsiteCA = s.FileBundleOffsiteCA
				s.LiveBundleFollyChain = s.FileBundleFollyChain
				return s
			},
		},
		{
			name: "1password: destroy the superseded anchors",
			enabled: func(s State, p Params) bool {
				if s.OldBurned {
					return false
				}
				if !p.Guarded {
					return true
				}
				for c := range numClusters {
					if s.PodProc[c] != (chain{genNew, genNew, genNew}) ||
						s.KCMPub[c] != (chain{genNew, genNew, genNew}) ||
						s.ClosureCA[c] != genNew || s.Cfssl[c] != genNew {
						return false
					}
				}
				return s.LiveBundleFollyChain == chain{genNew, genNew, genNew} &&
					s.LiveBundleOffsiteCA == genNew
			},
			apply: func(s State, _ Params) State { s.OldBurned = true; s.OldEscrow = false; return s },
		},
	}

	for c := range numClusters {
		c := c
		as = append(as,
			action{
				name:    "scripts/pki/post-rotate.sh " + clusterName[c],
				enabled: always,
				apply: func(s State, _ Params) State {
					s.FileRoot, s.FileInt = s.OPAnchors, s.OPAnchors
					s.FileCA[c] = s.TFSigned
					s.FileChain[c] = chain{CA: s.FileCA[c], Int: s.FileInt, Root: s.FileRoot}
					s.JWKS[c] = 1
					s.FileBundleOffsiteCA = s.FileCA[offsite]
					s.FileBundleFollyChain = s.FileChain[folly]
					s.Committed, s.Verified = false, false
					return s
				},
			},
			action{
				name:    "nixos-rebuild " + clusterName[c],
				enabled: func(s State, _ Params) bool { return s.Committed },
				apply: func(s State, _ Params) State {
					s.ClosureCA[c] = s.FileCA[c]
					s.ClosureChain[c] = s.FileChain[c]
					return s
				},
			},
			action{
				name:    "systemctl restart cfssl (" + clusterName[c] + ")",
				enabled: func(s State, _ Params) bool { return s.Cfssl[c] != s.ClosureCA[c] },
				apply:   func(s State, _ Params) State { s.Cfssl[c] = s.ClosureCA[c]; return s },
			},
			action{
				name:    "systemctl restart kube-controller-manager (" + clusterName[c] + ")",
				enabled: func(s State, _ Params) bool { return s.KCMPub[c] != s.ClosureChain[c] },
				apply:   func(s State, _ Params) State { s.KCMPub[c] = s.ClosureChain[c]; return s },
			},
			action{
				name:    "kubelet: refresh projected ca.crt (" + clusterName[c] + ")",
				enabled: func(s State, _ Params) bool { return s.PodCA[c] != s.KCMPub[c] },
				apply:   func(s State, _ Params) State { s.PodCA[c] = s.KCMPub[c]; return s },
			},
			action{
				name:    "kubectl rollout restart openssl clients (" + clusterName[c] + ")",
				enabled: func(s State, _ Params) bool { return s.PodProc[c] != s.PodCA[c] },
				apply:   func(s State, _ Params) State { s.PodProc[c] = s.PodCA[c]; return s },
			},
		)
	}

	if p.Guarded {
		return as
	}

	for c := range numClusters {
		c := c
		as = append(as,
			action{
				name:    "operator: merge the chain into " + clusterName[c] + "-ca-bundle.pem",
				enabled: func(s State, _ Params) bool { return !s.CAFilePoisoned[c] },
				apply:   func(s State, _ Params) State { s.CAFilePoisoned[c] = true; return s },
			},
			action{
				name:    "operator: keep " + clusterName[c] + "-sa-signer-prev.pem for overlap",
				enabled: func(s State, _ Params) bool { return s.JWKS[c] == 1 },
				apply:   func(s State, _ Params) State { s.JWKS[c] = 2; return s },
			},
		)
	}
	return as
}

func (s State) certsCoherent() bool {
	if s.FileInt != s.FileRoot {
		return false
	}
	for c := range numClusters {
		if s.FileCA[c] != s.FileInt {
			return false
		}
		if s.FileChain[c] != (chain{CA: s.FileCA[c], Int: s.FileInt, Root: s.FileRoot}) {
			return false
		}
	}
	return true
}

func (s State) opensslUsable(store chain) bool {
	if !store.homogeneous() {
		return false
	}
	return store.Root != genNew || s.PathLenOK
}

func (s State) violations(p Params) []string {
	var v []string
	for c := range numClusters {
		name := clusterName[c]

		if s.CAFilePoisoned[c] {
			v = append(v, name+": the FML anchors are in caFile, so anything issued under the FML Root authenticates to the API server")
		}

		if s.JWKS[c] > 1 {
			v = append(v, fmt.Sprintf("%s: oidc/%s/jwks.json publishes %d entries for one signer key, so the same kid appears twice", name, name, s.JWKS[c]))
		}

		if p.RotateClusterCAKey && s.ClosureCA[c] != s.Cfssl[c] {
			v = append(v, fmt.Sprintf("%s: caFile carries the %s cluster CA while cfssl issues under the %s one, so kubectl, Flux and Prometheus cannot verify the API server", name, s.ClosureCA[c], s.Cfssl[c]))
		}

		if !s.opensslUsable(s.PodProc[c]) {
			v = append(v, fmt.Sprintf("%s: pods hold ca.crt %s, which no full-path validator can build a path out of", name, s.PodProc[c]))
		}

		if !s.opensslUsable(s.KCMPub[c]) {
			v = append(v, fmt.Sprintf("%s: kube-root-ca.crt is %s", name, s.KCMPub[c]))
		}

		if !s.opensslUsable(s.ClosureChain[c]) {
			v = append(v, fmt.Sprintf("%s: --root-ca-file on disk is %s", name, s.ClosureChain[c]))
		}
	}

	if !s.opensslUsable(s.LiveBundleFollyChain) {
		v = append(v, fmt.Sprintf("spindrift: the folly half of NODE_EXTRA_CA_CERTS is %s, so offsite cannot reach folly.lolwtf.ca:6443", s.LiveBundleFollyChain))
	}

	if s.OldBurned {
		for c := range numClusters {
			if s.PodProc[c].Root == genOld || s.KCMPub[c].Root == genOld || s.ClosureChain[c].Root == genOld {
				v = append(v, clusterName[c]+": the superseded anchors are destroyed while pods, kube-root-ca.crt or --root-ca-file still name them")
			}
		}
		if s.LiveBundleFollyChain.Root == genOld {
			v = append(v, "spindrift: the superseded anchors are destroyed while NODE_EXTRA_CA_CERTS still names them")
		}
	}

	if s.Committed && !s.Verified {
		v = append(v, "terraform/pki/certs is on main without pki:verify having passed against it; hosts auto-upgrade from main on their own timer")
	}
	return v
}

func Initial() State {
	old := chain{genOld, genOld, genOld}
	s := State{FileBundleOffsiteCA: genOld, FileBundleFollyChain: old, LiveBundleOffsiteCA: genOld, LiveBundleFollyChain: old}
	for c := range numClusters {
		s.FileChain[c] = old
		s.ClosureChain[c] = old
		s.KCMPub[c] = old
		s.PodCA[c] = old
		s.PodProc[c] = old
		s.JWKS[c] = 1
	}
	return s
}

func (s State) Done() bool {
	if !s.OldBurned || !s.Verified || !s.Committed || s.OPAnchors != genNew || s.TFSigned != genNew {
		return false
	}
	all := chain{genNew, genNew, genNew}
	for c := range numClusters {
		if s.PodProc[c] != all || s.KCMPub[c] != all || s.ClosureChain[c] != all ||
			s.ClosureCA[c] != genNew || s.Cfssl[c] != genNew || s.JWKS[c] != 1 {
			return false
		}
	}
	return s.LiveBundleFollyChain == all && s.LiveBundleOffsiteCA == genNew
}

type Trace struct {
	Steps      []string
	Violations []string
}

func (t Trace) String() string {
	out := ""
	for i, s := range t.Steps {
		out += fmt.Sprintf("  %2d. %s\n", i+1, s)
	}
	for _, v := range t.Violations {
		out += "  !! " + v + "\n"
	}
	return out
}

type node struct {
	parent *node
	step   string
}

func (n *node) steps() []string {
	var out []string
	for cur := n; cur != nil && cur.parent != nil; cur = cur.parent {
		out = append(out, cur.step)
	}
	slices.Reverse(out)
	return out
}

func Search(p Params, limit int) (bad []Trace, doneReachable bool, visited int) {
	as := actions(p)
	seen := map[State]bool{Initial(): true}
	queue := []struct {
		s State
		n *node
	}{{Initial(), &node{}}}
	reported := map[string]bool{}

	for len(queue) > 0 {
		cur := queue[0]
		queue = queue[1:]
		visited++

		if v := cur.s.violations(p); len(v) > 0 {
			if !reported[v[0]] && len(bad) < limit {
				reported[v[0]] = true
				bad = append(bad, Trace{Steps: cur.n.steps(), Violations: v})
			}
			continue
		}
		if cur.s.Done() {
			doneReachable = true
		}

		for _, a := range as {
			if !a.enabled(cur.s, p) {
				continue
			}
			next := a.apply(cur.s, p)
			if next == cur.s || seen[next] {
				continue
			}
			seen[next] = true
			queue = append(queue, struct {
				s State
				n *node
			}{next, &node{parent: cur.n, step: a.name}})
		}
	}
	return bad, doneReachable, visited
}

var RunbookPlan = []string{
	"ceremony: mint anchors (pathLen 2 / 1)",
	"1password: preserve the superseded Intermediate item",
	"1password: publish the new ca.crt and ca.key",
	"atlantis: apply terraform/pki",
	"scripts/pki/post-rotate.sh folly",
	"scripts/pki/post-rotate.sh offsite",
	"mise run pki:verify",
	"git: merge terraform/pki/certs to main",
	"flux: reconcile the spindrift CA bundle",
	"nixos-rebuild offsite",
	"systemctl restart cfssl (offsite)",
	"systemctl restart kube-controller-manager (offsite)",
	"kubelet: refresh projected ca.crt (offsite)",
	"kubectl rollout restart openssl clients (offsite)",
	"nixos-rebuild folly",
	"systemctl restart cfssl (folly)",
	"systemctl restart kube-controller-manager (folly)",
	"kubelet: refresh projected ca.crt (folly)",
	"kubectl rollout restart openssl clients (folly)",
	"1password: destroy the superseded anchors",
}

func Replay(p Params, plan []string) (states []State, err error) {
	as := actions(p)
	s := Initial()
	states = append(states, s)
	for i, want := range plan {
		idx := slices.IndexFunc(as, func(a action) bool { return a.name == want })
		if idx < 0 {
			return states, fmt.Errorf("step %d: no action named %q", i+1, want)
		}
		if !as[idx].enabled(s, p) {
			return states, fmt.Errorf("step %d %q: not enabled", i+1, want)
		}
		s = as[idx].apply(s, p)
		states = append(states, s)
		if v := s.violations(p); len(v) > 0 {
			return states, fmt.Errorf("step %d %q: %v", i+1, want, v)
		}
	}
	return states, nil
}

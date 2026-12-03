package main

import (
	"encoding/json"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"
)

type Config struct {
	Repo            string            `json:"repo"`
	GitHub          GitHubConfig      `json:"github"`
	RuntimeDir      string            `json:"runtimeDir"`
	LogDir          string            `json:"logDir"`
	WorkspaceDir    string            `json:"workspaceDir"`
	MetricsFile     string            `json:"metricsFile"`
	CacheURL        string            `json:"cacheUrl"`
	BuildkitURL     string            `json:"buildkitUrl"`
	PollInterval    Duration          `json:"pollInterval"`
	DrainTimeout    Duration          `json:"drainTimeout"`
	Classes         map[string]Class  `json:"classes"`
	Bin             BinPaths          `json:"bin"`
	KthxEngine      *KthxEngineConfig `json:"kthxEngine,omitempty"`
	LegacySpindrift *KthxEngineConfig `json:"spindrift,omitempty"`
}

type GitHubConfig struct {
	AppID          int64  `json:"appId"`
	PrivateKeyFile string `json:"privateKeyFile"`
}

type KthxEngineConfig struct {
	URL          string   `json:"url"`
	TokenFile    string   `json:"tokenFile"`
	Classes      []string `json:"classes"`
	PollInterval Duration `json:"pollInterval"`
}

type Class struct {
	Hull        string   `json:"hull"`
	VCPUs       int      `json:"vcpus"`
	Memory      string   `json:"memory"`
	Workspace   string   `json:"workspace,omitempty"`
	Persist     bool     `json:"persist,omitempty"`
	Warm        int      `json:"warm"`
	MaxLifetime Duration `json:"maxLifetime"`
}

type BinPaths struct {
	CloudHypervisor string `json:"cloudHypervisor"`
	Virtiofsd       string `json:"virtiofsd"`
	Passt           string `json:"passt"`
}

type Duration time.Duration

func (d Duration) String() string { return time.Duration(d).String() }

func (d *Duration) UnmarshalJSON(b []byte) error {
	var s string
	if err := json.Unmarshal(b, &s); err != nil {
		return err
	}
	parsed, err := time.ParseDuration(s)
	if err != nil {
		return fmt.Errorf("invalid duration %q: %w", s, err)
	}
	*d = Duration(parsed)
	return nil
}

const (
	defaultRuntimeDir   = "/run/bosun"
	defaultLogDir       = "/var/log/bosun"
	defaultWorkspaceDir = "/var/lib/bosun/workspace"
	defaultPollInterval = 30 * time.Second
	defaultDrainTimeout = 15 * time.Minute

	defaultMaxLifetime = time.Hour

	selfHosted = "self-hosted"

	wedgeThreshold = 3

	jitExpiry = time.Hour
)

func LoadConfig(path string) (*Config, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("reading config: %w", err)
	}
	var cfg Config
	if err := json.Unmarshal(data, &cfg); err != nil {
		return nil, fmt.Errorf("parsing config: %w", err)
	}

	if owner, name, ok := strings.Cut(cfg.Repo, "/"); !ok || owner == "" || name == "" {
		return nil, fmt.Errorf("config: repo must be \"owner/repo\", got %q", cfg.Repo)
	}
	if cfg.GitHub.AppID <= 0 {
		return nil, fmt.Errorf("config: github.appId is required")
	}
	if cfg.GitHub.PrivateKeyFile == "" {
		return nil, fmt.Errorf("config: github.privateKeyFile is required")
	}
	if len(cfg.Classes) == 0 {
		return nil, fmt.Errorf("config: at least one class is required")
	}
	for name, c := range cfg.Classes {
		if name == selfHosted {
			return nil, fmt.Errorf("config: class name %q is reserved for the existing ARC runners", name)
		}
		if c.Hull == "" {
			return nil, fmt.Errorf("config: class %s: hull is required", name)
		}
		if c.VCPUs <= 0 {
			return nil, fmt.Errorf("config: class %s: vcpus must be positive", name)
		}
		if c.Memory == "" {
			return nil, fmt.Errorf("config: class %s: memory is required", name)
		}
		if c.Workspace != "" {
			if _, err := parseSize(c.Workspace); err != nil {
				return nil, fmt.Errorf("config: class %s: workspace: %w", name, err)
			}
		} else if c.Persist {
			return nil, fmt.Errorf("config: class %s: persist needs a workspace to persist", name)
		}
		if c.Persist && strings.ContainsAny(name, "/.") {
			return nil, fmt.Errorf("config: class %s: a persisting class name may not contain '/' or '.'", name)
		}
		if c.Warm < 0 {
			return nil, fmt.Errorf("config: class %s: warm must not be negative", name)
		}
		if c.MaxLifetime <= 0 {
			c.MaxLifetime = Duration(defaultMaxLifetime)
			cfg.Classes[name] = c
		}
	}

	if cfg.RuntimeDir == "" {
		cfg.RuntimeDir = defaultRuntimeDir
	}
	if cfg.LogDir == "" {
		cfg.LogDir = defaultLogDir
	}
	if cfg.WorkspaceDir == "" {
		cfg.WorkspaceDir = defaultWorkspaceDir
	}
	if cfg.PollInterval == 0 {
		cfg.PollInterval = Duration(defaultPollInterval)
	}
	if cfg.DrainTimeout <= 0 {
		cfg.DrainTimeout = Duration(defaultDrainTimeout)
	}

	if cfg.LegacySpindrift != nil {
		if cfg.KthxEngine != nil {
			return nil, fmt.Errorf("config: kthxEngine and spindrift are the same setting; set only kthxEngine")
		}
		cfg.KthxEngine, cfg.LegacySpindrift = cfg.LegacySpindrift, nil
	}
	if cfg.KthxEngine != nil {
		engine := cfg.KthxEngine
		if engine.URL == "" {
			return nil, fmt.Errorf("config: kthxEngine.url is required")
		}
		if engine.TokenFile == "" {
			return nil, fmt.Errorf("config: kthxEngine.tokenFile is required")
		}
		if len(engine.Classes) == 0 {
			return nil, fmt.Errorf("config: kthxEngine.classes is required")
		}
		for _, name := range engine.Classes {
			if _, ok := cfg.Classes[name]; !ok {
				return nil, fmt.Errorf("config: kthxEngine.classes: class %q is not declared in classes", name)
			}
		}
		if engine.PollInterval <= 0 {
			engine.PollInterval = Duration(defaultPollInterval)
		}
	}

	return &cfg, nil
}

func parseSize(s string) (int64, error) {
	mult := int64(1)
	if s != "" {
		switch s[len(s)-1] {
		case 'K', 'k':
			mult = 1 << 10
		case 'M', 'm':
			mult = 1 << 20
		case 'G', 'g':
			mult = 1 << 30
		}
	}
	digits := s
	if mult > 1 {
		digits = s[:len(s)-1]
	}
	n, err := strconv.ParseInt(digits, 10, 64)
	if err != nil || n <= 0 {
		return 0, fmt.Errorf("invalid size %q", s)
	}
	return n * mult, nil
}

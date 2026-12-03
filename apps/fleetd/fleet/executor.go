package fleet

import (
	"fmt"
	"os"
	"time"
)

const (
	ExecutorTinkerbell = "tinkerbell"
	ExecutorBoot       = "boot"
)

func LoadExecutor(now func() time.Time) (string, *Attempts, error) {
	executor := os.Getenv("FLEET_EXECUTOR")
	switch executor {
	case "", ExecutorTinkerbell:
		return ExecutorTinkerbell, nil, nil
	case ExecutorBoot:
		file := os.Getenv("FLEET_ATTEMPTS_FILE")
		if file == "" {
			return "", nil, fmt.Errorf("FLEET_EXECUTOR=%s needs FLEET_ATTEMPTS_FILE", ExecutorBoot)
		}
		return ExecutorBoot, &Attempts{File: file, Now: now}, nil
	}
	return "", nil, fmt.Errorf("FLEET_EXECUTOR is %q, not %s or %s", executor, ExecutorTinkerbell, ExecutorBoot)
}

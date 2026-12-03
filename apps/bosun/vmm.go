package main

import (
	"fmt"
	"os"
	"path/filepath"
	"syscall"
)

const maxSockPathLen = 107

func sockPath(dir, name string) (string, error) {
	p := filepath.Join(dir, name)
	if len(p) > maxSockPathLen {
		return "", fmt.Errorf("socket path exceeds %d bytes (AF_UNIX limit): %s", maxSockPathLen, p)
	}
	return p, nil
}

type skiffPaths struct {
	dir         string
	workspace   string
	credSock    string
	diagDir     string
	diagSock    string
	netSock     string
	apiSock     string
	logFile     string
	deviceSocks []string
}

func (p skiffPaths) sockets() []string {
	socks := []string{p.credSock, p.diagSock, p.netSock, p.apiSock}
	for _, sock := range p.deviceSocks {
		if sock != "" {
			socks = append(socks, sock)
		}
	}
	return socks
}

func resolvePaths(runtimeDir, logDir, id string, devices []hullDevice) (skiffPaths, error) {
	var p skiffPaths
	var err error
	p.dir = filepath.Join(runtimeDir, id)
	p.logFile = filepath.Join(logDir, id+".log")
	p.diagDir = filepath.Join(logDir, id+".diag")
	if p.credSock, err = sockPath(runtimeDir, id+".fs"); err != nil {
		return skiffPaths{}, err
	}
	if p.diagSock, err = sockPath(runtimeDir, id+".diag.fs"); err != nil {
		return skiffPaths{}, err
	}
	if p.netSock, err = sockPath(runtimeDir, id+".net"); err != nil {
		return skiffPaths{}, err
	}
	if p.apiSock, err = sockPath(runtimeDir, id+".api"); err != nil {
		return skiffPaths{}, err
	}
	p.deviceSocks = make([]string, len(devices))
	for i, dev := range devices {
		if dev.Share == nil {
			continue
		}
		if p.deviceSocks[i], err = sockPath(runtimeDir, id+"."+dev.Share.Tag+".fs"); err != nil {
			return skiffPaths{}, err
		}
	}
	return p, nil
}

type hostServices struct {
	cacheURL    string
	buildkitURL string
}

func chArgs(h *hull, class Class, id string, p skiffPaths, svc hostServices, build bool) []string {
	args := []string{
		"--kernel", filepath.Join(h.dir, h.manifest.Kernel),
		"--initramfs", filepath.Join(h.dir, h.manifest.Initrd),
		"--cpus", fmt.Sprintf("boot=%d", class.VCPUs),
		"--memory", fmt.Sprintf("size=%s,shared=on", class.Memory),
		"--fs", fmt.Sprintf("tag=bosun,socket=%s", p.credSock),
		"--fs", fmt.Sprintf("tag=bosun-diag,socket=%s", p.diagSock),
	}
	disks := 0
	for i, dev := range h.manifest.Devices {
		switch {
		case dev.Share != nil:
			args = append(args, "--fs", fmt.Sprintf("tag=%s,socket=%s", dev.Share.Tag, p.deviceSocks[i]))
		case dev.Disk != nil:
			ro := "off"
			if dev.Disk.RO {
				ro = "on"
			}
			args = append(args, "--disk", fmt.Sprintf("path=%s,readonly=%s,image_type=raw", filepath.Join(h.dir, dev.Disk.Path), ro))
			disks++
		}
	}
	cmdline := h.manifest.Cmdline
	if p.workspace != "" {
		args = append(args, "--disk", fmt.Sprintf("path=%s,readonly=off,image_type=raw", p.workspace))
		cmdline += " bosun.workspace=" + guestDiskName(disks)
	}
	if svc.cacheURL != "" {
		cmdline += " bosun.cache=" + svc.cacheURL
	}
	if svc.buildkitURL != "" {
		cmdline += " bosun.buildkit=" + svc.buildkitURL
	}
	if build {
		cmdline += " bosun.mode=build"
	}
	args = append(args,
		"--net", fmt.Sprintf("vhost_user=on,socket=%s", p.netSock),
		"--api-socket", p.apiSock,
		"--console", "off",
		"--serial", fmt.Sprintf("file=%s", p.logFile),
		"--cmdline", fmt.Sprintf("%s bosun.skiff=%s bosun.hull=sha256:%s", cmdline, id, h.digest),
	)
	return args
}

func ensureWorkspace(path, size string, keep bool) error {
	n, err := parseSize(size)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	if keep {
		if info, err := os.Stat(path); err == nil && info.Size() == n {
			return nil
		}
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	defer f.Close()
	return syscall.Fallocate(int(f.Fd()), 0, 0, n)
}

func virtiofsdArgs(sock, sharedDir string, ro bool) []string {
	args := []string{
		"--socket-path=" + sock,
		"--shared-dir=" + sharedDir,
		"--sandbox", "namespace",
		"--cache", "auto",
	}
	if ro {
		args = append(args, "--readonly")
	}
	return args
}

func passtArgs(sock string) []string {
	return []string{
		"--vhost-user",
		"--foreground",
		"--one-off",
		"-s", sock,
		"--map-host-loopback", "none",
		"--map-guest-addr", "none",
		"-4",
		"-D", "1.1.1.1",
	}
}

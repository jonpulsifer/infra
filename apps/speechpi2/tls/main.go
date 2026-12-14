package main

import (
	"crypto/tls"
	"fmt"
	"io"
	"net"
	"os"
	"time"
)

func relay(path, address string, config *tls.Config, ready io.Writer) error {
	remote, err := tls.DialWithDialer(&net.Dialer{Timeout: 8 * time.Second}, "tcp", address, config)
	if err != nil {
		return fmt.Errorf("TLS connection: %w", err)
	}
	defer remote.Close()

	listener, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		return err
	}
	defer listener.Close()
	if err := listener.SetDeadline(time.Now().Add(10 * time.Second)); err != nil {
		return err
	}
	if _, err := fmt.Fprintln(ready, "ready"); err != nil {
		return err
	}
	local, err := listener.AcceptUnix()
	if err != nil {
		return err
	}
	defer local.Close()
	if err := listener.Close(); err != nil {
		return err
	}

	done := make(chan error, 2)
	copyStream := func(dst io.Writer, src io.Reader) {
		_, err := io.Copy(dst, src)
		done <- err
	}
	go copyStream(remote, local)
	go copyStream(local, remote)
	return <-done
}

func main() {
	if len(os.Args) != 4 {
		fmt.Fprintln(os.Stderr, "usage: mate-voice-tls SOCKET HOST PORT")
		os.Exit(2)
	}
	config := &tls.Config{MinVersion: tls.VersionTLS12}
	if err := relay(os.Args[1], net.JoinHostPort(os.Args[2], os.Args[3]), config, os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, "Mate voice TLS:", err)
		os.Exit(1)
	}
}

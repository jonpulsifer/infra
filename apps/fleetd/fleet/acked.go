package fleet

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"strconv"
	"syscall"
	"time"
)

type connKey struct{}

func ConnContext(ctx context.Context, c net.Conn) context.Context {
	return context.WithValue(ctx, connKey{}, c)
}

const ackPoll = 10 * time.Millisecond

const defaultAckWait = time.Minute

func ackDeadline(r *http.Request, start time.Time) time.Time {
	if s, ok := r.Context().Value(http.ServerContextKey).(*http.Server); ok && s.WriteTimeout > 0 {
		return start.Add(s.WriteTimeout)
	}
	return start.Add(defaultAckWait)
}

func awaitAck(r *http.Request, deadline time.Time) error {
	c, ok := r.Context().Value(connKey{}).(net.Conn)
	if !ok {
		return nil
	}
	return waitAck(r, c, deadline)
}

func armReset(r *http.Request, armed bool) error {
	c, ok := tcpConn(r)
	if !ok {
		return nil
	}
	if armed {
		return c.SetLinger(0)
	}
	return c.SetLinger(-1)
}

func resetConn(r *http.Request, why error) error {
	c, ok := tcpConn(r)
	if !ok {
		return why
	}
	err := c.SetLinger(0)
	if err == nil {
		err = c.Close()
	}
	if err != nil && !errors.Is(err, net.ErrClosed) {
		return fmt.Errorf("%w; reset the connection: %v", why, err)
	}
	return fmt.Errorf("%w; fleetd reset the connection", why)
}

func tcpConn(r *http.Request) (*net.TCPConn, bool) {
	c, ok := r.Context().Value(connKey{}).(net.Conn)
	if !ok {
		return nil, false
	}
	if t, ok := c.(*tls.Conn); ok {
		c = t.NetConn()
	}
	tc, ok := c.(*net.TCPConn)
	return tc, ok
}

func waitAck(r *http.Request, c net.Conn, deadline time.Time) error {
	if r.ProtoMajor != 1 {
		return fmt.Errorf("%s shares its connection, so no acknowledgement confirms the answer", r.Proto)
	}
	timer := time.NewTimer(time.Until(deadline))
	defer timer.Stop()
	tick := time.NewTicker(ackPoll)
	defer tick.Stop()
	for {
		n, err := sendQueue(c)
		switch {
		case err != nil:
			return fmt.Errorf("read the send queue: %w", err)
		case n == 0:
			return nil
		}
		select {
		case <-tick.C:
			continue
		case <-r.Context().Done():
		case <-timer.C:
		}
		if n, err = sendQueue(c); err == nil && n == 0 {
			return nil
		}
		if r.Context().Err() != nil {
			return fmt.Errorf("the connection closed with %d bytes unacknowledged", n)
		}
		return fmt.Errorf("%d bytes unacknowledged at the write deadline", n)
	}
}

func sendQueue(c net.Conn) (int, error) {
	if t, ok := c.(*tls.Conn); ok {
		c = t.NetConn()
	}
	sc, ok := c.(syscall.Conn)
	if !ok {
		return 0, fmt.Errorf("%T is not a socket", c)
	}
	raw, err := sc.SyscallConn()
	if err != nil {
		return 0, err
	}
	var n int
	var qerr error
	if err := raw.Control(func(fd uintptr) { n, qerr = outq(fd) }); err != nil {
		return 0, err
	}
	return n, qerr
}

func deliverHTTP(w http.ResponseWriter, r *http.Request, start time.Time) func(Pending, []byte) error {
	return func(p Pending, cfg []byte) error {
		h := w.Header()
		h.Set("Content-Type", p.contentType())
		h.Set("Cache-Control", "no-store")
		h.Set("Content-Length", strconv.Itoa(len(cfg)))
		if err := armReset(r, true); err != nil {
			log.Printf("talos-config: %s's fetch: make a close a reset: %v", p.Node, err)
		}
		w.WriteHeader(http.StatusOK)
		n, err := w.Write(cfg)
		if err == nil {
			err = http.NewResponseController(w).Flush()
		}
		if err == nil && n != len(cfg) {
			err = io.ErrShortWrite
		}
		if err != nil {
			err = fmt.Errorf("the write ended after %d of %d bytes: %w", n, len(cfg), err)
		} else {
			err = awaitAck(r, ackDeadline(r, start))
		}
		if err != nil {
			return resetConn(r, err)
		}
		if err := armReset(r, false); err != nil {
			log.Printf("talos-config: %s's fetch: make a close graceful again: %v", p.Node, err)
		}
		return nil
	}
}

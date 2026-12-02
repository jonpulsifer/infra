package fleet

import (
	"bytes"
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

// bigConfig is larger than a stalled reader's receive window and, on most
// hosts, smaller than the server's send buffer, so the server's write
// returns while the reader holds back its acknowledgements. Where the buffer
// is smaller the write fails instead, which ends the same way.
var bigConfig = bytes.Repeat([]byte("# padding of a large Talos config\n"), 720)

func (it *installTest) putConfig(t *testing.T, cfg []byte) {
	t.Helper()
	p := Pending{UUID: testUUID, Code: testCode, Serial: "MXL0172Q6L", Node: "riptide", Class: "worker-g5", Workflow: provWF, Rendered: it.now, TTL: 2 * time.Hour}
	if err := it.in.Configs.Put(p, cfg); err != nil {
		t.Fatal(err)
	}
}

// sndbufListener gives each accepted connection a send buffer that holds a
// whole bigConfig.
type sndbufListener struct{ net.Listener }

func (l sndbufListener) Accept() (net.Conn, error) {
	c, err := l.Listener.Accept()
	if tc, ok := c.(*net.TCPConn); ok {
		_ = tc.SetWriteBuffer(1 << 20)
	}
	return c, err
}

// bootServer is the installer behind a real listener with ConnContext, as
// the boot listener runs it. Each handler that returns sends on done.
type bootServer struct {
	*httptest.Server
	in   *Installer
	done chan struct{}
}

func (it *installTest) serve(t *testing.T, writeTimeout time.Duration, useTLS bool) *bootServer {
	t.Helper()
	s := &bootServer{in: it.in, done: make(chan struct{}, 16)}
	s.Server = httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		it.in.ServeHTTP(w, r)
		s.done <- struct{}{}
	}))
	s.Listener = sndbufListener{s.Listener}
	s.Config.ConnContext = ConnContext
	s.Config.WriteTimeout = writeTimeout
	if useTLS {
		s.StartTLS()
	} else {
		s.Start()
	}
	t.Cleanup(s.Close)
	return s
}

// get reads the response without waiting for the handler to return.
func (s *bootServer) get() (int, []byte, error) {
	resp, err := s.Client().Get(s.URL + configPath)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return 0, nil, err
	}
	return resp.StatusCode, body, nil
}

func (s *bootServer) mustGet(t *testing.T) (int, []byte) {
	t.Helper()
	code, body, err := s.get()
	if err != nil {
		t.Fatal(err)
	}
	if err := s.wait(handlerWait); err != nil {
		t.Fatal(err)
	}
	return code, body
}

// handlerWait bounds a handler's return. A write that times out under TLS
// closes the conn, and crypto/tls gives its close_notify five seconds more
// to a peer that reads nothing.
const handlerWait = 20 * time.Second

// wait waits for one handler to return, then for the NetBox writes it started.
func (s *bootServer) wait(within time.Duration) error {
	if err := s.waitHandlers(1, within); err != nil {
		return err
	}
	s.in.Drain()
	return nil
}

func (s *bootServer) waitHandlers(count int, within time.Duration) error {
	timer := time.NewTimer(within)
	defer timer.Stop()
	for range count {
		select {
		case <-s.done:
		case <-timer.C:
			return fmt.Errorf("not all %d handlers returned within %s", count, within)
		}
	}
	return nil
}

// stalledGet asks for the config over a socket with a small receive buffer,
// reads the headers and the start of the body, and reads no more.
func stalledGet(t *testing.T, addr string) net.Conn {
	t.Helper()
	c := stalledDial(t, addr)
	startGet(t, c)
	return c
}

// stalledDial connects with a small receive buffer.
func stalledDial(t *testing.T, addr string) net.Conn {
	t.Helper()
	d := net.Dialer{Control: func(_, _ string, rc syscall.RawConn) error {
		var serr error
		if err := rc.Control(func(fd uintptr) {
			serr = syscall.SetsockoptInt(int(fd), syscall.SOL_SOCKET, syscall.SO_RCVBUF, 4096)
		}); err != nil {
			return err
		}
		return serr
	}}
	c, err := d.Dial("tcp", addr)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

// startGet sends the GET and reads the headers and the start of the body.
func startGet(t *testing.T, c io.ReadWriter) {
	t.Helper()
	fmt.Fprintf(c, "GET %s HTTP/1.1\r\nHost: enroll\r\nConnection: close\r\n\r\n", configPath)
	head := make([]byte, 2048)
	if _, err := io.ReadFull(c, head); err != nil {
		t.Fatal(err)
	}
	if !bytes.HasPrefix(head, []byte("HTTP/1.1 200 ")) {
		t.Fatalf("the stalled fetch began %q", head[:20])
	}
}

// The answer burns only once the node has acknowledged every byte; over TLS
// too, where the records below carry it.
func TestAnAcknowledgedAnswerBurns(t *testing.T) {
	for _, useTLS := range []bool{false, true} {
		t.Run(fmt.Sprintf("tls=%v", useTLS), func(t *testing.T) {
			it := newInstallTest(t, "planned", nil)
			it.putConfig(t, bigConfig)
			s := it.serve(t, 10*time.Second, useTLS)
			code, body := s.mustGet(t)
			if code != http.StatusOK || !bytes.Equal(body, bigConfig) {
				t.Fatalf("the fetch: %d, %d bytes", code, len(body))
			}
			if it.held(testCode) || !it.in.Configs.Spent(testUUID, testCode) {
				t.Fatal("an acknowledged answer did not burn")
			}
			if journalCount(it.nb, "success") != 1 || it.in.Metrics.Released.Load() != 1 {
				t.Fatalf("the release did not run: %v", it.nb.Journals)
			}
			if code, _ := s.mustGet(t); code != http.StatusNotFound {
				t.Fatalf("a second fetch answered %d", code)
			}
		})
	}
}

// A connection that closes part way through the body leaves the config
// unburned, and the node's next fetch gets it whole.
func TestAnAnswerCutMidBodyDoesNotBurn(t *testing.T) {
	it := newInstallTest(t, "planned", nil)
	it.putConfig(t, bigConfig)
	s := it.serve(t, 30*time.Second, false)
	c := stalledGet(t, s.Listener.Addr().String())
	c.Close()
	if err := s.wait(handlerWait); err != nil {
		t.Fatal(err)
	}
	if !it.held(testCode) || it.in.Configs.Spent(testUUID, testCode) {
		t.Fatal("a cut answer burned the config")
	}
	if len(it.nb.JournalWith("the peer did not acknowledge all of it")) != 1 || journalCount(it.nb, "success") != 0 {
		t.Fatalf("journals %v", it.nb.Journals)
	}
	code, body := s.mustGet(t)
	if code != http.StatusOK || !bytes.Equal(body, bigConfig) || it.held(testCode) || journalCount(it.nb, "success") != 1 {
		t.Fatalf("the retry: %d, %d bytes", code, len(body))
	}
}

// A node that holds its acknowledgements past the write deadline, as across
// a network that died, leaves the config unburned, and fleetd resets the
// connection: a network that comes back delivers no more of the answer, and
// only an acknowledged retry gets the config.
func TestAnAnswerUnacknowledgedAtTheDeadlineDoesNotBurn(t *testing.T) {
	for _, useTLS := range []bool{false, true} {
		t.Run(fmt.Sprintf("tls=%v", useTLS), func(t *testing.T) {
			it := newInstallTest(t, "planned", nil)
			it.putConfig(t, bigConfig)
			s := it.serve(t, 500*time.Millisecond, useTLS)
			var c io.ReadCloser
			if useTLS {
				c = stalledTLSGet(t, s)
			} else {
				c = stalledGet(t, s.Listener.Addr().String())
			}
			defer c.Close()
			if err := s.wait(handlerWait); err != nil {
				t.Fatal(err)
			}
			if !it.held(testCode) {
				t.Fatal("an unacknowledged answer burned the config")
			}
			if got := it.nb.JournalWith("fleetd reset the connection"); len(got) != 1 {
				t.Fatalf("journals %v", it.nb.Journals)
			}
			// The reader comes back after the deadline.
			rest, err := io.ReadAll(c)
			if err != nil && !errors.Is(err, syscall.ECONNRESET) {
				t.Fatalf("the late read: %v", err)
			}
			if len(rest)+2048 >= len(bigConfig) {
				t.Fatalf("the late reader got %d more bytes after the reset", len(rest))
			}
			if !it.held(testCode) {
				t.Fatal("the late read burned the config")
			}
			code, body := s.mustGet(t)
			if code != http.StatusOK || !bytes.Equal(body, bigConfig) || it.held(testCode) || journalCount(it.nb, "success") != 1 {
				t.Fatalf("the retry: %d, %d bytes", code, len(body))
			}
		})
	}
}

// stalledTLSGet is stalledGet over TLS.
func stalledTLSGet(t *testing.T, s *bootServer) io.ReadCloser {
	t.Helper()
	raw := stalledDial(t, s.Listener.Addr().String())
	cfg := s.Client().Transport.(*http.Transport).TLSClientConfig.Clone()
	cfg.NextProtos, cfg.ServerName = []string{"http/1.1"}, "example.com"
	c := tls.Client(raw, cfg)
	if err := c.Handshake(); err != nil {
		t.Fatal(err)
	}
	startGet(t, c)
	return c
}

// The device leaves planned while a fetch writes its config. The journal
// says the node may have it, and the fetch's end settles it: a node that
// takes it all is journaled as having the withdrawn config, without the
// active release; one that breaks off leaves it dropped and burned.
func TestAWithdrawalDuringAFetchIsJournaledTruthfully(t *testing.T) {
	for _, reads := range []bool{true, false} {
		t.Run(fmt.Sprintf("reads=%v", reads), func(t *testing.T) {
			it := newInstallTest(t, "planned", nil)
			it.putConfig(t, bigConfig)
			s := it.serve(t, 30*time.Second, false)
			c := stalledGet(t, s.Listener.Addr().String())
			defer c.Close()
			it.nb.Set("status", map[string]any{"value": "decommissioning"})
			ctx := context.Background()
			d, err := it.in.NetBox.BySerial(ctx, "folly", "MXL0172Q6L")
			if err != nil {
				t.Fatal(err)
			}
			if err := it.in.Withdraw(ctx, d); err != nil {
				t.Fatal(err)
			}
			if len(it.nb.JournalWith("a fetch was writing its Talos config")) != 1 || len(it.nb.JournalWith("the node gets no config")) != 0 {
				t.Fatalf("the withdrawal's journal: %v", it.nb.Journals)
			}
			if reads {
				if _, err := io.Copy(io.Discard, c); err != nil {
					t.Fatal(err)
				}
			} else {
				c.Close()
			}
			if err := s.wait(handlerWait); err != nil {
				t.Fatal(err)
			}
			if _, held := it.in.Configs.Holds(testUUID); held || !it.in.Configs.Spent(testUUID, testCode) {
				t.Fatal("the withdrawn config was not dropped and burned")
			}
			got := it.nb.JournalWith("the node fetched the config fleetd withdrew at")
			if reads != (len(got) == 1) || journalCount(it.nb, "success") != 0 {
				t.Fatalf("the fetch's end: %v", it.nb.Journals)
			}
			if p := lastPatch(it.nb); p != nil && p["status"] != nil {
				t.Fatalf("a withdrawn config's fetch changed the status: %v", p)
			}
			if !reads && len(it.in.Configs.Unreleased()) != 0 {
				t.Fatal("a broken-off fetch left a record")
			}
		})
	}
}

// Fetches at once over real connections get the config once.
func TestConcurrentFetchesBurnOnce(t *testing.T) {
	it := newInstallTest(t, "planned", nil)
	it.putConfig(t, bigConfig)
	s := it.serve(t, 10*time.Second, false)
	var wg sync.WaitGroup
	var mu sync.Mutex
	codes := map[int]int{}
	const fetches = 8
	for range fetches {
		wg.Go(func() {
			code, body, err := s.get()
			if err != nil {
				t.Error(err)
			}
			if code == http.StatusOK && !bytes.Equal(body, bigConfig) {
				t.Errorf("a 200 carried %d bytes", len(body))
			}
			mu.Lock()
			codes[code]++
			mu.Unlock()
		})
	}
	wg.Wait()
	if err := s.waitHandlers(fetches, handlerWait); err != nil {
		t.Fatal(err)
	}
	it.in.Drain()
	if codes[http.StatusOK] != 1 || codes[http.StatusNotFound] != fetches-1 || it.in.Metrics.Released.Load() != 1 {
		t.Fatalf("answers %v, releases %d", codes, it.in.Metrics.Released.Load())
	}
}

// An HTTP/2 answer shares its connection, so its acknowledgement confirms
// nothing and the config stays.
func TestAnHTTP2AnswerDoesNotBurn(t *testing.T) {
	it := newInstallTest(t, "planned", nil)
	it.putConfig(t, []byte("machine: {}\n"))
	a, b := net.Pipe()
	defer a.Close()
	defer b.Close()
	r := httptest.NewRequest(http.MethodGet, configPath, nil)
	r.Proto, r.ProtoMajor, r.ProtoMinor = "HTTP/2.0", 2, 0
	r = r.WithContext(ConnContext(context.Background(), a))
	it.in.ServeHTTP(httptest.NewRecorder(), r)
	it.in.Drain()
	if !it.held(testCode) || !strings.Contains(strings.Join(it.nb.JournalWith("did not acknowledge"), ""), "HTTP/2.0") {
		t.Fatalf("an HTTP/2 answer burned the config, or went unjournaled: %v", it.nb.Journals)
	}
}

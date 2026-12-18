package main

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"

	"github.com/jonpulsifer/infra/apps/fleetd/attest"
	"github.com/jonpulsifer/infra/apps/fleetd/fleet"
)

func env(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func main() {
	log := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	if err := run(log); err != nil {
		log.Error("fleetd stopped", "err", err)
		os.Exit(1)
	}
}

func run(log *slog.Logger) error {
	srv, err := attest.FromEnv(log)
	if err != nil {
		return err
	}
	_, attempts, err := fleet.LoadExecutor(time.Now)
	if err != nil {
		return err
	}
	r, err := newFleet(attempts)
	if err != nil {
		return err
	}
	var boot *fleet.BootServer
	if attempts != nil {
		boot = &fleet.BootServer{Attempts: attempts, Config: r.Config, Device: r.Device}
		srv.V.Booted = func(ctx context.Context, s attest.BootSession) {
			boot.BindBoot(ctx, fleet.BootSession{ID: s.ID, Node: s.Machine, AK: s.AK, Nonce: s.Nonce})
		}
	}
	srv.V.Installer = attest.InstallerFunc(func(ctx context.Context, req attest.InstallRequest) error {
		return r.Admit(ctx, fleet.RenderRequest{Serial: req.Serial, UUID: req.UUID, Node: req.Node, Class: req.Class, Code: req.Code})
	})
	srv.V.Expected = r.Expected
	r.Identities = func() ([]fleet.Identity, error) {
		ids, err := srv.V.Store.Identities()
		if err != nil {
			return nil, err
		}
		out := make([]fleet.Identity, len(ids))
		for i, id := range ids {
			out[i] = fleet.Identity(id)
		}
		return out, nil
	}
	r.Retired = srv.V.Retire

	var secret []byte
	if f := os.Getenv("FLEET_WEBHOOK_SECRET_FILE"); f != "" {
		s, err := fleet.ReadSecret(f)
		if err != nil {
			return fmt.Errorf("webhook secret: %w", err)
		}
		secret = []byte(s)
	}
	trigger := make(chan string, 1)
	control := http.NewServeMux()
	control.Handle("POST /webhook", &fleet.Webhook{Secret: secret, Trigger: trigger, Metrics: r.Metrics})
	control.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		if ok, why := r.Healthy(3 * r.Config.Interval); !ok {
			http.Error(w, why, http.StatusServiceUnavailable)
			return
		}
		fmt.Fprintln(w, "ok")
	})
	control.Handle("GET /metrics", r.Metrics)

	var kp *keyPair
	if cert, key := os.Getenv("FLEETD_TLS_CERT"), os.Getenv("FLEETD_TLS_KEY"); cert != "" || key != "" {
		if cert == "" || key == "" {
			return errors.New("FLEETD_TLS_CERT and FLEETD_TLS_KEY go together")
		}
		kp = &keyPair{cert: cert, key: key}
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	server := func(h http.Handler) *http.Server {
		return &http.Server{
			Handler: h, ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 30 * time.Second,
			WriteTimeout: time.Minute, IdleTimeout: 2 * time.Minute,
		}
	}
	listeners := []struct {
		addr    string
		mode    fs.FileMode
		handler http.Handler
	}{
		{env("ATTEST_DEVID_ADDR", ":8444"), 0o660, srv.DevIDHandler()},
		{env("ATTEST_ADMIN_ADDR", ":8445"), 0o600, srv.Admin()},
		{env("FLEET_WEBHOOK_ADDR", ":8446"), 0o660, control},
	}
	servers := make([]*http.Server, 0, len(listeners)+1)
	errc := make(chan error, len(listeners))
	for _, l := range listeners {
		ln, err := attest.Listen(l.addr, l.mode)
		if err != nil {
			return err
		}
		s := server(l.handler)
		servers = append(servers, s)
		log.Info("listening", "addr", l.addr)
		go func() { errc <- s.Serve(ln) }()
	}
	bootServer := server(bootHandler(srv, r.Installer, boot))
	confirmAcks(bootServer)
	servers = append(servers, bootServer)
	go serveBoot(ctx, log, bootServer, env("FLEETD_BOOT_ADDR", ":8443"), kp, 10*time.Second)
	go srv.V.RunBackfill(ctx, 10*time.Minute)
	go r.Loop(ctx, trigger)
	if r.Installer != nil {
		go r.Installer.Warm(ctx)
	}
	log.Info("fleetd started")

	select {
	case err := <-errc:
		return err
	case <-ctx.Done():
	}
	shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	for _, s := range servers {
		_ = s.Shutdown(shutdown)
	}
	return nil
}

func newFleet(attempts *fleet.Attempts) (*fleet.Reconciler, error) {
	cfg, err := fleet.LoadConfig()
	if err != nil {
		return nil, err
	}
	tokenFile := os.Getenv("FLEET_NETBOX_TOKEN_FILE")
	netboxURL := os.Getenv("FLEET_NETBOX_URL")
	if netboxURL == "" || tokenFile == "" {
		return nil, errors.New("FLEET_NETBOX_URL and FLEET_NETBOX_TOKEN_FILE are required")
	}
	token, err := fleet.ReadSecret(tokenFile)
	if err != nil {
		return nil, fmt.Errorf("NetBox token: %w", err)
	}
	netbox := fleet.NewNetBox(netboxURL, token, &http.Client{Timeout: 30 * time.Second})
	kube := &fleet.Kube{Namespace: cfg.Namespace}
	if attempts == nil || !cfg.NativeBMC() {
		kube, err = fleet.NewKube(
			env("FLEET_KUBE_SERVER", "https://localhost:6443"),
			env("FLEET_KUBE_CA_FILE", "/etc/tinkerbell/ca.crt"),
			env("FLEET_KUBE_CERT_FILE", "/etc/tinkerbell/admin.crt"),
			env("FLEET_KUBE_KEY_FILE", "/etc/tinkerbell/admin.key"),
			cfg.Namespace,
		)
		if err != nil {
			return nil, fmt.Errorf("Tinkerbell API client: %w", err)
		}
	}
	if attempts != nil {
		kube.Workflows = attempts
	}
	cluster, err := fleet.LoadCluster()
	if err != nil {
		return nil, err
	}
	metrics := fleet.NewMetrics()
	installer, err := fleet.LoadInstaller(&cfg, netbox, kube, metrics)
	if err != nil {
		return nil, err
	}
	if cluster != nil {
		installer.Tokens = cluster
	}
	var links *fleet.TFTPLinks
	if dir := os.Getenv("FLEET_TFTP_DIR"); dir != "" {
		target := os.Getenv("FLEET_TFTP_LINK_TARGET")
		if target == "" {
			return nil, errors.New("FLEET_TFTP_DIR needs FLEET_TFTP_LINK_TARGET")
		}
		links = &fleet.TFTPLinks{Dir: dir, Target: target}
	}
	var kea *fleet.KeaReservations
	if file := os.Getenv("FLEET_KEA_FILE"); file != "" {
		boot := os.Getenv("FLEET_KEA_BOOT_FILE")
		if boot == "" {
			return nil, errors.New("FLEET_KEA_FILE needs FLEET_KEA_BOOT_FILE")
		}
		kea = &fleet.KeaReservations{File: file, Socket: os.Getenv("FLEET_KEA_SOCKET"), BootFile: boot}
	}
	dialBMC, runs, err := fleet.LoadBMC(cfg)
	if err != nil {
		return nil, err
	}
	return &fleet.Reconciler{Config: cfg, NetBox: netbox, Kube: kube, Cluster: cluster, Installer: installer, Metrics: metrics, Links: links, Kea: kea, SpireNodesFile: os.Getenv("FLEET_SPIRE_NODES_FILE"), BMC: dialBMC, Runs: runs, Now: time.Now}, nil
}

func serveBoot(ctx context.Context, log *slog.Logger, s *http.Server, addr string, kp *keyPair, retry time.Duration) {
	if kp != nil {
		s.TLSConfig = &tls.Config{MinVersion: tls.VersionTLS12, GetCertificate: kp.get}
	}
	for {
		err := func() error {
			if kp != nil {
				if _, err := kp.get(nil); err != nil {
					return fmt.Errorf("the certificate: %w", err)
				}
			}
			ln, err := attest.Listen(addr, 0o660)
			if err != nil {
				return err
			}
			log.Info("listening", "addr", addr, "tls", kp != nil)
			if kp != nil {
				return s.ServeTLS(ln, "", "")
			}
			return s.Serve(ln)
		}()
		if errors.Is(err, http.ErrServerClosed) {
			return
		}
		log.Error("the boot listener is down; it tries again", "addr", addr, "err", err)
		select {
		case <-ctx.Done():
			return
		case <-time.After(retry):
		}
	}
}

func confirmAcks(s *http.Server) {
	s.ConnContext = fleet.ConnContext
	s.Protocols = new(http.Protocols)
	s.Protocols.SetHTTP1(true)
}

func bootHandler(srv *attest.Server, installer http.Handler, boot *fleet.BootServer) http.Handler {
	mux := http.NewServeMux()
	mux.Handle("/attest/", http.StripPrefix("/attest", srv.Public()))
	if boot != nil {
		mux.Handle("POST /attest/v1/boot/", http.StripPrefix("/attest", boot.Handler()))
	}
	for path := range fleet.Routes {
		mux.Handle(path, installer)
	}
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte("ok\n")) })
	mux.HandleFunc("/", http.NotFound)
	return mux
}

type keyPair struct {
	cert, key string

	mu       sync.Mutex
	modified time.Time
	checked  time.Time
	current  *tls.Certificate
}

func (k *keyPair) get(*tls.ClientHelloInfo) (*tls.Certificate, error) {
	k.mu.Lock()
	defer k.mu.Unlock()
	if k.current != nil && time.Since(k.checked) < time.Minute {
		return k.current, nil
	}
	k.checked = time.Now()
	fi, err := os.Stat(k.cert)
	if err != nil {
		if k.current != nil {
			return k.current, nil
		}
		return nil, err
	}
	if k.current != nil && fi.ModTime().Equal(k.modified) {
		return k.current, nil
	}
	c, err := tls.LoadX509KeyPair(k.cert, k.key)
	if err != nil {
		if k.current != nil {
			return k.current, nil
		}
		return nil, err
	}
	k.current, k.modified = &c, fi.ModTime()
	return k.current, nil
}

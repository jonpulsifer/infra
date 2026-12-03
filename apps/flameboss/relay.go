package main

import (
	"crypto/tls"
	"encoding/json"
	"fmt"
	"log/slog"
	"math/rand"
	"strconv"
	"strings"
	"sync"
	"time"

	mqtt "github.com/eclipse/paho.mqtt.golang"
)

type Temps struct {
	Name    string `json:"name"`
	CookID  int    `json:"cook_id"`
	Sec     int    `json:"sec"`
	Temps   []int  `json:"temps"`
	SetTemp int    `json:"set_temp"`
	Blower  int    `json:"blower"`
}

type control struct {
	Name     string `json:"name"`
	Server   string `json:"server"`
	DeviceID *int   `json:"device_id"`
}

type Relay struct {
	opts  Options
	state *State
	log   *slog.Logger

	mu      sync.Mutex
	conns   map[string]*conn
	devices map[int]string
	entry   *conn
	logged  map[string]bool
}

type conn struct {
	client  mqtt.Client
	fqdn    string
	isEntry bool
	devices map[int]bool
}

type Options struct {
	Host     string
	Port     int
	TLS      bool
	Username string
	Password string
}

func (o Options) UserID() string { return strings.TrimPrefix(o.Username, "T-") }

func NewRelay(opts Options, state *State, log *slog.Logger) *Relay {
	return &Relay{
		opts:    opts,
		state:   state,
		log:     log,
		conns:   map[string]*conn{},
		devices: map[int]string{},
		logged:  map[string]bool{},
	}
}

func sendTopics(dev int) []string {
	d := strconv.Itoa(dev)
	return []string{"flameboss/" + d + "/send/open", "flameboss/" + d + "/send/data"}
}

func deviceFromTopic(topic string) (int, bool) {
	parts := strings.Split(topic, "/")
	if len(parts) < 2 || parts[0] != "flameboss" {
		return 0, false
	}
	id, err := strconv.Atoi(parts[1])
	return id, err == nil
}

func (r *Relay) Start() error {
	r.state.SetBrokerConnected(r.opts.Host, false)
	c, err := r.dial(r.opts.Host, true)
	if err != nil {
		return err
	}
	r.mu.Lock()
	r.entry = c
	r.mu.Unlock()
	return nil
}

func (r *Relay) dial(host string, isEntry bool) (*conn, error) {
	scheme := "tcp"
	if r.opts.TLS {
		scheme = "tls"
	}
	c := &conn{fqdn: host, isEntry: isEntry, devices: map[int]bool{}}

	o := mqtt.NewClientOptions().
		AddBroker(fmt.Sprintf("%s://%s:%d", scheme, host, r.opts.Port)).
		SetClientID(fmt.Sprintf("flameboss-exporter-%d-%d", time.Now().UnixNano(), rand.Intn(1<<16))).
		SetUsername(r.opts.Username).
		SetPassword(r.opts.Password).
		SetCleanSession(true).
		SetKeepAlive(30 * time.Second).
		SetAutoReconnect(true).
		SetMaxReconnectInterval(2 * time.Minute).
		SetConnectRetry(true).
		SetConnectRetryInterval(10 * time.Second).
		SetDefaultPublishHandler(r.onMessage).
		SetOnConnectHandler(func(client mqtt.Client) {
			r.state.SetBrokerConnected(c.fqdn, true)
			r.log.Info("connected", "server", c.fqdn, "entry", isEntry)
			if isEntry {
				r.subscribe(client, "user/"+r.opts.UserID()+"/recv")
				r.announce(client)
			}
			r.mu.Lock()
			devs := make([]int, 0, len(c.devices))
			for dev := range c.devices {
				devs = append(devs, dev)
			}
			r.mu.Unlock()
			for _, dev := range devs {
				for _, t := range sendTopics(dev) {
					r.subscribe(client, t)
				}
			}
		}).
		SetConnectionLostHandler(func(_ mqtt.Client, err error) {
			r.state.SetBrokerConnected(c.fqdn, false)
			r.log.Warn("connection lost", "server", c.fqdn, "err", err)
		})
	if r.opts.TLS {
		o.SetTLSConfig(&tls.Config{ServerName: host, MinVersion: tls.VersionTLS12})
	}

	c.client = mqtt.NewClient(o)
	go func() {
		if t := c.client.Connect(); t.Wait() && t.Error() != nil {
			r.log.Error("connect failed", "server", host, "err", t.Error())
		}
	}()
	return c, nil
}

func (r *Relay) subscribe(client mqtt.Client, topic string) {
	if t := client.Subscribe(topic, 0, nil); t.Wait() && t.Error() != nil {
		r.log.Error("subscribe failed", "topic", topic, "err", t.Error())
		return
	}
	r.log.Debug("subscribed", "topic", topic)
}

func (r *Relay) announce(client mqtt.Client) {
	topic := "user/" + r.opts.UserID() + "/send"
	if t := client.Publish(topic, 0, false, `{"name":"connected"}`); t.Wait() && t.Error() != nil {
		r.log.Error("announce failed", "err", t.Error())
		return
	}
	r.log.Info("announced", "user", r.opts.UserID())
}

func (r *Relay) Announce() {
	r.mu.Lock()
	entry := r.entry
	r.mu.Unlock()
	if entry != nil && entry.client.IsConnected() {
		r.announce(entry.client)
	}
}

func (r *Relay) onMessage(_ mqtt.Client, m mqtt.Message) {
	topic := m.Topic()
	if strings.HasPrefix(topic, "user/") {
		r.onControl(m.Payload())
		return
	}
	dev, ok := deviceFromTopic(topic)
	if !ok {
		return
	}
	var probe struct {
		Name string `json:"name"`
	}
	if err := json.Unmarshal(m.Payload(), &probe); err != nil || probe.Name == "" {
		r.log.Warn("undecodable uplink", "topic", topic)
		return
	}
	r.state.CountMessage(dev, probe.Name)
	r.logFirst(dev, probe.Name, m.Payload())
	if err := r.apply(dev, probe.Name, m.Payload()); err != nil {
		r.log.Warn("undecodable uplink", "topic", topic, "name", probe.Name, "err", err)
	}
}

type uplink struct {
	Sensor  int      `json:"sensor"`
	Action  string   `json:"action"`
	Enabled *bool    `json:"enabled"`
	Value   *int     `json:"value"`
	Values  []string `json:"values"`
}

func (r *Relay) apply(dev int, name string, payload []byte) error {
	if name == "temps" {
		var t Temps
		if err := json.Unmarshal(payload, &t); err != nil {
			return err
		}
		r.state.Temps(dev, t)
		return nil
	}

	var u uplink
	if err := json.Unmarshal(payload, &u); err != nil {
		return err
	}
	switch name {
	case "labels":
		r.state.Labels(dev, u.Values)
	case "meat_alarm":
		r.state.MeatAlarm(dev, u.Sensor, u.Action)
	case "meat_alarm_triggered":
		r.state.MeatAlarmTriggered(dev, u.Sensor)
	case "pit_alarm":
		if u.Enabled != nil {
			r.state.PitAlarm(dev, *u.Enabled)
		}
	case "pit_alarm_triggered":
		r.state.PitAlarmTriggered(dev)
	case "vent_advice":
		r.state.VentAdvice(dev)
	case "opened":
		r.state.Lid(dev, true)
	case "closed":
		r.state.Lid(dev, false)
	case "dc_input":
		if u.Value != nil {
			r.state.SupplyVoltage(dev, *u.Value)
		}
	}
	return nil
}

var evidence = map[string]bool{
	"meat_alarm":   true,
	"pit_alarm":    true,
	"device_temp":  true,
	"dc_input":     true,
	"temp_scale":   true,
	"disconnected": true,
	"cook":         true,
	"mtemps":       true,
}

func (r *Relay) logFirst(dev int, name string, payload []byte) {
	if !evidence[name] {
		return
	}
	r.mu.Lock()
	seen := r.logged[name]
	r.logged[name] = true
	r.mu.Unlock()
	if !seen {
		r.log.Info("first uplink", "device", dev, "name", name, "payload", string(payload))
	}
}

func (r *Relay) onControl(payload []byte) {
	var c control
	if err := json.Unmarshal(payload, &c); err != nil {
		return
	}
	if c.Name != "connected" || c.Server == "" {
		r.log.Debug("control", "name", c.Name)
		return
	}
	if !r.allowedServer(c.Server) {
		r.log.Warn("ignoring server outside the broker's domain", "server", c.Server)
		return
	}
	if c.DeviceID == nil {
		r.mu.Lock()
		var adopted []int
		if r.entry != nil {
			if r.entry.fqdn != c.Server {
				r.log.Info("entry connection is on server", "server", c.Server)
			}
			delete(r.conns, r.entry.fqdn)
			r.state.ForgetServer(r.entry.fqdn)
			r.entry.fqdn = c.Server
			if dup, ok := r.conns[c.Server]; ok && dup != r.entry {
				for dev := range dup.devices {
					r.entry.devices[dev] = true
					adopted = append(adopted, dev)
				}
				dup.devices = map[int]bool{}
				dup.client.Disconnect(250)
				r.log.Info("folded duplicate connection into the entry connection", "server", c.Server)
			}
			r.conns[c.Server] = r.entry
			r.state.SetBrokerConnected(c.Server, r.entry.client.IsConnected())
		}
		entry := r.entry
		r.mu.Unlock()
		for _, dev := range adopted {
			for _, t := range sendTopics(dev) {
				r.subscribe(entry.client, t)
			}
		}
		return
	}
	r.state.SeeDevice(*c.DeviceID, c.Server)
	r.assign(*c.DeviceID, c.Server)
}

func (r *Relay) allowedServer(server string) bool {
	host := r.opts.Host
	if !strings.Contains(host, ".") {
		return true
	}
	return server == host || strings.HasSuffix(server, "."+host)
}

func (r *Relay) assign(dev int, server string) {
	r.mu.Lock()
	if old, ok := r.devices[dev]; ok && old == server {
		r.mu.Unlock()
		return
	} else if ok {
		r.log.Info("device migrating", "device", dev, "from", old, "to", server)
		if c, ok := r.conns[old]; ok {
			c.unsubscribe(dev, r)
			r.reap(c)
		}
	}
	r.devices[dev] = server
	c, held := r.conns[server]
	if !held {
		var err error
		c, err = r.dial(server, false)
		if err != nil {
			r.mu.Unlock()
			r.log.Error("dial failed", "server", server, "err", err)
			return
		}
		r.conns[server] = c
	}
	c.devices[dev] = true
	client := c.client
	r.mu.Unlock()

	if held && client.IsConnected() {
		for _, t := range sendTopics(dev) {
			r.subscribe(client, t)
		}
	}
}

func (c *conn) unsubscribe(dev int, r *Relay) {
	delete(c.devices, dev)
	if !c.client.IsConnected() {
		return
	}
	for _, t := range sendTopics(dev) {
		if t := c.client.Unsubscribe(t); t.Wait() && t.Error() != nil {
			r.log.Warn("unsubscribe failed", "err", t.Error())
		}
	}
}

func (r *Relay) reap(c *conn) {
	if c.isEntry || len(c.devices) > 0 {
		return
	}
	r.log.Info("closing idle connection", "server", c.fqdn)
	c.client.Disconnect(250)
	delete(r.conns, c.fqdn)
	r.state.ForgetServer(c.fqdn)
}

func (r *Relay) Stop() {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, c := range r.conns {
		c.client.Disconnect(250)
	}
	if r.entry != nil {
		r.entry.client.Disconnect(250)
	}
}

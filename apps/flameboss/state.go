package main

import (
	"math"
	"sort"
	"strconv"
	"sync"
	"time"

	"github.com/prometheus/client_golang/prometheus"
)

const probeUnplugged = -32767

func fahrenheit(deci int) float64 {
	return math.Round((float64(deci)*9/50+32)*100) / 100
}

const pitAtTarget = 5

type cook struct {
	cookID     int
	startedAt  time.Time
	dataAt     time.Time
	receivedAt time.Time
	pitDeci    int
	setDeci    int
	probesDeci [3]int
	blower     int
	reachedSet bool
	pitPlugged bool

	lidOpen       bool
	meatTriggered [3]bool
	pitAlarmAt    time.Time
	ventAdviceAt  time.Time

	history history
}

type device struct {
	id     int
	server string
	online bool
	cook   *cook

	labels      [3]string
	meatAlarm   [3]*bool
	pitAlarm    *bool
	supplyDeciV *int
	messages    map[string]uint64
}

type State struct {
	mu sync.Mutex

	devices map[int]*device
	servers map[string]bool
	reconn  map[string]uint64

	stale  time.Duration
	retire time.Duration

	now func() time.Time
}

func NewState(stale, retire time.Duration) *State {
	return &State{
		devices: map[int]*device{},
		servers: map[string]bool{},
		reconn:  map[string]uint64{},
		stale:   stale,
		retire:  retire,
		now:     time.Now,
	}
}

func (s *State) dev(id int) *device {
	d, ok := s.devices[id]
	if !ok {
		d = &device{id: id, messages: map[string]uint64{}}
		s.devices[id] = d
	}
	return d
}

func (s *State) SetBrokerConnected(server string, up bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if was, seen := s.servers[server]; seen && was && !up {
		s.reconn[server]++
	}
	s.servers[server] = up
}

func (s *State) ForgetServer(server string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.servers, server)
}

func (s *State) SeeDevice(id int, server string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d := s.dev(id)
	d.server = server
	d.online = true
}

func (s *State) SetDeviceOnline(id int, online bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.dev(id).online = online
}

func (s *State) CountMessage(id int, name string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.dev(id).messages[name]++
}

func (s *State) Temps(id int, m Temps) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d := s.dev(id)
	now := s.now()

	if d.cook == nil || d.cook.cookID != m.CookID {
		d.cook = &cook{cookID: m.CookID, startedAt: now, history: newHistory()}
	}
	c := d.cook
	c.receivedAt = now
	c.dataAt = time.Unix(int64(m.Sec), 0)
	c.setDeci = m.SetTemp
	c.blower = m.Blower

	if len(m.Temps) > 0 {
		c.pitDeci = m.Temps[0]
		c.pitPlugged = m.Temps[0] != probeUnplugged
	}
	for i := range c.probesDeci {
		if i+1 < len(m.Temps) {
			c.probesDeci[i] = m.Temps[i+1]
		} else {
			c.probesDeci[i] = probeUnplugged
		}
	}

	if c.pitPlugged && fahrenheit(c.pitDeci) >= fahrenheit(c.setDeci)-pitAtTarget {
		c.reachedSet = true
	}
	c.history.record(now.Sub(c.startedAt), c.reading())
}

func (c *cook) reading() bucket {
	b := bucket{pitSeries: probeUnplugged, setSeries: c.setDeci}
	if c.pitPlugged {
		b[pitSeries] = c.pitDeci
	}
	copy(b[probeSeries:], c.probesDeci[:])
	return b
}

func (s *State) liveCook(d *device, now time.Time) *cook {
	if d.cook != nil && now.Sub(d.cook.receivedAt) > s.retire {
		d.cook = nil
	}
	return d.cook
}

func (s *State) active(c *cook, now time.Time) bool {
	return now.Sub(c.receivedAt) <= s.stale
}

func (s *State) Labels(id int, values []string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d := s.dev(id)
	for i := range d.labels {
		d.labels[i] = ""
		if i+1 < len(values) {
			d.labels[i] = values[i+1]
		}
	}
}

func (s *State) MeatAlarm(id, sensor int, action string) {
	if sensor < 1 || sensor > 3 {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	on := action != "off"
	s.dev(id).meatAlarm[sensor-1] = &on
}

func (s *State) PitAlarm(id int, enabled bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.dev(id).pitAlarm = &enabled
}

func (s *State) SupplyVoltage(id, deciV int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.dev(id).supplyDeciV = &deciV
}

func (s *State) cookEvent(id int, f func(c *cook)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if c := s.dev(id).cook; c != nil {
		f(c)
	}
}

func (s *State) Lid(id int, open bool) {
	s.cookEvent(id, func(c *cook) { c.lidOpen = open })
}

func (s *State) MeatAlarmTriggered(id, sensor int) {
	if sensor < 1 || sensor > 3 {
		return
	}
	s.cookEvent(id, func(c *cook) { c.meatTriggered[sensor-1] = true })
}

func (s *State) PitAlarmTriggered(id int) {
	now := s.now()
	s.cookEvent(id, func(c *cook) { c.pitAlarmAt = now })
}

func (s *State) VentAdvice(id int) {
	now := s.now()
	s.cookEvent(id, func(c *cook) { c.ventAdviceAt = now })
}

var (
	descBroker = prometheus.NewDesc("flameboss_broker_connected",
		"1 when this exporter holds an MQTT connection to the named Flame Boss server.",
		[]string{"server"}, nil)
	descReconnects = prometheus.NewDesc("flameboss_broker_reconnects_total",
		"Times a connection to the named Flame Boss server was lost.",
		[]string{"server"}, nil)
	descOnline = prometheus.NewDesc("flameboss_device_online",
		"1 when the Flame Boss control plane reports the controller as connected.",
		[]string{"device"}, nil)
	descServer = prometheus.NewDesc("flameboss_device_server",
		"1, labelled with the Flame Boss server the controller is currently on.",
		[]string{"device", "server"}, nil)
	descMessages = prometheus.NewDesc("flameboss_messages_total",
		"Uplink messages received, by message name.",
		[]string{"device", "name"}, nil)
	descCook = prometheus.NewDesc("flameboss_cook",
		"1, labelled with the id of the cook the controller is currently logging.",
		[]string{"device", "cook_id"}, nil)
	descCookActive = prometheus.NewDesc("flameboss_cook_active",
		"1 while cook telemetry is arriving, 0 once it has gone quiet.",
		[]string{"device"}, nil)
	descCookStart = prometheus.NewDesc("flameboss_cook_start_timestamp_seconds",
		"When this exporter first saw telemetry for the current cook.",
		[]string{"device"}, nil)
	descDataAt = prometheus.NewDesc("flameboss_telemetry_timestamp_seconds",
		"The controller's own timestamp on its last reading.",
		[]string{"device"}, nil)
	descPit = prometheus.NewDesc("flameboss_pit_temp_fahrenheit",
		"Pit temperature.",
		[]string{"device"}, nil)
	descPitPlugged = prometheus.NewDesc("flameboss_pit_probe_connected",
		"1 when the pit probe is plugged in.",
		[]string{"device"}, nil)
	descTarget = prometheus.NewDesc("flameboss_pit_target_fahrenheit",
		"Set temperature the controller is holding the pit to.",
		[]string{"device"}, nil)
	descReached = prometheus.NewDesc("flameboss_pit_reached_target",
		"1 once the pit has come within 5F of set at least once during this cook.",
		[]string{"device"}, nil)
	descProbe = prometheus.NewDesc("flameboss_probe_temp_fahrenheit",
		"Meat probe temperature. An unplugged probe reports no series.",
		[]string{"device", "probe"}, nil)
	descBlower = prometheus.NewDesc("flameboss_blower_percent",
		"Blower duty cycle.",
		[]string{"device"}, nil)
	descProbeInfo = prometheus.NewDesc("flameboss_probe_info",
		"1, labelled with the name the controller shows for a meat probe.",
		[]string{"device", "probe", "label"}, nil)
	descMeatAlarm = prometheus.NewDesc("flameboss_meat_alarm_enabled",
		"1 when a done alarm is configured on the probe on the controller itself.",
		[]string{"device", "probe"}, nil)
	descPitAlarm = prometheus.NewDesc("flameboss_pit_alarm_enabled",
		"1 when the controller's own pit alarm is enabled.",
		[]string{"device"}, nil)
	descSupply = prometheus.NewDesc("flameboss_supply_volts",
		"The controller's DC input voltage.",
		[]string{"device"}, nil)
	descLid = prometheus.NewDesc("flameboss_lid_open",
		"1 while the controller reports the cooker open.",
		[]string{"device"}, nil)
	descMeatTriggered = prometheus.NewDesc("flameboss_meat_alarm_triggered",
		"1 once the controller's own done alarm has fired for the probe during this cook.",
		[]string{"device", "probe"}, nil)
	descPitAlarmAt = prometheus.NewDesc("flameboss_pit_alarm_triggered_timestamp_seconds",
		"When the controller's own pit alarm last fired during this cook.",
		[]string{"device"}, nil)
	descVentAdviceAt = prometheus.NewDesc("flameboss_vent_advice_timestamp_seconds",
		"When the controller last advised closing the vent during this cook.",
		[]string{"device"}, nil)
)

func (s *State) Describe(ch chan<- *prometheus.Desc) {
	for _, d := range []*prometheus.Desc{
		descBroker, descReconnects, descOnline, descServer, descMessages,
		descCook, descCookActive, descCookStart, descDataAt, descPit,
		descPitPlugged, descTarget, descReached, descProbe, descBlower,
		descProbeInfo, descMeatAlarm, descPitAlarm, descSupply, descLid,
		descMeatTriggered, descPitAlarmAt, descVentAdviceAt,
	} {
		ch <- d
	}
}

func (s *State) Collect(ch chan<- prometheus.Metric) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()

	gauge := func(d *prometheus.Desc, v float64, labels ...string) {
		ch <- prometheus.MustNewConstMetric(d, prometheus.GaugeValue, v, labels...)
	}

	for _, server := range sortedKeys(s.servers) {
		gauge(descBroker, boolValue(s.servers[server]), server)
	}
	for _, server := range sortedKeys(s.reconn) {
		ch <- prometheus.MustNewConstMetric(descReconnects, prometheus.CounterValue,
			float64(s.reconn[server]), server)
	}

	for _, id := range sortedKeys(s.devices) {
		d := s.devices[id]
		dev := strconv.Itoa(d.id)

		gauge(descOnline, boolValue(d.online), dev)
		if d.server != "" {
			gauge(descServer, 1, dev, d.server)
		}
		for _, name := range sortedKeys(d.messages) {
			ch <- prometheus.MustNewConstMetric(descMessages, prometheus.CounterValue,
				float64(d.messages[name]), dev, name)
		}
		for i, label := range d.labels {
			if label != "" {
				gauge(descProbeInfo, 1, dev, strconv.Itoa(i+1), label)
			}
		}
		for i, on := range d.meatAlarm {
			if on != nil {
				gauge(descMeatAlarm, boolValue(*on), dev, strconv.Itoa(i+1))
			}
		}
		if d.pitAlarm != nil {
			gauge(descPitAlarm, boolValue(*d.pitAlarm), dev)
		}
		if d.supplyDeciV != nil {
			gauge(descSupply, float64(*d.supplyDeciV)/10, dev)
		}

		c := s.liveCook(d, now)
		if c == nil {
			continue
		}

		gauge(descCook, 1, dev, strconv.Itoa(c.cookID))
		gauge(descCookActive, boolValue(s.active(c, now)), dev)
		gauge(descCookStart, float64(c.startedAt.Unix()), dev)
		gauge(descDataAt, float64(c.dataAt.Unix()), dev)
		gauge(descTarget, fahrenheit(c.setDeci), dev)
		gauge(descReached, boolValue(c.reachedSet), dev)
		gauge(descBlower, float64(c.blower)/100, dev)
		gauge(descPitPlugged, boolValue(c.pitPlugged), dev)
		if c.pitPlugged {
			gauge(descPit, fahrenheit(c.pitDeci), dev)
		}
		for i, deci := range c.probesDeci {
			if deci == probeUnplugged {
				continue
			}
			gauge(descProbe, fahrenheit(deci), dev, strconv.Itoa(i+1))
		}
		gauge(descLid, boolValue(c.lidOpen), dev)
		for i, fired := range c.meatTriggered {
			if fired {
				gauge(descMeatTriggered, 1, dev, strconv.Itoa(i+1))
			}
		}
		if !c.pitAlarmAt.IsZero() {
			gauge(descPitAlarmAt, float64(c.pitAlarmAt.Unix()), dev)
		}
		if !c.ventAdviceAt.IsZero() {
			gauge(descVentAdviceAt, float64(c.ventAdviceAt.Unix()), dev)
		}
	}
}

func boolValue(b bool) float64 {
	if b {
		return 1
	}
	return 0
}

type ordered interface{ ~int | ~string }

func sortedKeys[K ordered, V any](m map[K]V) []K {
	keys := make([]K, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool { return keys[i] < keys[j] })
	return keys
}

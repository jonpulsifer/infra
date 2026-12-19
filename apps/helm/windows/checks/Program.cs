using Deckhand;

static void Check(bool ok) { if (!ok) throw new Exception("Deckhand check failed"); }
static void Reject(Action action)
{
    try { action(); } catch (InvalidDataException) { return; }
    throw new Exception("Unsafe input accepted");
}
var raw = File.ReadAllText("default.json");
var profile = Profile.Parse(raw);
Check(profile.Automatic("CS2") == "Gaming" && profile.Automatic("other") == "Desktop");
Check(profile.Frame("Desktop", _ => null) == File.ReadAllText("expected.txt"));
Reject(() => Profile.Parse(raw.Replace("/terminal", "file:///bad")));
Reject(() => Profile.Parse(raw.Replace("/apps", "/mate?ask=bad")));
Reject(() => Slot.Destination("api1", "{\"api1\":\"http://example.org\"}"));
Check(Slot.Destination("api1", "{\"api1\":\"https://example.org\"}").Host == "example.org");
var key = new Binding("play", "#aaaaaa", false, "next", "mute");
var gesture = new Gesture();
Check(gesture.Event(key, true, 0) == null && gesture.Event(key, false, 70) == null);
Check(gesture.Tick(key, 351) == "play" && gesture.Tick(key, 360) == null);
Check(gesture.Event(key, true, 400) == null && gesture.Event(key, false, 500) == null);
Check(gesture.Event(key, true, 650) == "next" && gesture.Event(key, false, 720) == null);
Check(gesture.Tick(key, 1100) == null && gesture.Event(key, true, 1200) == null);
Check(gesture.Event(key, false, 1900) == "mute" && gesture.Tick(key, 2300) == null);
Check(key.Light(_ => "#123456") == "#123456");
Check((key with { Action = "" }).Light(_ => null) == key.Color);
Check(new Binding("", "#aaaaaa", false).Light(_ => null) == "#000000");

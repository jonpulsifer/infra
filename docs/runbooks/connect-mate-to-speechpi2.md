---
title: Connect Mate to speechpi2
description: Provision the voice-only Mate client for a Raspberry Pi with an AIY Voice HAT.
---

Use this runbook to make the button on [speechpi2](../hosts/speechpi2.md) start and end a Mate call. Mate sends live audio to ElevenLabs Realtime. The speaker can check current weather, forecasts and alerts. It cannot start account tasks or read history. Mate stores no call transcript. On folly, `kthx.lolwtf.ca` resolves to folly's `kthx-proxy`, which routes `/talk/device` to folly's local `mate` edge replica (`clusters/folly/apps/mate/`).

> [!WARNING]
> This procedure changes the running Pi by hand because its SD card is outside GitOps. The microphone opens only after a button press and a successful voice connection. Let people near the Pi know when you test it.

## Before you start

- Verify key-only SSH and disable the factory password before provisioning the device credential.
- Use a supported Raspberry Pi OS for unattended use. The TLS helper works around the legacy Python TLS stack without changing the kernel, system Python, or Voice HAT drivers.
- Make sure the AIY SDK, `python3-aiohttp`, `parec`, and `pacat` are available on the Pi. Confirm that PulseAudio lists the Voice HAT input and output.
- Make sure Mate and the kthx proxy run images with the device call route. Mate also needs its ElevenLabs Realtime configuration.

## Provision the client

1. Create a Login item named `speechpi2 Mate voice token` in the `homelab` vault. Set its password to 43 random letters and digits. Do not use the ElevenLabs key as the token.
2. Verify that the `mate-device-voice` ExternalSecret in the `mate` namespace is ready. External Secrets Operator copies the password to the Secret's `token` field.
3. Build the TLS helper on a machine with Go, not on the Pi.

   ```bash
   CGO_ENABLED=0 GOOS=linux GOARCH=arm GOARM=7 \
     go -C apps/speechpi2/tls build -trimpath -o "$PWD/mate-voice-tls" .
   ```

   Install the binary as `/usr/local/libexec/mate-voice-tls`, `apps/speechpi2/mate_call.py` as `/usr/local/libexec/mate-voice-pi`, and `apps/speechpi2/mate-voice.service` under `/etc/systemd/system/`.

4. Write the same token to `/var/lib/mate-voice-pi/token` with mode `0400` and owner `pi`. Pass it over SSH on stdin; do not put it in shell arguments.
5. Check the connection as `pi` without using the button, LED, or microphone.

   ```bash
   /usr/local/libexec/mate-voice-pi --check \
     --url wss://kthx.lolwtf.ca/talk/device \
     --token-file /var/lib/mate-voice-pi/token \
     --tls-helper /usr/local/libexec/mate-voice-tls
   ```

   Result: Mate reports ready and acknowledges hangup. No audio is sent.

6. Run `sudo systemctl daemon-reload`, then `sudo systemctl start mate-voice.service`.

   Result: `systemctl is-active mate-voice.service` returns `active`. The unit conflicts with `speech.service`, so the two programs cannot control the button together.

7. Press the button. Wait for a steady light, then speak. Press again to end the call. When Mate speaks, the client mutes the mic to avoid feedback.

   Result: The light blinks during setup and stays on when ElevenLabs is ready. The client ignores repeat presses for half a second. It turns off when the call ends. No audio files are written on the Pi.

8. On a supported OS, enable `mate-voice.service` for boot and disable `speech.service` only after the button, mic, speaker and hangup all work.

## If something goes wrong

| Symptom | Cause | Action |
| --- | --- | --- |
| The light stays off | Mate refuses the token, or the voice session does not start | Read `journalctl -u mate-voice.service`. Make sure the device Secret and ElevenLabs Realtime are available. |
| The light works but the audio is silent | The PulseAudio device names differ on the image | Read `pactl list short sources` and `pactl list short sinks`. Set `PULSE_SOURCE` and `PULSE_SINK` in a systemd drop-in. |
| You need the soundboard again | Mate client fails on the Pi | Disable and stop `mate-voice.service`. Enable and start `speech.service`. Revoke the token if the device retires. |

## Related

- [Crew](../apps/mate.md)
- [Manage SOPS secrets](manage-sops-secrets.md)

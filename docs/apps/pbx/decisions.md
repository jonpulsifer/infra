---
title: PBX decisions
description: The constraints behind the folly and offsite Asterisk phone switches that a maintainer would otherwise break.
---

These are the constraints behind the [PBX](../pbx.md), each with the file it governs.

## Checks

- The PBX check boots Asterisk in a loopback-only network namespace with every host rewritten to loopback. A REGISTER with a dummy password from folly's public address can get it blocked by voip.ms and take every line down, 911 included. `.github/scripts/pbx-check.sh`
- A noloaded Asterisk module is silent at boot, so the check requires the PJSIP modules and the timing module that JITTERBUFFER needs. Without a timing module, JITTERBUFFER sets nothing and logs nothing. `.github/scripts/pbx-check.sh`
- `modules.conf` refuses modules that expose trunk passwords or run REST requests outside network policy. ARI users are read-only with no outbound websocket, and the site's network policy limits ARI paths, because a GET of a channel variable still runs dialplan functions. `.github/scripts/pbx-check.sh`
- Every PJSIP endpoint that is not a handset line rings a declared line or none. A caller's DID set as HANDSET would let that caller originate outbound calls, which a golden-number Dial never sees. `.github/scripts/pbx-check.sh`
- The check walks every dialplan priority reachable from an inbound context. Dial names the handset or fixed ElevenLabs numbers, Transfer names a literal SIP URI, and CURLOPT timeouts stay under 5 seconds. `.github/scripts/pbx-inbound-walk.awk`
- The voice renderer budgets 700 KiB for prompts, because all PBX prompts share the `pbx-sounds` ConfigMap and Kubernetes caps a ConfigMap at 1 MiB. `.github/scripts/pbx-voices.sh`

## Calls and trunks

- The ElevenLabs trunk sets `allow_transfer` to no on the endpoint, and the dialplan walker holds the other half. The `from-elevenlabs` context hangs up anything ElevenLabs sends, so a caller is not transferred. `.github/scripts/pbx-check.sh`
- Each trunk identifies by the `X-Dest-User` header alone, with a distinct value. voip.ms delivers a call to the registered contact or to the DID digits with that header, and username and address identifiers run first and take another trunk's calls. `.github/scripts/pbx-check.sh`
- On offsite, a caller the agent does not take is refused and not answered. voip.ms reports an answered call to folly as a successful transfer, and folly's own fallback then never runs. `.github/scripts/pbx-check.sh`
- Each PBX registers to a numbered voip.ms server, because voip.ms requires one for encrypted calls and `ca.voip.ms` is an alias. A DID's point of presence names the same server. `clusters/folly/apps/pbx/kustomization.yaml`, `clusters/offsite/apps/pbx/kustomization.yaml`
- Until the `pbx-elevenlabs` Secret exists, the troll trunk values are `off`, so `agent.conf` sends screened callers to the sinks. An empty password would stop the auth section loading. `clusters/folly/apps/pbx/kustomization.yaml`

## Pod and rollout

- The PBX runs one replica with the Recreate strategy. Two Asterisks would register the same voip.ms sub-account, and the carrier would deliver each inbound call to whichever registered last. `clusters/base/apps/pbx/deployment.yaml`
- Asterisk hangs up every call on SIGTERM and exits within 15 seconds, so a roll cuts calls in progress and changes merge when no call is up. The 300-second grace period covers a hung shutdown and is not a drain. `clusters/base/apps/pbx/deployment.yaml`
- A typed Reloader annotation rolls the pod when `pbx-secrets` changes, because the trunk passwords are read once at pod start. ConfigMaps need no entry. `clusters/base/apps/pbx/deployment.yaml`
- The troll trunk Secret is optional and last in `envFrom`, so it overrides the `off` defaults and a missing item still boots the phone. Reloader does not watch it, because a roll cuts every live call, 911 included. `clusters/folly/apps/pbx/deployment-patch.yaml`
- The pod sets `enableServiceLinks: false`, because the `pbx-sip` and `pbx-metrics` Services would inject `PBX_*` variables that `render.sh` collects into its envsubst list. `clusters/base/apps/pbx/deployment.yaml`
- The startup probe checks that `/metrics` answers, the strongest claim a probe makes without placing a call. Registration state is an alert on the scraped metrics. `clusters/base/apps/pbx/deployment.yaml`
- The kustomization sets the `pbx` namespace so name references rewrite to the content-hashed ConfigMap names. `clusters/base/apps/pbx/kustomization.yaml`
- The Deployment patch applies first, so later patch operations that address `containers/0` find the `asterisk` container. `clusters/folly/apps/pbx/kustomization.yaml`

## Config and secrets

- `render.sh` passes envsubst an explicit variable list, because the dialplan uses `${EXTEN}` and similar names that a bare envsubst blanks. It builds the list with `compgen -e`, since a secret containing a newline breaks parsing `printenv`. `clusters/base/apps/pbx/config/render.sh`
- The ARI password Secret is not optional for `render-config`. Without it, `render.sh` leaves the template's literal placeholder as the password, readable in git. `clusters/folly/apps/pbx/deployment-patch.yaml`
- The `pbx-contacts` template renders one Asterisk global per contact, named by the ten-digit number voip.ms sends as caller. One item with that title and unique field labels is required, or External Secrets fails the item. `clusters/folly/apps/pbx/external-secret-contacts.yaml`
- The voip.ms item's field labels are the sub-account usernames and are quoted in `property`, because YAML reads digit-and-underscore names as integers. The username and server stay literals in `pbx-env`, since one missing property fails the ExternalSecret. `clusters/folly/apps/pbx/external-secret.yaml`
- The offsite PBX reads one Secret, because it needs both the voip.ms password and the ElevenLabs agent number. The password sits in a concealed field named for the account, and a rotation rolls the pod and cuts a call in progress. `clusters/offsite/apps/pbx/external-secret.yaml`
- The `pbx-env` ConfigMap and the handset provisioning profile go through Flux substitution, because the handset address comes from cluster-settings. `clusters/folly/apps/pbx/kustomization.yaml`
- The `pbx-site` ConfigMap opts out of Flux substitution, because the dialplan uses `${...}` and an invalid reference fails the Kustomization. Escaping each one would be unreadable and easy to get wrong. `clusters/offsite/apps/pbx/kustomization.yaml`

## Network policy

- The base policy declares ingress only, and each site declares its own egress. Naming any ingress rule makes ingress default-deny, so the kubelet probe path and the folly handset each need an explicit rule. A missing handset rule drops its REGISTER with no other symptom. `clusters/base/apps/pbx/network-policy.yaml`, `clusters/folly/apps/pbx/network-policy.yaml`
- The PBX admits RTP from the world entity on its pinned media range. Return audio is otherwise dropped until Asterisk sends first, and carriers that latch to the first packet then wait forever. SRTP on the trunks drops what private hosts send. `clusters/base/apps/pbx/network-policy.yaml`
- The policy admits the ElevenLabs trunk host and any host under `hosts.rtc.elevenlabs.io`, because call ACK and BYE go to a Contact host with an unknown label count. In Cilium `*` matches one DNS label and `**.` matches any number. `clusters/folly/apps/pbx/network-policy.yaml`, `clusters/offsite/apps/pbx/network-policy.yaml`
- RTP egress is a port range, not an FQDN rule, because the media address arrives in an SDP body. An FQDN rule lets signalling through and drops audio. `clusters/folly/apps/pbx/network-policy.yaml`, `clusters/offsite/apps/pbx/network-policy.yaml`
- On folly, ElevenLabs media uses ports from 10000 to 60000, so the policy opens ports past 20000 to public addresses only. Private and shared ranges stay excluded because LAN services can listen on those ports. `clusters/folly/apps/pbx/network-policy.yaml`
- On offsite, media goes to public addresses only, and a deny wins over the base policy's allow from world. `clusters/offsite/apps/pbx/network-policy.yaml`

## Handset

- The handset is a LAN host that Cilium treats as world. Its egress RTP range matches the phone's own RTP window, or calls set up and stay silent in one direction. `clusters/folly/apps/pbx/network-policy.yaml`
- The `pbx-sip` Service pins its LoadBalancer address, because the handset's SIP registration and provisioning URL hold that address, which is set by hand on the phone. The provisioning profile uses the same address from cluster-settings. `clusters/folly/apps/pbx/service-lb.yaml`, `clusters/folly/config/cluster-settings.yaml`
- The `pbx-sip` Service uses `externalTrafficPolicy: Local`, because Cilium SNAT would hide the handset's source address, which the pjsip permit ACL and the network policy both key on. `clusters/folly/apps/pbx/service-lb.yaml`
- The network policy takes the handset address from cluster settings, because the apps Kustomization cannot read the anchor topology. The `voip.tf` plan fails when this value and the handset client file differ. `clusters/folly/config/cluster-settings.yaml`
- The policy lets only `CATHY_IP` ring, so the handset's reserved address equals it. A mismatch leaves a handset that registers and never rings. `terraform/network/unifi/folly/voip.tf`
- Lab to Internal has no general allow. The handset policy uses `folly_k8s_cidrs` as source, because REGISTER replies come from the LB VIP and INVITEs are SNAT'd to a node. `terraform/network/unifi/folly/firewall.tf`

## Alerts

- Every folly PBX alert waits five minutes before firing, because a PBX rollout drops the handset for up to a minute. `clusters/folly/monitoring/pbx-rules.yaml`
- The offsite alerts are warnings with a five-minute delay, because that site carries only strangers bound for the troll agent. `clusters/offsite/monitoring/pbx-rules.yaml`

## Image

- The image tag is a hash of its runtime store paths, so any change gets a new tag. Pods pull with `IfNotPresent`, so a reused tag would run whatever copy a node already has. `nix/images/asterisk.nix`
- The image links the store's `/var/lib/asterisk` into place. Asterisk aborts with a Stasis initialization failure if `documentation/core-en_US.xml` is missing. `nix/images/asterisk.nix`

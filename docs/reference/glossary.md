---
title: Glossary
description: The lab-specific terms that the wiki pages use, what each means, and the page that defines it.
---

This page defines the lab's own terms, and the tool terms that have a lab-specific meaning. Each row links to the page that explains the term.

| Term | Meaning | Page |
| --- | --- | --- |
| Agent | A Crew identity with its own instructions and tool limits. Named agents have entries in the roster. | [Agents](../apps/mate.md#agents) |
| Agent draft | A snapshot of a Crew agent’s settings. Saving a draft leaves the live agent unchanged until a manager publishes it. | [Agents](../apps/mate.md#agents) |
| Agent token | A 90-day credential that lets an agent call the kthx MCP endpoint | [Connect an agent to kthx](../runbooks/connect-an-agent-to-kthx.md) |
| Anchor network | The folly network for the anchors and other lab hosts | [Network](../platform/network.md#networks) |
| App | In kthx, a source and the Components deployed from it | [Built apps](../apps/kthx/built-apps.md#concepts) |
| Apps Gateway | The Gateway, with its own VIP, that serves kthx Apps on a cluster | [Ingress and DNS](../platform/network/ingress-and-dns.md#public-names) |
| ARC | Actions Runner Controller, which runs the self-hosted GitHub Actions runners | [Build and release](../platform/build-and-release.md) |
| Artifact | What a kthx Build produces: an image digest or a file tree | [Built apps](../apps/kthx/built-apps.md#concepts) |
| Assignment | The task a Crew coordinator gives a subagent, including its scope and what counts as done | [Subagents](../apps/mate.md#subagents) |
| Atlantis | The server on Old School that plans and applies OpenTofu from pull requests | [OpenTofu and Atlantis](../platform/opentofu.md#atlantis) |
| Auto-upgrade | The daily rebuild of a NixOS host from `main` | [NixOS](../platform/nixos.md#auto-upgrade) |
| bluenose | The GCP project that holds kthx's storage and identities, and its default Vessel | [Cloud accounts](../platform/cloud.md#google-cloud) |
| Bootstrap root | The OpenTofu root in `clusters/<site>/bootstrap/` that installs Flux on a cluster | [How changes ship](../platform/how-changes-ship.md#kubernetes) |
| Build | One run of a kthx build route | [Built apps](../apps/kthx/built-apps.md#builds) |
| Build host | A machine that runs Nix builds for other machines over SSH, such as forge | [Build host and cache](../platform/nixos/build-host-and-cache.md) |
| Build route | Where a kthx Build runs, chosen by its SLSA level | [Built apps](../apps/kthx/built-apps.md#builds) |
| Built app | An App that kthx builds from a repository or archive, signs and deploys | [Built apps](../apps/kthx/built-apps.md) |
| cathy | The office phone, a Cisco SPA504G | [PBX](../apps/pbx.md) |
| CD digest PR | The pull request on `cd/update-digests` that pins the newly built image digests in their manifests | [Build and release](../platform/build-and-release.md#continuous-delivery) |
| Class | In Bosun, what a `runs-on:` label resolves to | [Bosun](../apps/bosun.md#terms) |
| Cluster CA | The FML certificate authority of one Kubernetes cluster | [PKI](../platform/pki.md#chain) |
| `cluster-gateway` | The shared Gateway that apps on a cluster attach routes to | [Ingress and DNS](../platform/network/ingress-and-dns.md#private-names) |
| Component | A `service`, `website` or `job` in a kthx App | [Built apps](../apps/kthx/built-apps.md#concepts) |
| Connector | The Tailscale Connector that routes tailnet traffic into a site | [Remote access](../platform/network/remote-access.md) |
| Coordinator | The Crew agent that answers the user and delegates work to subagents | [Subagents](../apps/mate.md#subagents) |
| Crew | The coding and operations assistant in the kthx console, Discord and Slack | [Crew](../apps/mate.md) |
| Datastore | A Postgres or Valkey instance that kthx gives to Apps | [Built apps](../apps/kthx/built-apps.md#concepts) |
| Deploy | A kthx Artifact and config applied to a Target | [Built apps](../apps/kthx/built-apps.md#concepts) |
| Fleet baseline | The NixOS modules of each deployable host | [NixOS](../platform/nixos.md) |
| Flux Kustomization | A Flux object that applies one directory of `clusters/` | [Kubernetes](../platform/kubernetes.md#how-state-reaches-a-cluster) |
| FML | Folly Mountain Laboratories, the name of the lab's private certificate chain | [PKI](../platform/pki.md) |
| `fml` | Old School's console name for Folly, and Folly's home WLAN | [Network](../platform/network.md) |
| folly | Folly Mountain Labs and its Kubernetes cluster | [Network](../platform/network.md) |
| Follow-up | A message to a Crew background subagent. If the subagent is busy, the message waits until its current run ends. | [Subagents](../apps/mate.md#subagents) |
| Function | In kthx, a JavaScript `fetch` handler on Workers or Cloud Run | [Built apps](../apps/kthx/built-apps.md#concepts) |
| `future` | The folly network with an IPv6 prefix from the WAN | [Network](../platform/network.md#networks) |
| Generation | One build of a NixOS system that a host keeps and can switch back to | [Deploy a NixOS host](../runbooks/deploy-a-nixos-host.md#restore-the-previous-generation) |
| GitOps rule | The rule that nobody changes live state by hand | [How changes ship](../platform/how-changes-ship.md) |
| Host recipient | The age key of a host, derived from its SSH host key | [Secrets](../platform/secrets.md#keys-and-recipients) |
| Hull | The kernel, initrd and manifest that a skiff boots from | [Bosun](../apps/bosun.md#terms) |
| `infra` GitRepository | Flux's copy of this repository | [How changes ship](../platform/how-changes-ship.md#kubernetes) |
| Inspector | The Crew chat view for assignments, transcripts, costs and execution controls | [Subagents](../apps/mate.md#subagents) |
| kthx | The lab's hosting product, with quick sites and built apps | [kthx](../apps/kthx.md) |
| kthx Apps tunnel | The Cloudflare Tunnel named `spindrift`, for public kthx names | [Ingress and DNS](../platform/network/ingress-and-dns.md#public-names) |
| kthx engine | The controller in `apps/kthx-engine` that builds and deploys built apps | [kthx](../apps/kthx.md#how-it-works) |
| Lab resolvers | capsule and spore, which serve lab DNS and time | [Ingress and DNS](../platform/network/ingress-and-dns.md#lab-dns-and-time) |
| `nest` | Folly's console name for Old School | [Network](../platform/network.md) |
| offsite | The Kubernetes cluster at Old School and its command context | [Network](../platform/network.md) |
| oldschool | The site name for Old School and the hostname of its [worker](../hosts/oldschool.md). The cluster uses `offsite`. | [Network](../platform/network.md) |
| Operator key | The owner's age key, a recipient of every SOPS file | [Secrets](../platform/secrets.md#keys-and-recipients) |
| Owner | The human who runs the lab. Pages name each controller, such as Flux. | [Style guide](style-guide.md#voice) |
| Personal chat | Crew’s default chat uses your private persona, instructions and memory. It has no entry in the agent roster. | [Agents](../apps/mate.md#agents) |
| Quick site | A directory that kthx serves at `<name>.kthx.dev` | [Quick sites](../apps/kthx/sites.md) |
| rackpi5 | The NixOS image that forge boots over HTTP when its NVMe does not boot | [rackpi5](../hosts/rackpi5.md) |
| Reach | A kthx Component's exposure: `none`, `private` or `public` | [Built apps](../apps/kthx/built-apps.md#addresses-and-config) |
| Registry | `nix/hosts/default.nix`, the list of every host, image and package | [NixOS](../platform/nixos.md#registry) |
| Retry | In Crew, a new run with fresh instructions in the same background subagent conversation after a failure | [Subagents](../apps/mate.md#subagents) |
| Root | An OpenTofu directory with its own state | [OpenTofu and Atlantis](../platform/opentofu.md) |
| Run | One attempt by a Crew subagent to carry out an assignment. A retry starts a new run for the same assignment. | [Subagents](../apps/mate.md#subagents) |
| Scoped memory | A Crew note for one person, agent or workflow. The note is separate from thread history and shared lab memory. | [Scoped memory](../apps/mate.md#scoped-memory) |
| Site Magic | UniFi's WireGuard tunnel between the Folly and Old School gateways | [Routing and firewall](../platform/network/routing-and-firewall.md) |
| Skiff | A Bosun microVM that runs one GitHub Actions job and then halts | [Bosun](../apps/bosun.md#terms) |
| Status | A page's state. `live` runs, `experiment` is a trial, `parked` is in the tree and runs nowhere, `unplugged` is powered off, `off-git` runs from config outside git, and `unverified` is unconfirmed. | [Style guide](style-guide.md#sections) |
| Steer | An instruction that redirects a Crew background subagent during its current run | [Subagents](../apps/mate.md#subagents) |
| Stop unconfirmed | Crew cannot confirm delivery of a Stop request. | [Subagents](../apps/mate.md#subagents) |
| Stopped | A final state for a Crew subagent. It accepts neither follow-ups nor retries. | [Subagents](../apps/mate.md#subagents) |
| Stopping | Crew accepts no new work for this subagent and awaits confirmation that execution ends. | [Subagents](../apps/mate.md#subagents) |
| Subagent | A Crew agent that works on a coordinator’s assignment in a separate conversation | [Subagents and handoffs](../apps/mate/how-it-works.md#subagents-and-handoffs) |
| Tailnet | The owner's Tailscale network | [Remote access](../platform/network/remote-access.md) |
| Target | One runtime on a Vessel, where a kthx Component runs | [Built apps](../apps/kthx/built-apps.md#targets) |
| Team | A Crew chat target with a stable ID, a named Coordinator, explicit members and delegation instructions. Membership grants no permissions. | [Teams](../apps/mate.md#teams) |
| Team memory | A note for one Team. A Coordinator proposes changes and a superadmin reviews them. | [Teams](../apps/mate.md#teams) |
| Thread | A Crew conversation with a stable ID and a history of turns. Its target is Personal chat, a named agent or a Team. | [How Crew works](../apps/mate/how-it-works.md#agents) |
| Token signer | The key that signs a cluster's ServiceAccount tokens | [PKI](../platform/pki.md#chain) |
| Tronbyt | The self-hosted Tidbyt server on folly | [Tidbyt apps](../apps/tidbyt.md) |
| trusted-builds | The GCP project that holds the kthx signing key and attestor | [Cloud accounts](../platform/cloud.md#google-cloud) |
| Turn | One prompt to Crew and the agent's answer | [Crew](../apps/mate.md) |
| Vessel | A cluster, GCP project, Vercel team or Cloudflare account that kthx deploys to | [Built apps](../apps/kthx/built-apps.md#concepts) |
| VIP | A load-balancer address from `LB_RANGE`, announced over BGP | [Routing and firewall](../platform/network/routing-and-firewall.md#routes) |
| Worker | The sandbox pod in which the executor runs one Crew thread’s tools | [How Crew works](../apps/mate/how-it-works.md#worker-shape) |
| Workload identity | GCP access from an OIDC token of a cluster, GitHub Actions or Vercel, with no stored key | [PKI](../platform/pki.md#workload-identity) |
| Zone | A group of UniFi networks that the gateway filters traffic between | [Routing and firewall](../platform/network/routing-and-firewall.md#firewall) |

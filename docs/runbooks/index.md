---
title: Runbooks
description: Step-by-step procedures for the hosts, clusters, network, secrets and apps, grouped by area.
---

Runbooks are the step-by-step procedures that the owner and agents follow to change, check or repair the lab. The wiki is on Cloudflare Pages, outside the lab, so the runbooks stay readable when the lab is down.

## Hosts

- [Deploy a NixOS host](deploy-a-nixos-host.md): deploy a host's configuration or restore its previous generation
- [Install Talos on a node](install-talos-on-a-node.md): boot a NixOS node into the Talos installer with kexec, and check its volumes
- [Prepare a machine](prepare-a-machine.md): set a new folly machine's firmware and enroll the lab's Secure Boot keys over PXE
- [Provision a node](provision-a-node.md): declare a new folly machine in NetBox and install it as a Talos worker through its `desired_action`
- [Reprovision a node](reprovision-a-node.md): reinstall, attest again or wipe an installed folly node by its `desired_action`
- [Retire a node](retire-a-node.md): drain a folly worker, set its NetBox device to `decommissioning`, and drop it from the exports
- [Build the signed Talos images](build-the-signed-talos-images.md): build folly's Secure Boot installer, ISO, iPXE and HookOS, and check what the build publishes
- [Change the forge EEPROM](change-the-forge-eeprom.md): change forge's boot settings and keep its HTTP boot fallback
- [Install a Windows desktop](install-a-windows-desktop.md): install and update the owner's Windows configuration
- [Install Windows monitoring](install-windows-monitoring.md): add a desktop to folly's Prometheus and repair its agents

## Kubernetes

- [Apply a Kubernetes change](apply-a-kubernetes-change.md): change `clusters/`, share a resource between the clusters, and make sure Flux applies it
- [Get kubectl access](get-cluster-admin-access.md): sign in at Google for `kubectl` access, keep the admin certificate for break-glass, and withdraw access
- [Rebuild a cluster on Talos](rebuild-a-cluster-on-talos.md): replace a cluster's NixOS nodes with Talos, bootstrap etcd, Cilium and Flux, and restore its backups
- [Make a Talos secrets bundle](make-a-talos-secrets-bundle.md): generate a cluster's Talos secrets with its imported signing key, and pin its new CA
- [Install Cilium and Flux on Talos](install-cilium-and-flux-on-talos.md): write a new cluster's kubeconfig context, install Cilium with its BGP peering, and bootstrap Flux
- [Move a cluster's data through a Talos rebuild](move-a-clusters-data-through-a-talos-rebuild.md): freeze the writers, take the last backups, and restore the databases, volumes and kthx Apps
- [Verify a Talos cluster](verify-a-talos-cluster.md): check the nodes, network, identity and workloads of a cluster that runs Talos
- [Issue a talosconfig](issue-a-talosconfig.md): mint the owner's and Crew's Talos API credentials and store them in 1Password
- [Rotate the cluster bootstrap token](rotate-the-cluster-bootstrap-token.md): replace folly's cluster-wide bootstrap token in the Talos bundle, apply it, and delete the old one
- [Add a TPM node to SPIRE](add-a-tpm-node-to-spire.md): read a node's TPM endorsement key hash, admit it on spore, and make sure its agent serves SVIDs
- [Check the Old School SPIRE pilot](check-offsite-spire.md): review the rollout gate and check the smoke identity
- [Operate Postgres](operate-postgres.md): connect to, inspect and restart the CloudNativePG databases
- [Restore a database](restore-a-database.md): restore a Postgres database from its barman backups, and run the restore drill
- [Recover a re-created database](recover-a-re-created-database.md): bring a database back when its `Cluster` is created again under the same name
- [Restore a volume](restore-a-volume.md): restore the files of a volume from a Velero backup
- [Restore from the GCS copy](restore-from-the-gcs-copy.md): copy a Garage bucket back from the encrypted GCS copy
- [Restore a site](restore-a-site.md): copy a kthx quick site's files back from the noncurrent versions the sites bucket keeps
- [Migrate Garage to three nodes](migrate-garage-to-three-nodes.md): move folly's backup store from spore alone to a replication factor 3 cluster on the anchors
- [Migrate a local-path volume](migrate-a-local-path-volume.md): move a hostPath volume to a `local` volume so that Velero can back it up

## Cloud and network

- [Apply an OpenTofu change](apply-an-opentofu-change.md): change a root, check it, and apply it through Atlantis
- [Release a stale state lock](release-a-stale-state-lock.md): confirm a state lock is stale, then release it and plan the root again
- [Authorize Developer Connect](authorize-developer-connect.md): authorize the GitHub connection of the trusted-builds project
- [Inspect the UniFi network](inspect-the-unifi-network.md): read the live state of a UniFi console and compare it with git

## Secrets

- [Manage SOPS secrets](manage-sops-secrets.md): restore the operator age key, edit a SOPS file, add a host, and rotate the key
- [Switch a NetBox token to its own user](switch-a-netbox-token.md): mint a token for the terraform and fleetd users, move each onto it, and revoke the admin tokens
- [Initialize OpenBao](initialize-openbao.md): put the unseal key into forge's YubiKey, initialize the server, store its recovery keys, and make sure a restart unseals it
- [Configure OpenBao's PKI](configure-openbao-pki.md): give OpenBao's configuration its token, deploy it, and make sure the server serves the FML chain
- [Restore OpenBao](restore-openbao.md): bring OpenBao, and the whole FML PKI, back onto a new forge from a Raft snapshot and the escrowed unseal key
- [Make a YubiKey a DevID CA](set-up-a-devid-ca-yubikey.md): generate a DevID CA key on an anchor's YubiKey, certify it with Atlantis, and write the certificate into the card

## Apps

- [Install kthx](install-kthx.md): install the kthx engine on the Old School cluster
- [Connect an agent to kthx](connect-an-agent-to-kthx.md): mint an agent token and connect an MCP client, Crew or the workstation
- [Add a person to Crew](add-a-person-to-mate.md): give someone Crew's web app with their own profile, voice and daily turns
- [Connect Deckhand](connect-deckhand.md): set up a Keybow 2040 as a Windows macro pad
- [Repair the Crew GitHub credential](repair-the-rowbutt-github-credential.md): check, rotate and replace the GitHub App credential of Crew
- [Rotate the Crew Slack token](rotate-the-rowbutt-slack-token.md): replace Crew's Slack App-Level Token, and revoke tokens that other clients hold
- [Sign Crew in to ChatGPT](sign-rowbutt-in-to-chatgpt.md): sign Crew in to the owner's ChatGPT subscription from chat, and sign it out
- [Operate the Crew model fallback](operate-the-rowbutt-model-fallback.md): check which model answers Crew, keep turns off ChatGPT, and drill the fallback
- [Evaluate the Crew models](evaluate-the-rowbutt-models.md): read what the recorded turns say about each model, and replay the recorded tool decisions against a candidate
- [Operate the Smiirl counter](operate-the-smiirl-counter.md): check, calibrate and repair the Smiirl counter
- [Operate the Flame Boss exporter](operate-the-flame-boss-exporter.md): check a cook, act on its alerts, and replace the Flame Boss token
- [Repair a kiosk](repair-a-kiosk.md): restart or start a Weather Hub kiosk
- [Connect an agent to the wiki](connect-an-agent-to-the-wiki.md): add the wiki's MCP endpoint to an MCP client
- [Operate the office phone](operate-the-office-phone.md): check, change and debug the office phone and the folly PBX
- [Screen callers on the office phone](screen-callers-on-the-office-phone.md): add a contact who skips the press-5 screen, use the star codes, and render the prompts
- [Operate the Old School PBX](operate-the-offsite-pbx.md): check the Old School PBX that hands calls to the troll agent, and find why a call failed
- [Run a Slurm demo](run-a-slurm-demo.md): reach the Slinky login pod on folly, run the demo scripts, drain a worker, and call the REST API

## Every change

- [Test a change](test-a-change.md): run the local check for each kind of change before you open a pull request

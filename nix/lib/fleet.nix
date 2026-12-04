let
  fleet =
    (builtins.fromJSON (builtins.readFile ../../terraform/network/tailscale/fleet.tf.json))
    .locals.fleet;
in
{
  tailnet = fleet.tailnet;

  dnsZone = fleet.dns_zone;

  oidcHost = "oidc.${fleet.dns_zone}";

  hubUrl = "https://hub.${fleet.dns_zone}";
}

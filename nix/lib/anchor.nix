let
  data =
    (builtins.fromJSON (builtins.readFile ../../clusters/folly/config/anchor-topology.json)).data;
in
{
  inherit data;
  cidr = data.ANCHOR_CIDR;
  futureCidr = data.FUTURE_CIDR;
  bootstrap = {
    cidr = data.BOOTSTRAP_CIDR;
    vlan = builtins.fromJSON data.BOOTSTRAP_VLAN;
    hosts.spore = data.SPORE_BOOTSTRAP_IP;
  };
  ns = {
    ns1 = data.NS1_IP;
    ns2 = data.NS2_IP;
  };
  s3Vip = data.S3_VIP;
  hosts = {
    capsule = data.CAPSULE_IP;
    spore = data.SPORE_IP;
    forge = data.FORGE_IP;
    cloudpi4 = data.CLOUDPI4_IP;
    radiopi0 = data.RADIOPI0_IP;
  };
}

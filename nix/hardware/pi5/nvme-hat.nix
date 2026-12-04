{ pkgs, ... }:
{
  hardware.raspberry-pi.config.pi5.base-dt-params = {
    pciex1 = {
      enable = true;
    };
  };

  environment.systemPackages = [ pkgs.raspberrypi-eeprom ];
}

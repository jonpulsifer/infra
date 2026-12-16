import usb_cdc
import usb_hid

usb_hid.disable()
usb_cdc.enable(console=False, data=True)

# Read the protected pre-bridge v5 state on stdin. Emit only literal import targets and IDs.
def positive:
  tostring | if test("^[1-9][0-9]*$") then . else error("invalid NetBox ID") end;

def target:
  . as $r | .instances[] |
  if has("deposed") or .status == "tainted" then error("unstable NetBox instance") else . end |
  (if $r.type == "netbox_device_primary_ip" then "netbox_primary_ip" else $r.type end) as $type |
  (if has("index_key") then "[\(.index_key | @json)]" else "" end) as $suffix |
  {
    to: "\($type).\($r.name)\($suffix)",
    id: (if $type == "netbox_primary_ip" then "device/\(.attributes.device_id | positive)/4"
         else .attributes.id | positive end)
  };

[.resources[] | select(.module == null and .mode == "managed") |
  select(.type | IN("netbox_custom_field", "netbox_custom_field_choice_set", "netbox_permission",
                    "netbox_device_primary_ip", "netbox_cable")) | target] |
if length == 0 then error("missing Folly state") else {import: sort_by(.to)} end

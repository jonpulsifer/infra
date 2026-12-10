package appliers

import rego.v1

atlantis_appliers := {
    "jonpulsifer",
    "jonpulsifer[bot]",
}

allowed if input.user in atlantis_appliers

deny contains msg if {
    not allowed
    msg := sprintf("%v may not apply. Only %v can.", [object.get(input, "user", "<missing>"), atlantis_appliers])
}

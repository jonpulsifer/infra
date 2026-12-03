{
  lib,
  path ? ../../clusters/folly/inventory/nodes.yaml,
}:
let
  name = "[A-Za-z0-9_.-]+";
  keyRe = "(${name})|\"(${name})\"|'(${name})'";
  comment = "([[:space:]]+#.*)?";
  keyOf = groups: lib.findFirst (g: g != null) null (lib.take 3 groups);

  fail =
    n: line:
    throw "nix/lib/inventory.nix: ${toString path} line ${toString n} is outside the shape this reader takes: ${builtins.toJSON line}";

  value =
    n: line: raw:
    let
      v = lib.trim raw;
      double = builtins.match "\"([^\"]*)\"${comment}" v;
      single = builtins.match "'([^']*)'${comment}" v;
      bare = lib.trim (lib.head (builtins.split "[[:space:]]#" v));
      special = builtins.match "[][\"'{}|>&*!%@`].*" bare != null;
    in
    if v == "" || lib.hasPrefix "#" v then
      { nested = true; }
    else if double != null then
      { scalar = lib.head double; }
    else if single != null then
      { scalar = lib.head single; }
    else if special then
      fail n line
    else
      {
        scalar =
          if bare == "null" || bare == "~" then
            null
          else if bare == "true" then
            true
          else if bare == "false" then
            false
          else
            bare;
      };

  step =
    section: state: entry:
    let
      n = entry.n;
      line = entry.line;
      topMachines = builtins.match "${section}:${comment}" line;
      noMachines = builtins.match "${section}:[[:space:]]*\\{}${comment}" line;
      machine = builtins.match "  (${keyRe}):${comment}" line;
      key = builtins.match "    (${keyRe}):(.*)" line;
      deeper = builtins.match "      .*" line;
    in
    if builtins.match "[[:space:]]*(#.*)?" line != null then
      state
    else if topMachines != null then
      if state.seen then
        fail n line
      else
        state
        // {
          inMachines = true;
          seen = true;
        }
    else if noMachines != null then
      if state.seen then
        fail n line
      else
        state
        // {
          inMachines = false;
          seen = true;
        }
    else if builtins.match "[^[:space:]].*" line != null then
      state
      // {
        inMachines = false;
        current = null;
        nested = false;
      }
    else if !state.inMachines then
      state
    else if machine != null then
      let
        m = keyOf (lib.tail machine);
      in
      if state.machines ? ${m} then
        fail n line
      else
        state
        // {
          current = m;
          nested = false;
          machines = state.machines // {
            ${m} = { };
          };
        }
    else if key != null && state.current != null then
      let
        k = keyOf (lib.tail key);
        v = value n line (lib.last key);
      in
      if state.machines.${state.current} ? ${k} then
        fail n line
      else if v ? nested then
        state // { nested = true; }
      else
        state
        // {
          nested = false;
          machines = state.machines // {
            ${state.current} = state.machines.${state.current} // {
              ${k} = v.scalar;
            };
          };
        }
    else if deeper != null && state.nested then
      state
    else
      fail n line;

  lines = lib.imap1 (n: line: {
    inherit n;
    line = lib.removeSuffix "\r" line;
  }) (lib.splitString "\n" (builtins.readFile path));
  section =
    key:
    let
      parsed = lib.foldl' (step key) {
        inMachines = false;
        seen = false;
        current = null;
        nested = false;
        machines = { };
      } lines;
    in
    if parsed.seen then
      parsed.machines
    else
      throw "nix/lib/inventory.nix: ${toString path} has no top-level ${key}: key";

  models = section "models";
  defaults =
    model:
    lib.getAttrs (lib.intersectLists [ "disk" "tpm" "amt" "secure_boot" ] (lib.attrNames model)) model;
in
lib.mapAttrs (
  node: n:
  if n ? model && models ? ${n.model} then
    defaults models.${n.model} // n
  else
    throw "nix/lib/inventory.nix: ${node}'s model is no key of models in ${toString path}"
) (section "nodes")

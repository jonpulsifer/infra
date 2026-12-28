import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import {
  loadRepoGraph,
  planForFiles,
  suggestedTasksForPlan,
} from './ci-plan.ts';

const root = resolve(import.meta.dir, '..');
const graph = loadRepoGraph(root);

describe('ci-plan', () => {
  test('auto-discovers all Go modules including speechpi2/tls, rackstat, view-counter, orgpolicyauditor', () => {
    expect(graph.goModules).toContain('apps/speechpi2/tls');
    expect(graph.goModules).toContain('apps/rackstat');
    expect(graph.goModules).toContain('apps/view-counter');
    expect(graph.goModules).toContain('apps/orgpolicyauditor');
    expect(graph.goModules).toContain('apps/fleetd');
  });

  test('routes a single Go module change only to that module', () => {
    const plan = planForFiles(graph, ['apps/rackstat/main.go']);
    expect(plan.goModules).toEqual(['apps/rackstat']);
    expect(plan.typescript).toBe(false);
    expect(plan.nix).toBe(false);
    expect(plan.pkiVerify).toBe(false);
  });

  test('routes PKI cert changes to ceremony, pki, attest, and pkiVerify', () => {
    const plan = planForFiles(graph, ['terraform/pki/certs/fml-root.pem']);
    expect(plan.goModules).toEqual([
      'apps/fml-attest',
      'apps/fml-ceremony',
      'apps/fml-pki',
    ]);
    expect(plan.pkiVerify).toBe(true);
  });

  test('routes Rust and ceremony edits to rust differential check', () => {
    expect(planForFiles(graph, ['apps/fml-derive-rs/src/lib.rs']).rust).toBe(
      true,
    );
    expect(
      planForFiles(graph, ['apps/fml-ceremony/derive/derive.go']).rust,
    ).toBe(true);
  });

  test('auto-discovers previously missed TypeScript workspaces', () => {
    for (const file of [
      'packages/agent-blocks/src/index.ts',
      'packages/agent-sprites/src/index.ts',
      'packages/rex-client/src/index.ts',
      'apps/helm/src/index.ts',
    ]) {
      expect(planForFiles(graph, [file]).typescript).toBe(true);
    }
  });

  test('mise.toml tool bump does not trigger TypeScript CI', () => {
    const plan = planForFiles(graph, ['mise.toml']);
    expect(plan.typescript).toBe(false);
    expect(plan.shell).toBe(true);
    expect(plan.talosParity).toBe(true);
  });

  test('digest-only flag skips TypeScript validation', () => {
    const plan = planForFiles(
      graph,
      ['clusters/offsite/apps/mate/deployment.yaml'],
      { digestOnly: true },
    );
    expect(plan.typescript).toBe(false);
    expect(plan.k8s).toBe(true);
    expect(plan.shell).toBe(false);
  });

  test('resolves Terraform module edits to calling roots', () => {
    const plan = planForFiles(graph, [
      'terraform/modules/talos-cluster/main.tf',
    ]);
    expect(plan.terraformRoots).toContain('clusters/folly/talos');
    expect(plan.terraformRoots).toContain('clusters/offsite/talos');
    expect(plan.terraformRoots).not.toContain(
      'terraform/modules/talos-cluster',
    );
    expect(plan.talosParity).toBe(true);
  });

  test('the Folly gateway address validates the Old School DNS record too', () => {
    const plan = planForFiles(graph, [
      'clusters/folly/config/anchor-topology.json',
    ]);
    expect(plan.terraformRoots).toEqual([
      'terraform/netbox/folly',
      'terraform/network/unifi/folly',
      'terraform/network/unifi/offsite',
    ]);
  });

  test('routes tf.json and fleet JSON files to Terraform and Nix', () => {
    const fleetJson = planForFiles(graph, [
      'terraform/network/tailscale/fleet.tf.json',
    ]);
    expect(fleetJson.terraformRoots).toEqual([
      'clusters/folly/talos',
      'clusters/offsite/talos',
      'terraform/network/tailscale',
    ]);

    const classInputs = planForFiles(graph, [
      'clusters/folly/fleet/class-inputs.json',
    ]);
    expect(classInputs.nix).toBe(true);
    expect(classInputs.k8s).toBe(false);
    expect(classInputs.talosParity).toBe(true);
  });

  test('routes skill instructions and nested resources to the runtime tests', () => {
    for (const path of [
      '.agents/skills/fleet-reliability/SKILL.md',
      '.agents/skills/unifi-network/site/index.html',
    ]) {
      const skillPlan = planForFiles(graph, [path]);
      expect(skillPlan.typescript).toBe(true);
      expect(skillPlan.skills).toBe(true);
      expect(skillPlan.docs).toBe(true);
    }
    expect(planForFiles(graph, ['.agents/other']).typescript).toBe(false);
  });

  test('k8s skips talos edits', () => {
    const talosPlan = planForFiles(graph, ['clusters/folly/talos/talos.tf']);
    expect(talosPlan.k8s).toBe(false);
    expect(talosPlan.nix).toBe(true);
    expect(talosPlan.terraformRoots).toEqual(['clusters/folly/talos']);
    expect(talosPlan.talosParity).toBe(true);
  });

  test('routes Python and .NET projects cleanly', () => {
    expect(planForFiles(graph, ['apps/radio-folly/radio.py']).python).toBe(
      true,
    );
    expect(planForFiles(graph, ['apps/keylime-policy/policy.py']).python).toBe(
      true,
    );
    expect(
      planForFiles(graph, ['apps/lookout/src/Lookout.Core/a.cs']).dotnet,
    ).toBe(true);
    expect(planForFiles(graph, ['apps/helm/windows/Core.cs']).dotnet).toBe(
      true,
    );
  });

  test('maps a plan to suggested mise tasks', () => {
    const tasks = suggestedTasksForPlan(
      planForFiles(graph, ['apps/rackstat/main.go']),
    );
    expect(tasks).toContain('check:go');
    expect(tasks).toContain('check:comments');
  });
});

import { Eye, Lock, Rocket, ShieldCheck } from 'lucide-react';
import type { SettingOption } from '../../components/setting-select.tsx';
import type { EngineAccessPolicy } from './lib/types.ts';
export const engineRoles: readonly SettingOption<EngineAccessPolicy['role']>[] =
  [
    { value: 'none', title: 'No engine access', icon: <Lock /> },
    { value: 'viewer', title: 'Viewer · read apps & status', icon: <Eye /> },
    {
      value: 'deployer',
      title: 'Deployer · deploy & configure',
      icon: <Rocket />,
    },
    { value: 'admin', title: 'Admin', icon: <ShieldCheck /> },
  ];

export function githubPresets(assignable = true) {
  return [
    { value: 'custom', title: 'Custom permissions', disabled: true },
    {
      value: 'read',
      title: 'Read',
      note: 'Code and pull requests',
      disabled: !assignable,
    },
    {
      value: 'triage',
      title: 'Triage',
      note: 'Write issues and pull requests',
      disabled: !assignable,
    },
    {
      value: 'contribute',
      title: 'Contribute',
      note: 'Branches and pull requests',
      disabled: !assignable,
    },
    {
      value: 'maintain',
      title: 'Maintain',
      note: 'Write workflows and checks',
      disabled: !assignable,
    },
  ] as const;
}

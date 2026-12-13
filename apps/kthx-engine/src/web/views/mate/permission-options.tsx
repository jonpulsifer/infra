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

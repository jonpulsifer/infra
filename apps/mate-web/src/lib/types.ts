export type ThreadState = 'idle' | 'queued' | 'running' | 'closed';

export type Thread = {
  id: string;
  title: string;
  profile: string;
  model?: string | null;
  state: ThreadState;
  updatedAt: string;
  source?: 'slack' | 'discord';
};

export type ToolCall = {
  id: string;
  title: string;
  state: 'in_progress' | 'complete' | 'error';
};

export type Outcome = 'done' | 'stopped' | 'failed';

export type Message = {
  id: string;
  role: 'user' | 'assistant' | 'notice';
  author: string;
  text: string;
  tools: ToolCall[];
  steps: string[];
  outcome: Outcome | null;
  createdAt: string;
};

export type Attachment = { name: string; type: string; text: string };

export type Me = {
  person: { id: string; name: string; profile: string; voice: boolean };
  profiles: string[];
  voiceProfiles?: { id: string; label: string }[];
  models?: string[];
  profileModels?: Record<string, string>;
  turnsToday?: number;
  dailyTurns?: number;
  fallback?: boolean;
};

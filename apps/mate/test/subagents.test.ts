import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import {
  type AssistantMessage,
  createModels,
  createProvider,
  type Model,
  type SimpleStreamOptions,
  type TranscriptContext,
} from '@earendil-works/pi-ai';
import {
  createFauxCore,
  fauxAssistantMessage,
  fauxToolCall,
} from '@earendil-works/pi-ai/providers/faux';
import {
  getCurrentSystemPrompt,
  getCurrentTools,
} from '@earendil-works/pi-ai/utils/transcript';
import { LiveDoc, MemoryStorage } from '@earendil-works/pi-durable';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { PiBrain, type SessionSource } from '../src/brain.ts';
import type { BrainProfile, ModelSetup } from '../src/brain-inputs.ts';
import type { ThreadRef } from '../src/channel.ts';
import type { PersonalInstructions } from '../src/instructions.ts';
import { liveTool } from '../src/private-inspector.ts';
import { loadPromptSource } from '../src/profile.ts';
import type { Profile } from '../src/profiles.ts';
import type { PromptSink, Update } from '../src/sandbox.ts';
import type { SubagentStreamView } from '../src/session-stream.ts';
import { MemoryMemberStore, MemoryThreadStore } from '../src/store.ts';
import {
  admitMessage,
  confirmWhenIdle,
  SubagentRegistryDoc,
  settleBackground,
  stopAssignment,
} from '../src/subagent-lifecycle.ts';
import { SUBAGENT_ROLE_IDS } from '../src/subagent-roles.ts';
import {
  SubagentMetaDoc,
  subagentTools,
  subagentUsage,
} from '../src/subagents.ts';
import { ChatTargets } from '../src/team-chat.ts';
import { listWorktrees } from '../src/worktrees.ts';
import { FIXTURE_PROFILES as PROFILES } from './fixtures-profiles.ts';
import { LocalExecutor } from './local-executor.ts';
import { RecordingInstruments, RecordingLog } from './support.ts';

const price = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 };
const ASKER = { asker: 'u1', message: { chat: 'c1', id: 'm1' } };
const DIRECT_OWNER = { ...ASKER, directPersonal: true } as const;
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function git(repoRoot: string, ...args: string[]): string {
  const res = spawnSync('git', ['-C', repoRoot, ...args], {
    encoding: 'utf8',
  });
  if (res.status !== 0) {
    throw new Error(
      `git ${args.join(' ')} failed: ${res.stderr || res.stdout}`,
    );
  }
  return res.stdout.trim();
}

function makeGitRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mate-subagents-'));
  tempDirs.push(dir);
  git(dir, 'init', '-b', 'main');
  git(dir, 'config', 'user.name', 'Test User');
  git(dir, 'config', 'user.email', 'test@example.com');
  writeFileSync(join(dir, 'README.md'), 'repo root\n');
  git(dir, 'add', 'README.md');
  git(dir, 'commit', '-m', 'init');
  return dir;
}

class Recorder implements PromptSink {
  readonly updates: Update[] = [];
  update(update: Update): void {
    this.updates.push(update);
  }
  get text(): string {
    return this.updates.map((u) => (u.kind === 'text' ? u.delta : '')).join('');
  }
  get cards() {
    return this.updates.flatMap((u) => (u.kind === 'tool' ? [u.call] : []));
  }
}

interface RecordedModelCall {
  readonly model: string;
  readonly sessionId?: string;
  readonly systemPrompt?: string;
  readonly toolNames: string[];
  readonly userTexts: string[];
  readonly toolResults: { name: string; isError: boolean; text: string }[];
  readonly messageCount: number;
}

type ScriptHandler = (
  call: RecordedModelCall,
  context: TranscriptContext,
  options: SimpleStreamOptions | undefined,
  model: Model<string>,
) => AssistantMessage | Promise<AssistantMessage>;

function extractText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((b): b is { type: 'text'; text: string } =>
      Boolean(b && typeof b === 'object' && 'type' in b && b.type === 'text'),
    )
    .map((b) => b.text)
    .join('\n');
}

function createScriptedSetup(handler: ScriptHandler): {
  setup: ModelSetup;
  calls: RecordedModelCall[];
  availableModels: string[];
} {
  const calls: RecordedModelCall[] = [];
  const specs = [
    { provider: 'openai-codex', id: 'gpt-6-sol' },
    { provider: 'openai-codex', id: 'gpt-6-luna' },
    { provider: 'aperture', id: 'gpt-6-luna' },
  ];
  const availableModels = specs.map((s) => `${s.provider}/${s.id}`);
  const models = createModels();
  const byProvider = new Map<string, { id: string }[]>();
  for (const s of specs) {
    const arr = byProvider.get(s.provider) ?? [];
    arr.push({ id: s.id });
    byProvider.set(s.provider, arr);
  }
  for (const [providerId, providerModels] of byProvider) {
    const base = createFauxCore({
      api: 'faux',
      provider: providerId,
      models: providerModels.map((m) => ({
        id: m.id,
        reasoning: true,
        cost: price,
      })),
    });
    const makeStream =
      () =>
      (
        model: Model<string>,
        context: TranscriptContext,
        options?: SimpleStreamOptions,
      ) => {
        const userTexts: string[] = [];
        const toolResults: { name: string; isError: boolean; text: string }[] =
          [];
        for (const msg of context.messages) {
          if (msg.role === 'user') userTexts.push(extractText(msg.content));
          else if (msg.role === 'toolResult') {
            toolResults.push({
              name: msg.toolName,
              isError: msg.isError,
              text: extractText(msg.content),
            });
          }
        }
        const recorded: RecordedModelCall = {
          model: `${model.provider}/${model.id}`,
          sessionId: options?.sessionId,
          systemPrompt: getCurrentSystemPrompt(context.messages),
          toolNames: getCurrentTools(context.messages).map((t) => t.name),
          userTexts,
          toolResults,
          messageCount: context.messages.filter((m) => m.role !== 'system')
            .length,
        };
        calls.push(recorded);
        const single = createFauxCore({
          api: 'faux',
          provider: providerId,
          models: [{ id: model.id, reasoning: true, cost: price }],
        });
        single.setResponses([
          (ctx, opts, _state, reqModel) =>
            handler(recorded, ctx, opts, reqModel),
        ]);
        const targetModel = single.getModel(model.id) ?? model;
        return single.streamSimple(targetModel, context, options);
      };
    const provider = createProvider({
      id: providerId,
      name: providerId,
      auth: { apiKey: { name: 'Faux', resolve: async () => ({ auth: {} }) } },
      models: base.models,
      api: {
        stream: makeStream(),
        streamSimple: makeStream(),
        fetchDeferred: base.fetchDeferred,
        cancelDeferred: base.cancelDeferred,
      },
    });
    models.setProvider(provider);
  }

  const primary = models.getModel('openai-codex', 'gpt-6-sol')!;
  return {
    setup: {
      models,
      direct: models,
      model: primary,
      thinking: 'medium',
      router: null,
    },
    calls,
    availableModels,
  };
}

function memorySessions(): SessionSource {
  const storages = new Map<string, MemoryStorage>();
  return {
    open: async (id) => {
      let backing = storages.get(id);
      if (!backing) {
        backing = new MemoryStorage();
        storages.set(id, backing);
      }
      return new Proxy(backing, {
        get(target, prop, receiver) {
          if (prop === 'close') return async () => {};
          const val = Reflect.get(target, prop, receiver);
          return typeof val === 'function' ? val.bind(target) : val;
        },
      });
    },
    delete: async (id) => {
      storages.delete(id);
    },
  };
}

const OPERATOR = PROFILES.get('operator') as Profile;
const INVESTIGATOR = PROFILES.get('investigator') as Profile;

const source = await loadPromptSource({
  root: join(import.meta.dir, '../../..'),
  workspace: '/workspace',
  checkoutRef: 'main',
  configured: {
    github: false,
    vault: false,
    kube: { admin: false, reader: false },
  },
  log: new RecordingLog(),
});

function createTestBrain(options: {
  repoRoot: string;
  handler: ScriptHandler;
  subagentDefaults?: Profile['subagentDefaults'];
  recordMemory?: () => Promise<void>;
  personal?: (id: string) => string | undefined;
  instructions?: PersonalInstructions;
  onSubagent?: (key: string, view: SubagentStreamView) => void;
}) {
  const { setup, calls, availableModels } = createScriptedSetup(
    options.handler,
  );
  const store = new MemoryThreadStore();
  const executor = new LocalExecutor({ root: options.repoRoot });
  const profiles = new Map<string, BrainProfile>([
    [
      'operator',
      {
        profile: {
          ...OPERATOR,
          subagentDefaults: options.subagentDefaults,
          ...(options.personal ? { personalChat: true } : {}),
        },
        prompts: source.forProfile(OPERATOR),
        model: setup.model,
        thinking: 'medium',
        turnTimeoutMs: 60_000,
      },
    ],
    [
      'investigator',
      {
        profile: INVESTIGATOR,
        prompts: source.forProfile(INVESTIGATOR),
        model: setup.direct.getModel('aperture', 'gpt-6-luna')!,
        thinking: 'medium',
        turnTimeoutMs: 60_000,
      },
    ],
  ]);
  const sessions = memorySessions();
  const brain = new PiBrain({
    promptSource: source,
    teams: {
      readMemory: async () => ({ text: '', revision: 0 }),
      proposeMemory: async () => {},
    },
    scopedMemory: {
      read: async ({ scope, id }, capture) => {
        if (options.recordMemory) capture?.(options.recordMemory);
        return `${scope} memory for ${id}`;
      },
    },
    activePerson: (_, id) => id,
    ...(options.personal
      ? {
          members: new MemoryMemberStore(),
          resolvePerson: (id: string) => {
            const profile = options.personal?.(id);
            return profile
              ? { id, profile, name: id, dailyTurns: 100 }
              : undefined;
          },
        }
      : {}),
    db: { up: () => true },
    store,
    sessions,
    executor,
    setup,
    profiles,
    webModels: availableModels,
    mcp: null,
    workspaceRoot: options.repoRoot,
    ...(options.instructions ? { instructions: options.instructions } : {}),
    ...(options.onSubagent ? { onSubagent: options.onSubagent } : {}),
    log: new RecordingLog(),
    metrics: new RecordingInstruments(),
    retry: { enabled: true, maxRetries: 1, baseDelayMs: 1 },
  });
  return { brain, store, sessions, executor, calls, profiles };
}

let refSeq = 0;
function nextRef(): ThreadRef {
  refSeq += 1;
  return { channel: 'web', chat: 'web', thread: `sub-test-${refSeq}` };
}

function toolResultText(call: RecordedModelCall, name: string): string {
  const found = [...call.toolResults].reverse().find((r) => r.name === name);
  return found?.text ?? '';
}

function isRootCall(call: RecordedModelCall): boolean {
  return !call.systemPrompt?.includes('## Subagent assignment');
}

describe('durable Pi subagents and orchestration', () => {
  test('parallel foreground subagent_run with isolated worktrees, report_handoff, and worktree integration', async () => {
    const repoRoot = makeGitRepo();
    const childWorktrees = new Map<string, string>();
    const streamViews: SubagentStreamView[] = [];
    let rootStep = 0;

    const { brain, store, calls } = createTestBrain({
      repoRoot,
      onSubagent: (_key, view) => {
        streamViews.push(view);
      },
      handler: (call) => {
        if (isRootCall(call)) {
          rootStep += 1;
          if (rootStep === 1) {
            return fauxAssistantMessage(
              [
                fauxToolCall(
                  'subagent_run',
                  {
                    role: 'implementer',
                    title: 'alpha',
                    prompt:
                      'Create alpha.txt on your worktree branch and commit.',
                  },
                  { id: 'call-sub-a' },
                ),
                fauxToolCall(
                  'subagent_run',
                  {
                    role: 'implementer',
                    title: 'beta',
                    prompt:
                      'Create beta.txt on your worktree branch and commit.',
                  },
                  { id: 'call-sub-b' },
                ),
              ],
              { stopReason: 'toolUse' },
            );
          }
          if (rootStep === 2) {
            expect(call.toolResults).toHaveLength(2);
            expect(call.toolResults.every((r) => !r.isError)).toBe(true);
            return fauxAssistantMessage(
              fauxToolCall(
                'worktree',
                { action: 'list' },
                { id: 'call-wt-list' },
              ),
              { stopReason: 'toolUse' },
            );
          }
          if (rootStep === 3) {
            const listed = toolResultText(call, 'worktree');
            expect(listed).toContain('mate/sub/');
            const branches = [...listed.matchAll(/`(mate\/sub\/[^`]+)`/g)].map(
              (m) => m[1]!,
            );
            expect(branches).toHaveLength(2);
            return fauxAssistantMessage(
              [
                fauxToolCall(
                  'worktree',
                  { action: 'inspect', id: branches[0]! },
                  { id: 'call-wt-inspect' },
                ),
                fauxToolCall(
                  'worktree',
                  { action: 'integrate', id: branches[0]!, strategy: 'merge' },
                  { id: 'call-wt-merge-a' },
                ),
              ],
              { stopReason: 'toolUse' },
            );
          }
          if (rootStep === 4) {
            const listed =
              call.toolResults.find((r) => r.name === 'worktree')?.text ?? '';
            const branches = [...listed.matchAll(/`(mate\/sub\/[^`]+)`/g)].map(
              (m) => m[1]!,
            );
            return fauxAssistantMessage(
              fauxToolCall(
                'worktree',
                { action: 'integrate', id: branches[1]!, strategy: 'merge' },
                { id: 'call-wt-merge-b' },
              ),
              { stopReason: 'toolUse' },
            );
          }
          if (rootStep === 5) {
            return fauxAssistantMessage(
              fauxToolCall(
                'worktree',
                { action: 'cleanup_all', delete_branch: true },
                { id: 'call-wt-clean' },
              ),
              { stopReason: 'toolUse' },
            );
          }
          return fauxAssistantMessage('Both worktrees merged and cleaned up.');
        }

        const promptText = call.userTexts[0] ?? '';
        const isAlpha = promptText.includes('alpha.txt');
        const filename = isAlpha ? 'alpha.txt' : 'beta.txt';
        const key = call.sessionId ?? (isAlpha ? 'a' : 'b');

        if (call.toolResults.length === 0) {
          const match = call.systemPrompt?.match(
            /isolated git worktree at `([^`]+)`/,
          );
          if (match?.[1]) childWorktrees.set(key, match[1]);
          return fauxAssistantMessage(
            fauxToolCall(
              'write',
              { path: filename, content: `${filename}\n` },
              { id: `call-write-${filename}` },
            ),
            { stopReason: 'toolUse' },
          );
        }
        if (
          call.toolResults.some((r) => r.name === 'write') &&
          !call.toolResults.some((r) => r.name === 'bash')
        ) {
          return fauxAssistantMessage(
            fauxToolCall(
              'bash',
              {
                command: `git add ${filename} && git commit -m "add ${filename}"`,
              },
              { id: `call-git-${filename}` },
            ),
            { stopReason: 'toolUse' },
          );
        }
        return fauxAssistantMessage(
          fauxToolCall(
            'report_handoff',
            {
              summary: `Implemented ${filename}`,
              status: 'complete',
              files_changed: [filename],
              verification: [`created and committed ${filename}`],
            },
            { id: `call-handoff-${filename}` },
          ),
          { stopReason: 'toolUse' },
        );
      },
    });

    const row = await store.open(nextRef(), 'operator');
    const session = await brain.open(row);
    const sink = new Recorder();
    const res = await brain.prompt(
      session,
      'Build alpha and beta',
      sink,
      ASKER,
    );
    expect(res.stopReason).toBe('end_turn');
    expect(sink.text).toBe('Both worktrees merged and cleaned up.');
    expect(childWorktrees.size).toBe(2);
    expect(readFileSync(join(repoRoot, 'alpha.txt'), 'utf8')).toBe(
      'alpha.txt\n',
    );
    expect(readFileSync(join(repoRoot, 'beta.txt'), 'utf8')).toBe('beta.txt\n');
    const remaining = await listWorktrees(
      new NodeExecutionEnv({ cwd: repoRoot }),
      repoRoot,
      BACKGROUND_CONTEXT,
    );
    expect(remaining).toEqual([]);

    const subsLive = await brain.listSubagents(row);
    expect(subsLive).toHaveLength(2);
    expect(subsLive.every((s) => s.status === 'done')).toBe(true);
    expect(subsLive.every((s) => s.handoff?.source === 'structured')).toBe(
      true,
    );
    expect(subsLive.every((s) => s.toolCount >= 3)).toBe(true);
    expect(subsLive.every((s) => s.turns >= 3)).toBe(true);
    expect(streamViews.length).toBeGreaterThan(0);
    expect(
      streamViews.some(
        (view) =>
          view.status === 'running' && view.costUsd > 0 && view.costEstimated,
      ),
    ).toBe(true);

    const detailLive = await brain.subagentTranscript(row, subsLive[0]!.id);
    expect(detailLive).not.toBeNull();
    expect(
      detailLive!.transcript.some((item) => item.toolName === 'write'),
    ).toBe(true);

    await brain.releaseHarness(row.ref);
    const subsClosed = await brain.listSubagents(row);
    expect(subsClosed).toHaveLength(2);
    expect(subsClosed.map((s) => s.id)).toEqual(subsLive.map((s) => s.id));
    const detailClosed = await brain.subagentTranscript(row, subsLive[0]!.id);
    expect(detailClosed?.transcript.length).toBe(detailLive?.transcript.length);
    expect(calls.some((c) => !isRootCall(c))).toBe(true);
  }, 15_000);

  test('plain-text fallback handoff when child finishes without calling report_handoff', async () => {
    const repoRoot = makeGitRepo();
    let rootStep = 0;

    const { brain, store } = createTestBrain({
      repoRoot,
      subagentDefaults: {
        researcher: {
          model: 'aperture/gpt-6-luna',
          thinking: 'high',
          maxTurns: 3,
          instructions: 'Cite filenames.',
        },
      },
      handler: (call, _context, options) => {
        if (isRootCall(call)) {
          rootStep += 1;
          if (rootStep === 1) {
            return fauxAssistantMessage(
              fauxToolCall(
                'subagent_run',
                {
                  role: 'researcher',
                  title: 'quick-check',
                  prompt: 'Report findings as plain text.',
                },
                { id: 'call-sub-plain' },
              ),
              { stopReason: 'toolUse' },
            );
          }
          expect(toolResultText(call, 'subagent_run')).toContain(
            'Found 3 files in the repo.',
          );
          return fauxAssistantMessage('Done.');
        }
        expect(options?.reasoning).toBe('high');
        expect(call.systemPrompt).toContain('Cite filenames.');
        expect(call.systemPrompt).toContain('read-only researcher');
        return fauxAssistantMessage(
          'Found 3 files in the repo.\nAll verified.',
        );
      },
    });

    const row = await store.open(nextRef(), 'operator');
    const session = await brain.open(row);
    const res = await brain.prompt(
      session,
      'Check repo',
      new Recorder(),
      ASKER,
    );
    expect(res.stopReason).toBe('end_turn');
    const subs = await brain.listSubagents(row);
    expect(subs).toHaveLength(1);
    expect(subs[0]?.status).toBe('done');
    expect(subs[0]?.model).toBe('aperture/gpt-6-luna');
    expect(subs[0]?.maxTurns).toBe(3);
    expect(subs[0]?.handoff?.source).toBe('text-fallback');
    expect(subs[0]?.handoff?.summary).toBe('Found 3 files in the repo.');
    expect(subs[0]?.handoff?.rawText).toContain('All verified.');
    await brain.releaseHarness(row.ref);
  });

  test('persistent background lifecycle: spawn, wait, message followUp/steer, manage stop', async () => {
    const repoRoot = makeGitRepo();
    let rootStep = 0;
    let bgId = '';
    const childTurns: string[][] = [];

    const { brain, store } = createTestBrain({
      repoRoot,
      handler: (call) => {
        if (isRootCall(call)) {
          rootStep += 1;
          if (rootStep === 1) {
            return fauxAssistantMessage(
              fauxToolCall(
                'subagent_spawn',
                {
                  role: 'researcher',
                  title: 'bg-worker',
                  prompt: 'Remember secret code ORION.',
                  notify_on_done: true,
                },
                { id: 'call-spawn' },
              ),
              { stopReason: 'toolUse' },
            );
          }
          if (rootStep === 2) {
            const spawnedText = toolResultText(call, 'subagent_spawn');
            const m = spawnedText.match(/subagent `([^`]+)`/);
            bgId = m?.[1] ?? '';
            expect(bgId).not.toBe('');
            return fauxAssistantMessage(
              fauxToolCall(
                'subagent_wait',
                { ids: [bgId], mode: 'all', timeout_seconds: 30 },
                { id: 'call-wait-1' },
              ),
              { stopReason: 'toolUse' },
            );
          }
          if (rootStep === 3) {
            expect(toolResultText(call, 'subagent_wait')).toContain('idle');
            return fauxAssistantMessage(
              fauxToolCall(
                'subagent_message',
                {
                  id: bgId,
                  message: 'What was the secret code?',
                  wait: true,
                  timeout_seconds: 30,
                },
                { id: 'call-msg-wait' },
              ),
              { stopReason: 'toolUse' },
            );
          }
          if (rootStep === 4) {
            expect(toolResultText(call, 'subagent_message')).toContain(
              'Confirmed ORION',
            );
            return fauxAssistantMessage(
              fauxToolCall(
                'subagent_message',
                {
                  id: bgId,
                  message: 'Async note',
                  steer: false,
                  wait: false,
                },
                { id: 'call-msg-async' },
              ),
              { stopReason: 'toolUse' },
            );
          }
          if (rootStep === 5) {
            return fauxAssistantMessage(
              fauxToolCall(
                'subagent_wait',
                { ids: [bgId], mode: 'any', timeout_seconds: 30 },
                { id: 'call-wait-2' },
              ),
              { stopReason: 'toolUse' },
            );
          }
          if (rootStep === 6) {
            return fauxAssistantMessage(
              [
                fauxToolCall(
                  'subagent_manage',
                  { action: 'list' },
                  { id: 'call-manage-list' },
                ),
                fauxToolCall(
                  'subagent_manage',
                  { action: 'inspect', id: bgId },
                  { id: 'call-manage-inspect' },
                ),
                fauxToolCall(
                  'subagent_manage',
                  { action: 'stop', id: bgId },
                  { id: 'call-manage-stop' },
                ),
              ],
              { stopReason: 'toolUse' },
            );
          }
          if (rootStep === 7) {
            return fauxAssistantMessage(
              fauxToolCall(
                'subagent_message',
                { id: bgId, message: 'after stop' },
                { id: 'call-msg-stopped' },
              ),
              { stopReason: 'toolUse' },
            );
          }
          const stoppedErr = [...call.toolResults]
            .reverse()
            .find((r) => r.name === 'subagent_message');
          expect(stoppedErr?.isError).toBe(true);
          expect(stoppedErr?.text).toContain('stopped');
          return fauxAssistantMessage('Background lifecycle verified.');
        }

        childTurns.push([...call.userTexts]);
        const latest = call.userTexts.at(-1) ?? '';
        if (latest.includes('ORION')) {
          return fauxAssistantMessage(
            fauxToolCall(
              'report_handoff',
              { summary: 'Stored code', status: 'complete' },
              { id: 'call-rh-1' },
            ),
            { stopReason: 'toolUse' },
          );
        }
        if (latest.includes('What was')) {
          expect(call.userTexts.join('\n')).toContain('ORION');
          return fauxAssistantMessage(
            fauxToolCall(
              'report_handoff',
              {
                summary: 'Confirmed ORION from prior turn',
                status: 'complete',
              },
              { id: 'call-rh-2' },
            ),
            { stopReason: 'toolUse' },
          );
        }
        return fauxAssistantMessage(
          fauxToolCall(
            'report_handoff',
            { summary: 'Handled async note', status: 'complete' },
            { id: 'call-rh-3' },
          ),
          { stopReason: 'toolUse' },
        );
      },
    });

    const row = await store.open(nextRef(), 'operator');
    const session = await brain.open(row);
    const res = await brain.prompt(
      session,
      'Run bg test',
      new Recorder(),
      ASKER,
    );
    expect(res.stopReason).toBe('end_turn');
    expect(childTurns.length).toBeGreaterThanOrEqual(3);
    const subs = await brain.listSubagents(row);
    expect(subs[0]?.status).toBe('aborted');
    await brain.releaseHarness(row.ref);
  }, 15_000);

  test('failed background retry admits one fresh instruction for the exact run', async () => {
    let launched = false;
    const inputs: string[][] = [];
    const { brain, store, calls } = createTestBrain({
      repoRoot: makeGitRepo(),
      handler: (call) => {
        if (!isRootCall(call)) {
          inputs.push(call.userTexts);
          return inputs.length === 1
            ? fauxAssistantMessage([], {
                stopReason: 'error',
                errorMessage: 'invalid input',
              })
            : fauxAssistantMessage('Recovered');
        }
        if (launched) return fauxAssistantMessage('Launched');
        launched = true;
        return fauxAssistantMessage(
          fauxToolCall('subagent_spawn', {
            role: 'researcher',
            prompt: 'First attempt',
            max_turns: 7,
            notify_on_done: true,
          }),
          { stopReason: 'toolUse' },
        );
      },
    });
    const row = await store.open(nextRef(), 'operator');
    const session = await brain.open(row);
    try {
      await brain.prompt(session, 'Launch', new Recorder(), ASKER);
      const [worker] = await brain.listSubagents(row);
      expect(calls.filter(isRootCall)).toHaveLength(2);
      expect(worker?.status).toBe('failed');
      expect(worker?.retryRun).toBe(1);
      expect(worker?.maxTurns).toBe(7);
      const retry = (n?: number) =>
        brain.messageSubagent(
          row,
          worker!.id,
          'Inspect partial progress',
          false,
          n,
          n ? worker!.createdAt : undefined,
        );
      expect(await retry()).toBe(false);
      expect(await retry(2)).toBe(false);
      expect(
        await brain.messageSubagent(
          row,
          worker!.id,
          'Retry',
          false,
          1,
          '2000-01-01T00:00:00.000Z',
        ),
      ).toBe(false);
      expect(
        await brain.messageSubagent(
          { ...row, sessionId: 'old' },
          worker!.id,
          'Retry',
          false,
          1,
          worker!.createdAt,
        ),
      ).toBe(false);
      expect((await Promise.all([retry(1), retry(1)])).sort()).toEqual([
        false,
        true,
      ]);
      for (
        let i = 0;
        i < 100 && (await brain.listSubagents(row))[0]?.status === 'running';
        i++
      )
        await Bun.sleep(10);
      const [after] = await brain.listSubagents(row);
      expect(after?.status).toBe('idle');
      expect(after?.retryRun).toBeUndefined();
      expect(after?.maxTurns).toBe(7);
      expect(await retry(1)).toBe(false);
      expect(inputs).toHaveLength(2);
      expect(inputs[1]?.at(-1)).toContain('Inspect partial progress');
    } finally {
      await brain.releaseHarness(row.ref);
    }
  });

  for (const action of ['resume', 'stop'])
    test(`Mission Control holds a background tool until ${action}`, async () => {
      const started = Promise.withResolvers<void>();
      const proceed = Promise.withResolvers<void>();
      let launched = false;
      let completed = 0;
      const { brain, store, profiles } = createTestBrain({
        repoRoot: makeGitRepo(),
        handler: async (call) => {
          if (isRootCall(call)) {
            if (launched) return fauxAssistantMessage('Launched');
            launched = true;
            return fauxAssistantMessage(
              fauxToolCall('subagent_spawn', {
                role: 'researcher',
                prompt: 'Inspect file',
                ...(action === 'stop' ? { agent: 'investigator' } : {}),
                notify_on_done: true,
              }),
              { stopReason: 'toolUse' },
            );
          }
          if (call.toolResults.length) {
            if (!call.toolResults[0]?.isError) completed++;
            return fauxAssistantMessage('Finished');
          }
          started.resolve();
          await proceed.promise;
          return fauxAssistantMessage(
            fauxToolCall('read', { path: 'README.md' }),
            { stopReason: 'toolUse' },
          );
        },
      });
      const row = await store.open(nextRef(), 'operator');
      const session = await brain.open(row);
      try {
        const turn = brain.prompt(session, 'Launch', new Recorder(), ASKER);
        await started.promise;
        const [worker] = await brain.listSubagents(row);
        const id = worker!.id;
        expect(worker?.toolGate).toEqual({ run: 1, revision: 0, held: false });
        const target = {
          createdAt: worker!.createdAt,
          run: 1,
          revision: 0,
          held: true,
        };
        expect(await brain.setWorkerGate(row, id, { ...target, run: 2 })).toBe(
          false,
        );
        expect(
          await brain.setWorkerGate(row, id, { ...target, createdAt: 'old' }),
        ).toBe(false);
        expect(await brain.setWorkerGate(row, id, target)).toBe(true);
        expect(await brain.setWorkerGate(row, id, target)).toBe(false);
        expect(await brain.messageSubagent(row, id, 'Proceed')).toBe(false);
        proceed.resolve();
        await Bun.sleep(1200);
        expect((await brain.listSubagents(row))[0]?.toolGate).toEqual({
          run: 1,
          revision: 1,
          held: true,
        });
        expect(completed).toBe(0);
        if (action === 'resume')
          expect(
            await brain.setWorkerGate(row, id, {
              ...target,
              revision: 1,
              held: false,
            }),
          ).toBe(true);
        else {
          profiles.delete('investigator');
          expect(
            await brain.setWorkerGate(row, id, {
              ...target,
              revision: 1,
              held: false,
            }),
          ).toBe(false);
          expect(await brain.stopSubagent(row, id)).toBe(true);
        }
        await turn;
        const [after] = await brain.listSubagents(row);
        expect(after?.status).toBe(action === 'resume' ? 'idle' : 'aborted');
        expect(after?.toolGate).toBeUndefined();
        expect(completed).toBe(action === 'resume' ? 1 : 0);
      } finally {
        proceed.resolve();
        await brain.cancel(session);
        await brain.releaseHarness(row.ref);
      }
    }, 15000);

  test('Mission Control stops a running worker only once in its own session', async () => {
    let launched = false;
    const started = Promise.withResolvers<void>();
    const { brain, store } = createTestBrain({
      repoRoot: makeGitRepo(),
      handler: async (call, _ctx, opts) => {
        if (!isRootCall(call)) {
          started.resolve();
          await new Promise<void>((resolve) => {
            if (opts?.signal?.aborted) resolve();
            else
              opts?.signal?.addEventListener('abort', () => resolve(), {
                once: true,
              });
          });
          return fauxAssistantMessage('Interrupted', { stopReason: 'aborted' });
        }
        if (launched) return fauxAssistantMessage('Launched');
        launched = true;
        return fauxAssistantMessage(
          fauxToolCall('subagent_spawn', {
            role: 'researcher',
            prompt: 'Wait',
            notify_on_done: false,
          }),
          { stopReason: 'toolUse' },
        );
      },
    });
    const row = await store.open(nextRef(), 'operator');
    const session = await brain.open(row);
    try {
      const turn = brain.prompt(session, 'Launch', new Recorder(), ASKER);
      await started.promise;
      const [worker] = await brain.listSubagents(row);
      expect(worker?.status).toBe('running');
      expect(
        await brain.stopSubagent({ ...row, sessionId: 'stale' }, worker!.id),
      ).toBe(false);
      expect((await brain.listSubagents(row))[0]?.status).toBe('running');
      const results = await Promise.all([
        brain.stopSubagent(row, worker!.id),
        brain.stopSubagent(row, worker!.id),
      ]);
      await turn;
      expect(results.sort()).toEqual([false, true]);
      expect((await brain.listSubagents(row))[0]?.status).toBe('aborted');
    } finally {
      await brain.cancel(session);
      await brain.releaseHarness(row.ref);
    }
  });

  test('settling one assignment does not replay sibling completions or interrupt an explicit wait', async () => {
    const firstDone = Promise.withResolvers<void>();
    const completions: string[] = [];
    const { brain, store, calls } = createTestBrain({
      repoRoot: makeGitRepo(),
      onSubagent: (_, view) => {
        if (view.status !== 'idle') return;
        completions.push(view.title);
        if (view.title === 'First') firstDone.resolve();
      },
      handler: async (call) => {
        if (!isRootCall(call)) {
          const title = call.userTexts.at(-1)!;
          if (title === 'Second') await firstDone.promise;
          return fauxAssistantMessage(`${title} handoff`);
        }
        if (!call.toolResults.length)
          return fauxAssistantMessage(
            ['First', 'Second'].map((title) =>
              fauxToolCall(
                'subagent_spawn',
                { role: 'researcher', title, prompt: title },
                { id: `spawn-${title}` },
              ),
            ),
            { stopReason: 'toolUse' },
          );
        if (!toolResultText(call, 'subagent_wait')) {
          const ids = call.toolResults.map(
            ({ text }) => text.match(/subagent `([^`]+)`/)?.[1] ?? '',
          );
          return fauxAssistantMessage(fauxToolCall('subagent_wait', { ids }), {
            stopReason: 'toolUse',
          });
        }
        return fauxAssistantMessage('Combined');
      },
    });
    const row = await store.open(nextRef(), 'operator');
    const session = await brain.open(row);
    try {
      const sink = new Recorder();
      await brain.prompt(session, 'Launch both', sink, ASKER);
      const root = calls.filter(isRootCall);
      expect(root).toHaveLength(3);
      const result = toolResultText(root[2]!, 'subagent_wait');
      expect(result).toContain('First handoff');
      expect(result).toContain('Second handoff');
      expect(root[2]?.userTexts).toEqual(['Launch both']);
      expect(completions).toEqual(['First', 'Second']);
      expect(sink.text).toBe('Combined');
    } finally {
      firstDone.resolve();
      await brain.releaseHarness(row.ref);
    }
  }, 15_000);

  for (const notify of [undefined, true, false]) {
    test(`background handoffs are passive across reopening (notify=${notify})`, async () => {
      const finish = Promise.withResolvers<void>();
      const answering = Promise.withResolvers<void>();
      const views: SubagentStreamView[] = [];
      const { brain, store, calls } = createTestBrain({
        repoRoot: makeGitRepo(),
        onSubagent: (_, view) => views.push(view),
        handler: async (call) => {
          if (isRootCall(call)) {
            if (call.userTexts.length > 1)
              return fauxAssistantMessage('Next reply');
            if (!call.toolResults.length)
              return fauxAssistantMessage(
                fauxToolCall('subagent_spawn', {
                  role: 'researcher',
                  prompt: 'Do slow work then handoff.',
                  ...(notify === undefined ? {} : { notify_on_done: notify }),
                }),
                { stopReason: 'toolUse' },
              );
            answering.resolve();
            return fauxAssistantMessage('Launched');
          }
          await finish.promise;
          if (call.toolResults.length) return fauxAssistantMessage('Finished');
          return fauxAssistantMessage(
            fauxToolCall('report_handoff', {
              summary: 'Background handoff',
              status: 'complete',
            }),
            { stopReason: 'toolUse' },
          );
        },
      });
      const row = await store.open(nextRef(), 'operator');
      const session = await brain.open(row);
      const sink = new Recorder();
      try {
        const turn = brain.prompt(session, 'Launch', sink, ASKER);
        await answering.promise;
        if (notify === false) await turn;
        expect((await brain.listSubagents(row))[0]?.status).toBe('running');
        finish.resolve();
        expect((await turn).stopReason).toBe('end_turn');
        const worker = await waitForWorker(
          () => brain.listSubagents(row),
          'idle',
        );
        expect(worker.handoff?.summary).toBe('Background handoff');
        expect(await brain.stopSubagent(row, worker.id)).toBe(false);
        expect(views.filter((v) => v.status === 'idle')).toHaveLength(1);
        expect(sink.text).toBe('Launched');
        expect(calls.filter(isRootCall)).toHaveLength(2);
        await brain.releaseHarness(row.ref);
        const restored = await brain.open(row);
        expect((await brain.listSubagents(row))[0]?.handoff).toEqual(
          worker.handoff,
        );
        const next = new Recorder();
        await brain.prompt(restored, 'Next', next, ASKER);
        expect(calls.filter(isRootCall)).toHaveLength(3);
        expect(calls.filter(isRootCall).at(-1)?.userTexts).toEqual([
          'Launch',
          'Next',
        ]);
        expect(next.cards.some((card) => card.subagentId === worker.id)).toBe(
          false,
        );
      } finally {
        finish.resolve();
        await brain.releaseHarness(row.ref);
      }
    }, 15_000);
  }

  test('cross-profile delegation uses ephemeral-sandbox outside SandboxSlots and closes it cleanly', async () => {
    const repoRoot = makeGitRepo();
    let rootStep = 0;

    const { brain, store, executor } = createTestBrain({
      repoRoot,
      handler: (call) => {
        if (isRootCall(call)) {
          rootStep += 1;
          if (rootStep === 1) {
            return fauxAssistantMessage(
              fauxToolCall(
                'subagent_run',
                {
                  role: 'researcher',
                  agent: 'investigator',
                  title: 'ro-probe',
                  prompt: 'Run read-only check in isolated sandbox.',
                },
                { id: 'call-sub-ephemeral' },
              ),
              { stopReason: 'toolUse' },
            );
          }
          expect(call.toolResults).toEqual([
            expect.objectContaining({ isError: false }),
          ]);
          return fauxAssistantMessage('Ephemeral check done.');
        }
        if (call.toolResults.length === 0) {
          expect(call.systemPrompt).toContain('isolated ephemeral sandbox');
          return fauxAssistantMessage(
            [
              fauxToolCall(
                'read',
                { path: 'README.md' },
                { id: 'call-eph-bash' },
              ),
              fauxToolCall('skill_list', {}),
            ],
            { stopReason: 'toolUse' },
          );
        }
        return fauxAssistantMessage(
          fauxToolCall(
            'report_handoff',
            { summary: 'Isolated check ok', status: 'complete' },
            { id: 'call-eph-rh' },
          ),
          { stopReason: 'toolUse' },
        );
      },
    });

    const row = await store.open(nextRef(), 'operator');
    const session = await brain.open(row);
    const res = await brain.prompt(
      session,
      'Run isolated probe',
      new Recorder(),
      ASKER,
    );
    expect(res.stopReason).toBe('end_turn');
    const [peer] = await brain.listSubagents(row);
    const transcript = (await brain.subagentTranscript(row, peer!.id))
      ?.transcript;
    expect(transcript).toContainEqual(
      expect.objectContaining({ toolName: 'skill_list', isError: false }),
    );
    expect(executor.ephemerals).toHaveLength(1);
    expect(executor.ephemerals[0]?.profile).toBe('investigator');
    expect(executor.ephemerals[0]?.closed).toBe(true);
    expect(executor.acquisitions).toBe(0);
    expect(existsSync(executor.ephemerals[0]!.root)).toBe(false);
    await brain.releaseHarness(row.ref);
  });

  test.each([
    'parent removed',
    'parent tools narrowed',
    'team removed',
    'peer removed',
    'role disabled',
    'grants narrowed',
    'peer changed',
  ])(
    'denies cached worker access when %s without breaking the parent',
    async (revocation) => {
      let launched = false;
      let attempted = false;
      const { brain, store, executor, profiles } = createTestBrain({
        repoRoot: makeGitRepo(),
        handler: (call) => {
          if (isRootCall(call)) {
            if (launched) return fauxAssistantMessage('Parent still runs.');
            launched = true;
            return fauxAssistantMessage(
              fauxToolCall('subagent_run', {
                role: 'researcher',
                agent: 'investigator',
                prompt: 'Peer probe',
              }),
              { stopReason: 'toolUse' },
            );
          }
          if (attempted) return fauxAssistantMessage('Peer is done.');
          attempted = true;
          expect(executor.ephemerals).toHaveLength(1);
          if (revocation === 'parent removed') profiles.delete('operator');
          if (
            revocation === 'parent tools narrowed' ||
            revocation === 'team removed'
          ) {
            const parent = profiles.get('operator')!;
            profiles.set('operator', {
              ...parent,
              profile: {
                ...parent.profile,
                ...(revocation === 'team removed'
                  ? { teammates: [] }
                  : { tools: { ...parent.profile.tools, base: [] } }),
              },
            });
          }
          if (revocation === 'peer removed') profiles.delete('investigator');
          if (
            revocation === 'role disabled' ||
            revocation === 'grants narrowed'
          ) {
            const parent = profiles.get('operator')!;
            profiles.set('operator', {
              ...parent,
              profile: {
                ...parent.profile,
                ...(revocation === 'role disabled'
                  ? { disabledSubagentRoles: ['researcher'] }
                  : { grants: { ...parent.profile.grants, kube: null } }),
              },
            });
          }
          if (revocation === 'peer changed') {
            const peer = profiles.get('investigator')!;
            profiles.set('investigator', {
              ...peer,
              profile: { ...peer.profile },
            });
          }
          return fauxAssistantMessage(
            [
              fauxToolCall('read', { path: 'README.md' }),
              fauxToolCall('skill_list', {}),
              fauxToolCall('skill_load', { name: 'reviewer' }),
              fauxToolCall('skill_resource', {
                name: 'reviewer',
                path: 'reference.md',
              }),
            ],
            { stopReason: 'toolUse' },
          );
        },
      });
      const row = await store.open(nextRef(), 'operator');
      const session = await brain.open(row);
      const sink = new Recorder();
      try {
        const result = await brain.prompt(session, 'Launch peer', sink, ASKER);
        expect(result.stopReason).toBe('end_turn');
        expect(sink.text).toContain('Parent still runs.');
        expect(attempted).toBe(true);
        expect(executor.calls).toEqual([]);
        const [peer] = await brain.listSubagents(row);
        const results =
          (await brain.subagentTranscript(row, peer!.id))?.transcript ?? [];
        for (const name of [
          'read',
          'skill_list',
          'skill_load',
          'skill_resource',
        ]) {
          expect(results).toContainEqual(
            expect.objectContaining({ toolName: name, isError: true }),
          );
        }
        expect(executor.ephemerals).toHaveLength(1);
        expect(executor.ephemerals[0]?.closed).toBe(true);
      } finally {
        await brain.releaseHarness(row.ref);
      }
    },
  );

  test('refuses follow-up to a durable peer whose profile was removed', async () => {
    let launched = false;
    const { brain, store, executor, profiles } = createTestBrain({
      repoRoot: makeGitRepo(),
      handler: (call) => {
        if (!isRootCall(call)) return fauxAssistantMessage('Peer answered.');
        if (launched) return fauxAssistantMessage('Parent answered.');
        launched = true;
        return fauxAssistantMessage(
          fauxToolCall('subagent_spawn', {
            role: 'researcher',
            agent: 'investigator',
            prompt: 'Peer probe',
            notify_on_done: true,
          }),
          { stopReason: 'toolUse' },
        );
      },
    });
    const row = await store.open(nextRef(), 'operator');
    const session = await brain.open(row);
    try {
      expect(
        (await brain.prompt(session, 'Launch peer', new Recorder(), ASKER))
          .stopReason,
      ).toBe('end_turn');
      const [peer] = await brain.listSubagents(row);
      expect(peer?.status).toBe('idle');
      await brain.releaseHarness(row.ref);
      profiles.delete('investigator');
      const resumed = await brain.open(row);
      expect(await brain.messageSubagent(row, peer!.id, 'Continue')).toBe(
        false,
      );
      expect((await brain.listSubagents(row))[0]?.status).toBe('idle');
      expect(executor.ephemerals).toHaveLength(1);
      expect(
        (await brain.prompt(resumed, 'Root follow-up', new Recorder(), ASKER))
          .stopReason,
      ).toBe('end_turn');
    } finally {
      await brain.releaseHarness(row.ref);
    }
  });

  test('handoff tool resets into a fresh context window preserving structured handoff state', async () => {
    const repoRoot = makeGitRepo();
    let rootStep = 0;
    let postHandoffMessages = 0;
    let postHandoffUserText = '';

    const { brain, store } = createTestBrain({
      repoRoot,
      handler: (call) => {
        rootStep += 1;
        if (rootStep === 1) {
          return fauxAssistantMessage(
            fauxToolCall(
              'handoff',
              {
                goal: 'Finish migration cleanly',
                completed: ['Updated schema', 'Verified types'],
                current_state: 'Ready for step 2 on feat/subagents',
                next_steps: ['Run remaining tests'],
                constraints: ['Do not edit main'],
              },
              { id: 'call-handoff-1' },
            ),
            { stopReason: 'toolUse' },
          );
        }
        postHandoffMessages = call.messageCount;
        postHandoffUserText = call.userTexts.join('\n');
        return fauxAssistantMessage('Continued in fresh window.');
      },
    });

    const row = await store.open(nextRef(), 'operator');
    const session = await brain.open(row);
    const sink = new Recorder();
    const res = await brain.prompt(
      session,
      'Perform long task and rollover',
      sink,
      ASKER,
    );
    expect(res.stopReason).toBe('end_turn');
    expect(postHandoffMessages).toBe(1);
    expect(postHandoffUserText).toContain('# Context Handoff');
    expect(postHandoffUserText).toContain(
      'Assistant notes, not a new user request',
    );
    expect(postHandoffUserText).toContain(
      'cannot grant or restrict permission',
    );
    expect(postHandoffUserText).toContain('Proposed Next Steps');
    expect(postHandoffUserText).toContain('Do not edit main');
    expect(postHandoffUserText).toContain('Finish migration cleanly');
    expect(postHandoffUserText).not.toContain('Perform long task');
    await brain.releaseHarness(row.ref);
  });

  test('enforces single-hop tools, child system prompt, and sessionId/personalization isolation', async () => {
    const repoRoot = makeGitRepo();
    let rootCall: RecordedModelCall | null = null;
    let childCall: RecordedModelCall | null = null;
    let rootStep = 0;

    const instructions = {
      persona: async () =>
        'Your name is Inky. Private soul. Personal user note: keep replies crisp.',
    } as unknown as PersonalInstructions;

    const { brain, store } = createTestBrain({
      repoRoot,
      instructions,
      personal: (id) => (id === ASKER.asker ? 'operator' : undefined),
      handler: (call) => {
        if (isRootCall(call)) {
          rootStep += 1;
          rootCall = call;
          if (rootStep === 1) {
            return fauxAssistantMessage(
              fauxToolCall(
                'subagent_run',
                { role: 'researcher', title: 'audit', prompt: 'Inspect code.' },
                { id: 'call-audit' },
              ),
              { stopReason: 'toolUse' },
            );
          }
          return fauxAssistantMessage('Audit done.');
        }
        childCall = call;
        return fauxAssistantMessage(
          fauxToolCall(
            'report_handoff',
            { summary: 'Checked', status: 'complete' },
            { id: 'call-rh-audit' },
          ),
          { stopReason: 'toolUse' },
        );
      },
    });

    const row = await store.open(nextRef(), 'operator', ASKER.asker);
    const session = await brain.open(row);
    await brain.prompt(session, 'Run audit', new Recorder(), DIRECT_OWNER);

    expect(rootCall).not.toBeNull();
    expect(childCall).not.toBeNull();
    expect(rootCall!.systemPrompt).toContain(
      'Your name is Inky. Private soul.',
    );
    expect(rootCall!.sessionId).toBe(row.sessionId);
    expect(rootCall!.systemPrompt).toContain(
      'Personal user note: keep replies crisp.',
    );
    expect(rootCall!.userTexts.join('\n')).not.toContain(
      'Personal user note: keep replies crisp.',
    );
    expect(rootCall!.toolNames).toContain('subagent_run');
    expect(rootCall!.toolNames).toContain('worktree');
    expect(rootCall!.toolNames).toContain('handoff');

    expect(childCall!.sessionId).toStartWith(`${row.sessionId}:sub:`);
    expect(childCall!.userTexts.join('\n')).not.toContain(
      'Personal user note: keep replies crisp.',
    );
    expect(childCall!.systemPrompt).not.toContain('Personal user note');
    expect(childCall!.systemPrompt).not.toContain('Private soul.');
    expect(childCall!.systemPrompt).toContain('# 1. Guardrails');
    expect(childCall!.toolNames).not.toContain('bash');
    expect(childCall!.systemPrompt).toContain('read-only researcher subagent');
    expect(childCall!.toolNames).toContain('report_handoff');
    for (const forbidden of [
      'subagent_run',
      'subagent_spawn',
      'subagent_message',
      'subagent_wait',
      'subagent_manage',
      'worktree',
      'handoff',
      'wake',
      'rex',
      'write',
      'edit',
    ]) {
      expect(childCall!.toolNames).not.toContain(forbidden);
    }
    await brain.releaseHarness(row.ref);
  });

  test('brain.cancel aborts running background subagent and closes ephemeral sandbox', async () => {
    const repoRoot = makeGitRepo();
    let rootStep = 0;

    const { brain, store, executor } = createTestBrain({
      repoRoot,
      handler: async (call, _ctx, opts) => {
        if (isRootCall(call)) {
          rootStep += 1;
          if (rootStep === 1) {
            return fauxAssistantMessage(
              fauxToolCall(
                'subagent_spawn',
                {
                  role: 'researcher',
                  agent: 'investigator',
                  title: 'slow-bg',
                  prompt: 'Wait until aborted.',
                  notify_on_done: true,
                },
                { id: 'call-spawn-abort' },
              ),
              { stopReason: 'toolUse' },
            );
          }
          return fauxAssistantMessage('Spawned slow-bg.');
        }
        if (call.toolResults.length === 0) {
          return fauxAssistantMessage(
            fauxToolCall('read', { path: 'README.md' }, { id: 'call-bg-bash' }),
            { stopReason: 'toolUse' },
          );
        }
        await new Promise((resolve) => {
          opts?.signal?.addEventListener('abort', resolve, { once: true });
        });
        return fauxAssistantMessage('Interrupted', { stopReason: 'aborted' });
      },
    });

    const row = await store.open(nextRef(), 'operator');
    const session = await brain.open(row);
    const turnPromise = brain.prompt(
      session,
      'Start background worker',
      new Recorder(),
      ASKER,
    );
    for (let i = 0; i < 100; i += 1) {
      if (executor.ephemerals.length > 0) break;
      await Bun.sleep(10);
    }
    await Bun.sleep(40);
    expect(executor.ephemerals).toHaveLength(1);
    await brain.cancel(session);
    const res = await turnPromise;
    expect(res.stopReason).toBe('cancelled');
    expect(executor.ephemerals[0]?.closed).toBe(true);
    const subs = await brain.listSubagents(row);
    expect(subs[0]?.status).toBe('aborted');
    await brain.releaseHarness(row.ref);
  }, 15_000);
});

test('Crew estimates unpriced Codex usage without mutating usage or repricing paid calls', () => {
  const usage = {
    input: 1000,
    output: 100,
    cacheRead: 100,
    cacheWrite: 0,
    totalTokens: 1200,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
  const paid = { ...usage, cost: { ...usage.cost, total: 0.25 } };
  const totals = subagentUsage({
    models: {
      'openai-codex/gpt-6-sol': usage,
      'openai-codex/gpt-6-luna': paid,
    },
    tools: { lookup: paid },
  });
  expect(totals.costEstimated).toBe(true);
  expect(totals.costUsd).toBeCloseTo(0.50302, 7);
  expect(usage.cost.total).toBe(0);
  expect(
    subagentUsage({ models: { 'openai-codex/unknown': usage }, tools: {} }),
  ).toEqual({ costUsd: 0, costEstimated: false, totalTokens: 1200 });
});

test('parent routing follows the active web model rather than the original profile', async () => {
  const model = 'aperture/gpt-6-luna';
  const { brain, store } = createTestBrain({
    repoRoot: makeGitRepo(),
    subagentDefaults: { researcher: { routing: 'parent' } },
    handler: (call) => {
      if (!isRootCall(call)) return fauxAssistantMessage('Checked.');
      if (call.toolResults.length) return fauxAssistantMessage('Done.');
      return fauxAssistantMessage(
        fauxToolCall(
          'subagent_run',
          { role: 'researcher', prompt: 'Check repo.' },
          { id: 'parent-route' },
        ),
        { stopReason: 'toolUse' },
      );
    },
  });
  const row = await store.open(nextRef(), 'operator');
  const session = await brain.open(row);
  await brain.prompt(session, 'Run', new Recorder(), { ...ASKER, model });
  expect((await brain.listSubagents(row))[0]?.model).toBe(model);
  await brain.releaseHarness(row.ref);
});

test('launch tools follow parent role edits and record the specialist, not its base', async () => {
  const model = 'aperture/gpt-6-luna';
  const launches: string[][] = [];
  const { brain, store, profiles, calls } = createTestBrain({
    repoRoot: makeGitRepo(),
    subagentDefaults: {
      researcher: { instructions: 'Base override', routing: 'parent' },
    },
    handler: (call, context) => {
      if (!isRootCall(call)) return fauxAssistantMessage('Checked.');
      const tools = getCurrentTools(context.messages);
      launches.push(
        tools
          .filter((tool) =>
            ['subagent_run', 'subagent_spawn'].includes(tool.name),
          )
          .map((tool) => JSON.stringify(tool)),
      );
      if (launches.length === 2)
        return fauxAssistantMessage(
          fauxToolCall(
            'subagent_spawn',
            { role: 'researcher', prompt: 'Disabled base' },
            { id: 'blocked-spawn' },
          ),
          { stopReason: 'toolUse' },
        );
      if (launches.length > 1) return fauxAssistantMessage('Done.');
      return fauxAssistantMessage(
        fauxToolCall(
          'subagent_run',
          { role: 'audit', prompt: 'Check repo.' },
          { id: 'audit-run' },
        ),
        { stopReason: 'toolUse' },
      );
    },
  });
  const operator = profiles.get('operator')!;
  const profile = {
    ...operator.profile,
    disabledSubagentRoles: [...SUBAGENT_ROLE_IDS],
  };
  profiles.set('operator', {
    ...operator,
    profile: {
      ...profile,
      specialists: {
        audit: {
          baseRole: 'researcher',
          description: 'Audit migrations',
          instructions: 'Check constraints',
          model,
        },
      },
    },
  });
  const row = await store.open(nextRef(), 'operator');
  const session = await brain.open(row);
  await brain.prompt(session, 'Run', new Recorder(), ASKER);
  expect(launches[0]).toHaveLength(2);
  expect(calls.at(-1)?.toolResults.at(-1)).toMatchObject({
    name: 'subagent_spawn',
    isError: true,
  });
  expect(await brain.listSubagents(row)).toHaveLength(1);
  for (const tool of launches[0]!) {
    expect(tool).toContain('Audit migrations');
    expect(tool).toContain('"audit"');
    expect(tool).not.toContain('researcher');
  }
  expect((await brain.listSubagents(row))[0]).toMatchObject({
    role: 'audit',
    model,
  });
  const child = calls.find((call) => !isRootCall(call))!;
  expect(child.systemPrompt).toContain('read-only researcher');
  expect(child.systemPrompt).toContain('Check constraints');
  expect(child.systemPrompt).not.toContain('Base override');
  expect(child.toolNames).not.toContain('write');
  expect(child.toolNames).not.toContain('bash');
  expect(child.toolNames).toContain('read');
  profiles.set('operator', { ...operator, profile });
  await brain.prompt(session, 'Check', new Recorder(), ASKER);
  expect(launches.at(-1)).toEqual([]);
  expect(calls.at(-1)?.toolNames).toContain('subagent_manage');
  profiles.set('operator', operator);
  await brain.prompt(session, 'Again', new Recorder(), ASKER);
  expect(launches.at(-1)).toHaveLength(2);
  expect(launches.at(-1)?.join()).not.toContain('Audit migrations');
  await brain.releaseHarness(row.ref);
});

test('resolves named agent skills and memory without adding either speaker’s private memory', async () => {
  const { brain, store, calls, executor } = createTestBrain({
    repoRoot: makeGitRepo(),
    handler: (call) => {
      if (!call.toolResults.length && !call.userTexts.includes('second'))
        return fauxAssistantMessage(
          fauxToolCall(
            'skill_load',
            { name: 'author-function' },
            { id: 'native-read' },
          ),
          { stopReason: 'toolUse' },
        );
      return fauxAssistantMessage('done');
    },
  });
  const row = await store.open(nextRef(), 'operator');
  const session = await brain.open(row);
  try {
    await brain.prompt(session, 'first', new Recorder(), {
      ...ASKER,
      requester: 'First',
    });
    expect(calls[0]?.systemPrompt).not.toContain('user memory for u1');
    expect(calls[0]?.systemPrompt).toContain('agent memory for operator');
    expect(calls[0]?.toolNames).toContain('skill_load');
    expect(toolResultText(calls[1]!, 'skill_load')).toContain(
      '"name":"author-function"',
    );
    await brain.prompt(session, 'second', new Recorder(), {
      ...ASKER,
      asker: 'u2',
      requester: 'Second',
    });
    const last = calls.at(-1)!;
    expect(last.systemPrompt).not.toContain('user memory for u2');
    expect(last.systemPrompt).not.toContain('user memory for u1');
    expect(last.userTexts.join(' ')).not.toContain('user memory');
    expect(executor.acquisitions).toBe(0);
  } finally {
    await brain.releaseHarness(row.ref);
  }
});

for (const tool of ['subagent_run', 'subagent_spawn']) {
  test(`${tool} retires a Team member removed between registration and admission`, async () => {
    const targets = new ChatTargets();
    let revoked = false;
    const { brain, store, sessions, executor, calls, profiles } =
      createTestBrain({
        repoRoot: makeGitRepo(),
        onSubagent: (_, view) => {
          if (revoked || view.status !== 'running') return;
          revoked = true;
          publish([]);
        },
        handler: (call) => {
          if (revoked || call.toolResults.length)
            return fauxAssistantMessage('Done');
          return fauxAssistantMessage(
            fauxToolCall(tool, {
              role: 'researcher',
              agent: 'investigator',
              prompt: 'Do not deliver this assignment',
            }),
            { stopReason: 'toolUse' },
          );
        },
      });
    function publish(members: string[]) {
      targets.sync(PROFILES, [
        {
          id: 'ops',
          name: 'Operations',
          description: 'Maintenance',
          coordinator: 'operator',
          members,
          delegationFlow: '',
        },
      ]);
      const profile = targets.profiles.get('team_ops')!;
      profiles.set(profile.id, { ...profiles.get('operator')!, profile });
    }
    publish(['investigator']);
    const row = await store.open(nextRef(), 'team_ops');
    try {
      const session = await brain.open(row);
      const result = await brain.prompt(
        session,
        'Delegate',
        new Recorder(),
        ASKER,
      );
      expect(result.stopReason).toBe('end_turn');
      expect(revoked).toBe(true);
      expect(calls).toHaveLength(2);
      expect(calls.at(-1)?.toolResults).toEqual([
        { name: tool, isError: true, text: 'Named agent unavailable.' },
      ]);
      expect(executor.ephemerals).toHaveLength(0);
      const [worker] = await brain.listSubagents(row);
      expect(worker).toMatchObject({ status: 'aborted', turns: 0 });
      expect(worker?.finishedAt).toBeTruthy();
      expect(
        (await brain.subagentTranscript(row, worker!.id))?.transcript,
      ).toEqual([]);
      if (tool === 'subagent_spawn') {
        const storage = await sessions.open(row.sessionId);
        const tasks = await storage.scanTasks(
          { background: true },
          10,
          undefined,
          BACKGROUND_CONTEXT,
        );
        expect(tasks.items.map((task) => task.state.status)).toEqual([
          'terminal',
          'terminal',
        ]);
      }
    } finally {
      await brain.releaseHarness(row.ref);
    }
  });

  test.each(['explicit', 'empty', 'legacy'] as const)(
    `${tool} protects teammate discovery for %s teams`,
    async (team) => {
      const repoRoot = makeGitRepo();
      let step = 0;
      const { brain, store, executor, profiles } = createTestBrain({
        repoRoot,
        handler: (call, context) => {
          expect(isRootCall(call)).toBe(true);
          if (step++ === 0) {
            const description = getCurrentTools(context.messages).find(
              (candidate) => candidate.name === tool,
            )?.description;
            expect(description).toBeDefined();
            if (team === 'explicit') {
              expect(description).toMatch(
                /Eligible teammates by role.*researcher.*: investigator, peer-0/,
              );
            } else {
              expect(description).not.toContain('investigator');
            }
            for (const hidden of [
              'missing',
              'unlisted',
              'too-powerful',
              'peer-9',
              'peer-10',
            ]) {
              expect(description).not.toContain(hidden);
            }
            return fauxAssistantMessage(
              (team === 'legacy'
                ? ['missing', 'too-powerful']
                : ['missing', 'unlisted', 'too-powerful', 'investigator']
              ).map((agent, i) =>
                fauxToolCall(
                  tool,
                  {
                    role: 'researcher',
                    agent,
                    prompt: 'Probe named delegation',
                    ...(i === 3 ? { isolation: 'shared' } : {}),
                  },
                  { id: `team-probe-${i}` },
                ),
              ),
              { stopReason: 'toolUse' },
            );
          }
          const errors = call.toolResults.filter(
            (result) => result.name === tool,
          );
          expect(errors).toHaveLength(team === 'legacy' ? 2 : 4);
          expect(errors.every((result) => result.isError)).toBe(true);
          const names = [
            'investigator',
            ...Array.from({ length: 9 }, (_, i) => `peer-${i}`),
          ];
          const expected =
            team === 'explicit'
              ? `Named agent unavailable. Eligible teammates: ${names.join(', ')}.`
              : 'Named agent unavailable.';
          expect(errors.map((error) => error.text)).toEqual([
            expected,
            expected,
            ...(team === 'legacy'
              ? []
              : [expected, 'Named agent unavailable.']),
          ]);
          return fauxAssistantMessage('Done');
        },
      });
      const parent = profiles.get('operator')!;
      const peer = profiles.get('investigator')!;
      const peerIds = Array.from({ length: 12 }, (_, i) => `peer-${i}`);
      profiles.set('operator', {
        ...parent,
        profile: {
          ...parent.profile,
          enginePolicy: { role: 'viewer' },
          ...(team === 'legacy'
            ? {}
            : {
                teammates:
                  team === 'empty'
                    ? []
                    : [
                        'missing',
                        'too-powerful',
                        'investigator',
                        'investigator',
                        ...peerIds,
                      ],
              }),
        },
      });
      for (const id of [...peerIds, 'unlisted', 'too-powerful']) {
        profiles.set(id, {
          ...peer,
          profile: {
            ...peer.profile,
            id,
            ...(id === 'too-powerful'
              ? { enginePolicy: { role: 'admin' as const } }
              : {}),
          },
        });
      }
      const row = await store.open(nextRef(), 'operator');
      try {
        const session = await brain.open(row);
        const result = await brain.prompt(
          session,
          'Check team',
          new Recorder(),
          ASKER,
        );
        expect(result.stopReason, result.error ?? '').toBe('end_turn');
        expect(step).toBe(2);
        expect(await brain.listSubagents(row)).toEqual([]);
        expect(executor.ephemerals).toHaveLength(0);
      } finally {
        await brain.releaseHarness(row.ref);
      }
    },
  );
}

test('named same-profile delegation preserves the agent on an empty team', async () => {
  const repoRoot = makeGitRepo();
  let launched = false;
  const { brain, store, profiles } = createTestBrain({
    repoRoot,
    handler: (call) => {
      if (!isRootCall(call)) {
        return fauxAssistantMessage(
          fauxToolCall(
            'report_handoff',
            { summary: 'Self named' },
            { id: 'self-handoff' },
          ),
          { stopReason: 'toolUse' },
        );
      }
      if (launched) return fauxAssistantMessage('Done');
      launched = true;
      return fauxAssistantMessage(
        fauxToolCall(
          'subagent_run',
          {
            role: 'researcher',
            agent: 'operator',
            isolation: 'shared',
            prompt: 'Named self',
          },
          { id: 'self-run' },
        ),
        { stopReason: 'toolUse' },
      );
    },
  });
  const parent = profiles.get('operator')!;
  profiles.set('operator', {
    ...parent,
    profile: { ...parent.profile, teammates: [] },
  });
  const row = await store.open(nextRef(), 'operator');
  try {
    const session = await brain.open(row);
    const result = await brain.prompt(
      session,
      'Delegate',
      new Recorder(),
      ASKER,
    );
    expect(result.stopReason).toBe('end_turn');
    expect(await brain.listSubagents(row)).toMatchObject([
      {
        agent: 'operator',
        role: 'researcher',
        isolation: 'shared',
        status: 'done',
      },
    ]);
  } finally {
    await brain.releaseHarness(row.ref);
  }
});

test.each(['turn', 'automation'] as const)(
  'a narrower %s engine scope blocks peer discovery and launch',
  async (source) => {
    const repoRoot = makeGitRepo();
    let step = 0;
    const { brain, store, profiles, executor } = createTestBrain({
      repoRoot,
      handler: (call, context) => {
        expect(isRootCall(call)).toBe(true);
        if (step++ === 0) {
          const tool = getCurrentTools(context.messages).find(
            (t) => t.name === 'subagent_run',
          );
          expect(tool).toBeDefined();
          expect(tool?.description).not.toContain('investigator');
          return fauxAssistantMessage(
            fauxToolCall(
              'subagent_run',
              { role: 'researcher', agent: 'investigator', prompt: 'Check' },
              { id: 'restricted-peer' },
            ),
            { stopReason: 'toolUse' },
          );
        }
        expect(
          call.toolResults.find((r) => r.name === 'subagent_run')?.text,
        ).toBe('Named agent unavailable.');
        return fauxAssistantMessage('Done');
      },
    });
    const parent = profiles.get('operator')!;
    profiles.set('operator', {
      ...parent,
      profile: { ...parent.profile, teammates: ['investigator'] },
    });
    const enginePolicy = { role: 'none' as const };
    const row = {
      ...(await store.open(nextRef(), 'operator')),
      ...(source === 'automation'
        ? { automationOrigin: { id: 'test', title: 'Test', enginePolicy } }
        : {}),
    };
    try {
      const session = await brain.open(row);
      const result = await brain.prompt(session, 'Delegate', new Recorder(), {
        ...ASKER,
        ...(source === 'turn'
          ? {
              turnContext: {
                identity: {
                  kind: 'agent' as const,
                  email: 'test@example.org',
                  displayName: 'Test',
                },
                enginePolicy,
              },
            }
          : {}),
      });
      expect(result.stopReason, result.error ?? '').toBe('end_turn');
      expect(step).toBe(2);
      expect(executor.ephemerals).toHaveLength(0);
    } finally {
      await brain.releaseHarness(row.ref);
    }
  },
);

test.each([
  { scenario: 'missing checker', steer: false, wait: false },
  { scenario: 'revoked peer', steer: true, wait: false },
  { scenario: 'mismatched metadata', steer: true, wait: true },
  { scenario: 'null peer', steer: false, wait: true },
  { scenario: 'authorized peer', steer: true, wait: false },
  { scenario: 'same profile', steer: true, wait: false },
  { scenario: 'ephemeral self', steer: false, wait: false },
  { scenario: 'ordinary ephemeral', steer: false, wait: false },
])(
  'revalidates named-peer message admission: $scenario',
  async ({ scenario, steer, wait }) => {
    const { setup } = createScriptedSetup(() => fauxAssistantMessage('Unused'));
    const parent = {
      profile: OPERATOR,
      prompts: source.forProfile(OPERATOR),
    } as BrainProfile;
    const sameProfile =
      scenario === 'same profile' || scenario === 'ephemeral self';
    const ordinary = scenario === 'ordinary ephemeral';
    const notPeer = sameProfile || ordinary;
    const agent = ordinary
      ? undefined
      : sameProfile
        ? OPERATOR.id
        : INVESTIGATOR.id;
    const isolation =
      scenario === 'same profile' ? 'shared' : 'ephemeral-sandbox';
    const item = {
      id: 'sub-1',
      conversationId: 'child',
      mode: 'background',
      reporterTaskId: 'reporter',
      role: 'researcher',
      agent,
      ephemeralProfileId: isolation === 'ephemeral-sandbox' ? agent : undefined,
      isolation,
      status: steer ? 'running' : 'idle',
      ...(steer ? { activeSubmissionId: 'first' } : {}),
      createdAt: 1,
      reporterRunSeq: 1,
      updatedAt: 1,
    };
    const original = { ...item };
    const meta = {
      ...item,
      ephemeralProfileId: item.agent,
      subagentId: scenario === 'mismatched metadata' ? '' : item.id,
    };
    let checks = 0;
    let hints = 0;
    const submissions: unknown[] = [];
    const tool = subagentTools({
      parentProfile: () => parent,
      profiles: new Map(),
      setup,
      coreExtensionName: 'test',
      onRegistryHint: () => {
        hints += 1;
      },
      ...(scenario === 'missing checker'
        ? {}
        : {
            currentPeer: (candidate) => {
              checks += 1;
              expect(candidate).toBe(meta as never);
              expect(item).toEqual(original);
              if (scenario === 'revoked peer') throw new Error('revoked');
              return notPeer || scenario === 'null peer' ? null : INVESTIGATOR;
            },
          }),
    }).find(({ name }) => name === 'subagent_message')!;
    const api = {
      now: () => 2,
      snapshot: () => ({ items: { [item.id]: item } }),
      commit: (fn: (tx: unknown) => unknown) =>
        fn({
          task: () => ({ state: { status: 'sleeping' } }),
          doc: (definition: unknown, id?: string) => {
            if (definition === LiveDoc)
              return steer ? { run: { inputs: ['first'] } } : {};
            if (definition !== SubagentMetaDoc)
              return { items: { [item.id]: item } };
            expect(id).toBe(item.conversationId);
            return meta;
          },
        }),
      conversation: () => ({
        admit: (tx: unknown, submission: unknown) => {
          expect(tx).toBeDefined();
          submissions.push(submission);
          return 'submission';
        },
      }),
    };
    const result = await tool.execute(
      {
        id: item.id,
        message: 'Continue',
        steer,
        wait,
        ...(steer
          ? {
              steer_run: 1,
              steer_created_at: new Date(item.createdAt).toISOString(),
            }
          : {}),
      },
      api as never,
      BACKGROUND_CONTEXT,
    );
    if (scenario === 'authorized peer' || notPeer) {
      expect(checks).toBe(notPeer ? 0 : 1);
      expect(hints).toBe(1);
      expect(submissions).toEqual([
        steer
          ? {
              type: 'write',
              entry: {
                kind: 'mate.subagent.steer',
                data: 'Continue',
                model: [{ role: 'user', content: 'Continue', timestamp: 2 }],
              },
            }
          : {
              type: 'input',
              content: 'Continue',
              whenBusy: 'reject',
              notify: { taskId: 'reporter', key: 'run-2' },
            },
      ]);
      expect(item).toMatchObject({
        status: 'running',
        activeSubmissionId: steer ? 'first' : 'submission',
        reporterRunSeq: steer ? 1 : 2,
      });
    } else {
      expect(result).toMatchObject({ isError: true });
      expect(checks).toBe(
        ['revoked peer', 'null peer'].includes(scenario) ? 1 : 0,
      );
      expect(item).toEqual(original);
      expect(hints).toBe(0);
      expect(submissions).toEqual([]);
    }
  },
);

test('web turn context reflects the root model input without private text', async () => {
  let records = 0;
  const { brain, store, calls } = createTestBrain({
    repoRoot: makeGitRepo(),
    recordMemory: async () => {
      records++;
    },
    personal: (id) => (id === ASKER.asker ? 'operator' : undefined),
    handler: () => fauxAssistantMessage('Ready'),
  });
  const row = await store.open(nextRef(), 'operator', ASKER.asker);
  const session = await brain.open(row);
  const sink = new Recorder();
  try {
    await brain.prompt(session, 'Inspect', sink, {
      ...DIRECT_OWNER,
      requester: 'Private speaker',
    });
    expect(calls[0]?.systemPrompt).toContain('user memory for u1');
    expect(records).toBe(1);
    const inspector = sink.cards.reverse().find((card) => card.id === 'context')
      ?.context?.inspector;
    expect(inspector).toMatchObject({
      agentMemory: false,
      delegation: true,
      tools: calls[0]!.toolNames.length,
    });
    expect(JSON.stringify(inspector)).not.toContain('Private speaker');
    expect(JSON.stringify(inspector)).not.toContain('u1');
    const card = sink.cards.find((c) => c.id === 'context')!;
    expect(liveTool(card, ASKER.asker)).toMatchObject({
      snapshotDetails: { memory: 'included' },
    });
    expect(liveTool(card, 'other')).toBe(card);
    expect(JSON.stringify(card)).not.toContain('snapshotDetails');
  } finally {
    await brain.releaseHarness(row.ref);
  }
});

test('personal chat rebases tools on the current owner grant and refuses unknown or different speakers', async () => {
  let assigned = 'operator';
  const { brain, store, calls, profiles } = createTestBrain({
    repoRoot: makeGitRepo(),
    handler: () => fauxAssistantMessage('Ready'),
    personal: (id) =>
      id === ASKER.asker ? assigned : id === 'other' ? 'operator' : undefined,
  });
  const row = await store.open(nextRef(), 'operator', ASKER.asker);
  const session = await brain.open(row);
  try {
    await brain.prompt(session, 'First', new Recorder(), DIRECT_OWNER);
    expect(calls.at(-1)?.toolNames).toContain('rex_run');
    assigned = 'investigator';
    const peer = profiles.get(assigned)!;
    profiles.set(assigned, {
      ...peer,
      profile: {
        ...peer.profile,
        tools: { ...peer.profile.tools, base: ['read'] },
      },
    });
    const sink = new Recorder();
    await brain.prompt(session, 'After reassignment', sink, DIRECT_OWNER);
    const card = sink.cards.find((c) => c.id === 'context')!;
    expect(liveTool(card, ASKER.asker)).toMatchObject({
      snapshotDetails: {
        outsideBaseList: ['write', 'edit', 'bash'],
      },
    });
    expect(calls.at(-1)?.toolNames).not.toContain('rex_run');
    expect(calls.at(-1)?.systemPrompt).toContain('user memory for u1');
    for (const asker of ['other', 'unknown']) {
      await expect(
        brain.prompt(session, 'Denied', new Recorder(), {
          ...DIRECT_OWNER,
          asker,
        }),
      ).rejects.toThrow('Personal chat can run only for its owner');
    }
    assigned = 'retired';
    await expect(
      brain.prompt(session, 'Denied', new Recorder(), DIRECT_OWNER),
    ).rejects.toThrow('Chat permissions are unavailable');
    expect(calls).toHaveLength(2);
  } finally {
    await brain.releaseHarness(row.ref);
  }
});

function launchWorker(notify = false) {
  return fauxAssistantMessage(
    fauxToolCall('subagent_spawn', {
      role: 'researcher',
      prompt: 'Inspect the project',
      notify_on_done: notify,
    }),
    { stopReason: 'toolUse' },
  );
}

async function waitForWorker(
  read: () => Promise<SubagentStreamView[]>,
  status: SubagentStreamView['status'],
) {
  for (let i = 0; i < 100; i++) {
    const [view] = await read();
    if (view?.status === status) return view;
    await Bun.sleep(10);
  }
  throw Error(`Worker did not reach ${status}`);
}

test('failed run preserves unsent messages privately across reopening and retries without replaying them', async () => {
  const started = Promise.withResolvers<void>();
  const proceed = Promise.withResolvers<void>();
  const streams: SubagentStreamView[] = [];
  const inputs: string[][] = [];
  let launched = false;
  const { brain, store } = createTestBrain({
    repoRoot: makeGitRepo(),
    onSubagent: (_, view) => streams.push(view),
    handler: async (call) => {
      if (isRootCall(call)) {
        if (launched) return fauxAssistantMessage('Launched');
        launched = true;
        return launchWorker(true);
      }
      inputs.push(call.userTexts);
      if (inputs.length > 1) return fauxAssistantMessage('Recovered');
      started.resolve();
      await proceed.promise;
      return fauxAssistantMessage([], {
        stopReason: 'error',
        errorMessage: 'invalid input',
      });
    },
  });
  const row = await store.open(nextRef(), 'operator');
  const session = await brain.open(row);
  try {
    const turn = brain.prompt(session, 'Launch', new Recorder(), ASKER);
    await started.promise;
    const worker = await waitForWorker(
      () => brain.listSubagents(row),
      'running',
    );
    expect(
      await brain.messageSubagent(row, worker.id, 'Private follow-up'),
    ).toBe(true);
    expect(
      await brain.messageSubagent(
        row,
        worker.id,
        'Private steer',
        true,
        undefined,
        undefined,
        worker.run,
        worker.createdAt,
      ),
    ).toBe(true);
    expect(
      await brain.messageSubagent(row, worker.id, 'Another follow-up'),
    ).toBe(true);
    proceed.resolve();
    await turn;
    const failed = await waitForWorker(
      () => brain.listSubagents(row),
      'failed',
    );
    expect(failed.retryRun).toBe(1);
    expect(failed.pendingReview).toBeUndefined();
    expect(
      await brain.listSubagents({ ...row, sessionId: 'stale' }, true),
    ).toEqual([]);
    expect(
      await brain.subagentTranscript(
        { ...row, sessionId: 'stale' },
        worker.id,
        true,
      ),
    ).toBeNull();
    expect(streams.every((view) => !view.pendingReview)).toBe(true);
    expect(inputs).toHaveLength(1);
    await brain.releaseHarness(row.ref);
    await brain.open(row);
    const detail = await brain.subagentTranscript(row, worker.id, true);
    expect(detail?.subagent.pendingReview).toEqual([
      'Private follow-up',
      'Private steer',
      'Another follow-up',
    ]);
    expect(
      (await brain.subagentTranscript(row, worker.id))?.subagent.pendingReview,
    ).toBeUndefined();
    expect(
      await brain.messageSubagent(
        row,
        worker.id,
        'Fresh only',
        false,
        failed.retryRun,
        worker.createdAt,
      ),
    ).toBe(true);
    const recovered = await waitForWorker(
      () => brain.listSubagents(row, true),
      'idle',
    );
    expect(recovered.run).toBe(2);
    expect(recovered.pendingReview).toEqual(detail?.subagent.pendingReview);
    await brain.releaseHarness(row.ref);
    await brain.open(row);
    expect(
      await brain.messageSubagent(
        row,
        worker.id,
        'Duplicate',
        false,
        failed.retryRun,
        worker.createdAt,
      ),
    ).toBe(false);
    expect(
      (await brain.subagentTranscript(row, worker.id, true))?.subagent,
    ).toMatchObject({
      run: 2,
      status: 'idle',
      pendingReview: detail?.subagent.pendingReview,
    });
    expect(inputs).toHaveLength(2);
    expect(inputs[1]).toEqual(['Inspect the project', 'Fresh only']);
  } finally {
    proceed.resolve();
    await brain.releaseHarness(row.ref);
  }
});

test('coordinator explicitly retries exactly one failed run per assignment across restart; human retains authority', async () => {
  let worker: SubagentStreamView | undefined;
  let action: 'launch' | 'implicit' | 'stale' | 'retry' | undefined = 'launch';
  const results: { isError: boolean; text: string }[] = [];
  let attempts = 0;
  const { brain, store } = createTestBrain({
    repoRoot: makeGitRepo(),
    handler: (call) => {
      if (!isRootCall(call)) {
        attempts++;
        return attempts === 3
          ? fauxAssistantMessage('Success')
          : fauxAssistantMessage([], {
              stopReason: 'error',
              errorMessage: 'invalid input',
            });
      }
      const requested = action;
      action = undefined;
      if (requested === 'launch') return launchWorker();
      if (requested && worker)
        return fauxAssistantMessage(
          fauxToolCall('subagent_message', {
            id: worker.id,
            message: 'Recover from failure',
            wait: true,
            ...(requested === 'implicit'
              ? {}
              : {
                  retry_run: requested === 'stale' ? 9 : worker.retryRun,
                  retry_created_at: worker.createdAt,
                }),
          }),
          { stopReason: 'toolUse' },
        );
      const result = call.toolResults.at(-1);
      if (result?.name === 'subagent_message') results.push(result);
      return fauxAssistantMessage('Finished');
    },
  });
  const row = await store.open(nextRef(), 'operator');
  let session = await brain.open(row);
  try {
    await brain.prompt(session, 'Launch', new Recorder(), ASKER);
    worker = await waitForWorker(() => brain.listSubagents(row), 'failed');
    for (const request of ['implicit', 'stale', 'retry'] as const) {
      action = request;
      await brain.prompt(session, request, new Recorder(), ASKER);
      expect(results.at(-1)?.isError).toBe(true);
      expect(attempts).toBe(request === 'retry' ? 2 : 1);
    }
    await brain.releaseHarness(row.ref);
    session = await brain.open(row);
    worker = await waitForWorker(() => brain.listSubagents(row), 'failed');
    expect(worker.retryRun).toBe(2);
    action = 'retry';
    await brain.prompt(session, 'Again', new Recorder(), ASKER);
    expect(results.at(-1)?.text).toContain('human must decide');
    expect(attempts).toBe(2);
    expect(
      await brain.messageSubagent(
        row,
        worker.id,
        'Human retry',
        false,
        worker.retryRun,
        worker.createdAt,
      ),
    ).toBe(true);
    await waitForWorker(() => brain.listSubagents(row), 'idle');
    expect(attempts).toBe(3);
  } finally {
    await brain.releaseHarness(row.ref);
  }
});

for (const boundary of ['tool', 'answer'])
  test(`steer targets one live run at the ${boundary} boundary, records activity and never starts another turn`, async () => {
    const started = Promise.withResolvers<void>();
    const proceed = Promise.withResolvers<void>();
    let launched = false;
    let childCalls = 0;
    const { brain, store, calls } = createTestBrain({
      repoRoot: makeGitRepo(),
      handler: async (call) => {
        if (isRootCall(call)) {
          if (launched) return fauxAssistantMessage('Launched');
          launched = true;
          return launchWorker();
        }
        if (++childCalls > 1) return fauxAssistantMessage('Read complete');
        started.resolve();
        await proceed.promise;
        return boundary === 'tool'
          ? fauxAssistantMessage(fauxToolCall('read', { path: 'README.md' }), {
              stopReason: 'toolUse',
            })
          : fauxAssistantMessage('Done');
      },
    });
    const row = await store.open(nextRef(), 'operator');
    const session = await brain.open(row);
    try {
      const turn = brain.prompt(session, 'Launch', new Recorder(), ASKER);
      await started.promise;
      await turn;
      const worker = await waitForWorker(
        () => brain.listSubagents(row),
        'running',
      );
      const steer = (run?: number, at?: string) =>
        brain.messageSubagent(
          row,
          worker.id,
          'Check that file',
          true,
          undefined,
          undefined,
          run,
          at,
        );
      expect(await steer()).toBe(false);
      expect(await steer(2, worker.createdAt)).toBe(false);
      expect(await steer(1, 'old')).toBe(false);
      expect(await steer(worker.run, worker.createdAt)).toBe(true);
      proceed.resolve();
      const after = await waitForWorker(() => brain.listSubagents(row), 'idle');
      expect(after.run).toBe(worker.run);
      expect(after.lastIntervention).toContain('Steer');
      expect(await steer(worker.run, worker.createdAt)).toBe(false);
      expect(childCalls).toBe(boundary === 'tool' ? 2 : 1);
      if (boundary === 'tool')
        expect(
          calls.filter((call) => !isRootCall(call)).at(-1)?.userTexts,
        ).toContain('Check that file');
      expect(calls.filter(isRootCall)).toHaveLength(2);
      await brain.prompt(session, 'Status', new Recorder(), ASKER);
      const awareness = calls.filter(isRootCall).at(-1)?.systemPrompt;
      expect(awareness).toContain('Steer');
      expect(awareness).not.toContain('Check that file');
    } finally {
      proceed.resolve();
      await brain.releaseHarness(row.ref);
    }
  });

test('stop closes both admission paths before abort and only signals or releases after confirmed idle', async () => {
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const idle = Promise.withResolvers<void>();
  const worker = {
    id: 'worker',
    mode: 'background',
    isolation: 'ephemeral-sandbox',
    status: 'running',
    conversationId: 'child',
    reporterTaskId: 'reporter',
    anchorTaskId: 'anchor',
    activeSubmissionId: 'first',
    reporterRunSeq: 1,
    createdAt: 1,
  };
  const registry = {
    items: { worker },
    waiters: { key: { taskId: 'wait', key: 'key', targetIds: ['worker'] } },
  };
  const events: string[] = [];
  const tx = {
    doc: (doc: unknown) =>
      doc === SubagentRegistryDoc ? registry : { items: [] },
    appendEntry: () => events.push('activity'),
    signal: (id: string) => events.push(id),
  };
  const host = {
    snapshot: () => structuredClone(registry),
    commit: async (fn: (tx: unknown) => unknown) => fn(tx),
    conversation: async () => ({
      async abort() {
        events.push('abort');
        throw Error('delivery uncertain');
      },
      async waitForIdle() {
        await idle.promise;
      },
      async admit() {
        events.push('admit');
      },
    }),
  };
  const stalled = {
    ...host,
    conversation: async () => {
      entered.resolve();
      await resume.promise;
      return host.conversation();
    },
  };
  const caller = {
    actor: 'human' as const,
    now: () => 2,
    release: async () => {
      events.push('release');
    },
  };
  const message = {
    ...caller,
    id: worker.id,
    text: 'Do not launch',
    parentId: 'operator',
  };
  const follow = admitMessage(
    stalled as never,
    { ...message, actor: 'coordinator' },
    BACKGROUND_CONTEXT,
  );
  await entered.promise;
  const marked = await stopAssignment(
    host as never,
    worker.id,
    caller,
    BACKGROUND_CONTEXT,
  );
  expect(marked).toMatchObject({
    status: 'running',
    stopping: true,
    activeSubmissionId: 'first',
  });
  expect(marked?.finishedAt).toBeUndefined();
  const confirming = confirmWhenIdle(
    host as never,
    marked!,
    caller,
    BACKGROUND_CONTEXT,
  );
  resume.resolve();
  expect((await follow).ok).toBe(false);
  expect(
    (await admitMessage(host as never, message, BACKGROUND_CONTEXT)).ok,
  ).toBe(false);
  expect(events).toEqual(['activity', 'abort']);
  idle.resolve();
  expect((await confirming)?.status).toBe('aborted');
  expect(
    (await confirmWhenIdle(host as never, marked!, caller, BACKGROUND_CONTEXT))
      ?.status,
  ).toBe('aborted');
  expect(events).toEqual([
    'activity',
    'abort',
    'anchor',
    'reporter',
    'wait',
    'release',
  ]);
  expect(
    (await admitMessage(host as never, message, BACKGROUND_CONTEXT)).ok,
  ).toBe(false);
});

test('stop withdraws already queued follow-ups without launching them or waking the parent', async () => {
  const started = Promise.withResolvers<void>();
  let launched = false;
  let childCalls = 0;
  const { brain, store, calls } = createTestBrain({
    repoRoot: makeGitRepo(),
    handler: async (call, _ctx, options) => {
      if (isRootCall(call)) {
        if (launched) return fauxAssistantMessage('Launched');
        launched = true;
        return launchWorker(true);
      }
      childCalls++;
      started.resolve();
      await new Promise<void>((resolve) =>
        options?.signal?.addEventListener('abort', () => resolve(), {
          once: true,
        }),
      );
      return fauxAssistantMessage('Interrupted', { stopReason: 'aborted' });
    },
  });
  const row = await store.open(nextRef(), 'operator');
  const session = await brain.open(row);
  try {
    const turn = brain.prompt(session, 'Launch', new Recorder(), ASKER);
    await started.promise;
    const worker = await waitForWorker(
      () => brain.listSubagents(row),
      'running',
    );
    expect(
      await brain.messageSubagent(row, worker.id, 'Queued instruction'),
    ).toBe(true);
    const [stop, follow] = await Promise.all([
      brain.stopSubagent(row, worker.id),
      brain.messageSubagent(row, worker.id, 'Concurrent instruction'),
    ]);
    expect(stop).toBe(true);
    expect(follow).toBe(false);
    await turn;
    const after = await waitForWorker(
      () => brain.listSubagents(row),
      'aborted',
    );
    expect(after.toolGate).toBeUndefined();
    expect(after.retryRun).toBeUndefined();
    expect(childCalls).toBe(1);
    expect(calls.filter(isRootCall)).toHaveLength(2);
  } finally {
    await brain.cancel(session);
    await brain.releaseHarness(row.ref);
  }
});

test('successful queued follow-ups advance runs in order and do not reuse an earlier handoff', async () => {
  const started = Promise.withResolvers<void>();
  const proceed = Promise.withResolvers<void>();
  let launched = false;
  const inputs: string[] = [];
  const { brain, store } = createTestBrain({
    repoRoot: makeGitRepo(),
    handler: async (call) => {
      if (isRootCall(call)) {
        if (launched) return fauxAssistantMessage('Launched');
        launched = true;
        return launchWorker(true);
      }
      inputs.push(call.userTexts.at(-1)!);
      if (inputs.length > 1)
        return fauxAssistantMessage(`Answered ${inputs.at(-1)}`);
      started.resolve();
      await proceed.promise;
      return fauxAssistantMessage(
        fauxToolCall('report_handoff', { summary: 'Initial handoff' }),
        { stopReason: 'toolUse' },
      );
    },
  });
  const row = await store.open(nextRef(), 'operator');
  const session = await brain.open(row);
  try {
    const turn = brain.prompt(session, 'Launch', new Recorder(), ASKER);
    await started.promise;
    const worker = await waitForWorker(
      () => brain.listSubagents(row),
      'running',
    );
    expect(await brain.messageSubagent(row, worker.id, 'First')).toBe(true);
    expect(await brain.messageSubagent(row, worker.id, 'Second')).toBe(true);
    expect((await brain.listSubagents(row))[0]?.run).toBe(1);
    proceed.resolve();
    await turn;
    const after = await waitForWorker(() => brain.listSubagents(row), 'idle');
    expect(after.run).toBe(3);
    expect(after.handoff?.summary).toBe('Answered Second');
    expect(inputs).toEqual(['Inspect the project', 'First', 'Second']);
  } finally {
    proceed.resolve();
    await brain.cancel(session);
    await brain.releaseHarness(row.ref);
  }
});

test('Stop entire Turn still reaches background work after the Coordinator answers', async () => {
  const started = Promise.withResolvers<void>();
  let launched = false;
  const { brain, store } = createTestBrain({
    repoRoot: makeGitRepo(),
    handler: async (call, _context, options) => {
      if (isRootCall(call)) {
        if (launched) return fauxAssistantMessage('Launched');
        launched = true;
        return launchWorker(false);
      }
      started.resolve();
      await new Promise<void>((resolve) =>
        options?.signal?.addEventListener('abort', () => resolve(), {
          once: true,
        }),
      );
      return fauxAssistantMessage('Interrupted', { stopReason: 'aborted' });
    },
  });
  const row = await store.open(nextRef(), 'operator');
  const session = await brain.open(row);
  try {
    const result = await brain.prompt(session, 'Launch', new Recorder(), ASKER);
    expect(result.stopReason).toBe('end_turn');
    await started.promise;
    const rowView = await waitForWorker(
      () => brain.listSubagents(row),
      'running',
    );
    expect(await brain.cancel(session)).toBe(true);
    expect(
      (await waitForWorker(() => brain.listSubagents(row), 'aborted')).id,
    ).toBe(rowView.id);
    expect(await brain.messageSubagent(row, rowView.id, 'Should not run')).toBe(
      false,
    );
  } finally {
    await brain.releaseHarness(row.ref);
  }
});

test('a Team role cannot inherit different Coordinator permissions on a later follow-up', async () => {
  let launched = false;
  const { brain, profiles, store } = createTestBrain({
    repoRoot: makeGitRepo(),
    handler: async (call) => {
      if (!isRootCall(call)) return fauxAssistantMessage('Complete');
      if (launched) return fauxAssistantMessage('Finished');
      launched = true;
      return launchWorker(false);
    },
  });
  const targets = new ChatTargets();
  const publish = (coordinator: string) => {
    targets.sync(PROFILES, [
      {
        id: 'ops',
        name: 'Ops',
        description: '',
        coordinator,
        members: [],
        delegationFlow: '',
      },
    ]);
    const profile = targets.profiles.get('team_ops')!;
    profiles.set('team_ops', {
      ...profiles.get(coordinator)!,
      profile,
      prompts: source.forProfile(profile),
    });
  };
  publish('operator');
  const row = await store.open(nextRef(), 'team_ops');
  const session = await brain.open(row);
  try {
    expect(
      (await brain.prompt(session, 'Start', new Recorder(), ASKER)).stopReason,
    ).toBe('end_turn');
    const worker = await waitForWorker(() => brain.listSubagents(row), 'idle');
    expect(await brain.messageSubagent(row, worker.id, 'Allowed')).toBe(true);
    await waitForWorker(() => brain.listSubagents(row), 'idle');
    publish('investigator');
    expect(await brain.messageSubagent(row, worker.id, 'Should not run')).toBe(
      false,
    );
  } finally {
    await brain.releaseHarness(row.ref);
  }
});

test('an aborted submission without an explicit stop withdraws queued work', async () => {
  const worker = {
    status: 'running',
    mode: 'background',
    messageRun: 1,
    queuedSubmissions: ['next'],
    pendingReview: ['earlier'],
  };
  const inbox = {
    items: [{ mode: 'input', id: 'next', content: 'never send' }],
  };
  const settlements: unknown[] = [];
  const tx = {
    doc: () => inbox,
    settleSubmission: (...args: unknown[]) => settlements.push(args),
  };
  await settleBackground(
    tx as never,
    { waiters: {} } as never,
    worker as never,
    { status: 'aborted', turns: 1, toolCount: 0, costUsd: 0 },
    2,
  );
  expect(inbox.items).toEqual([]);
  expect(settlements).toEqual([
    ['next', { status: 'unanswered', reason: 'aborted' }],
  ]);
  expect(worker).toMatchObject({
    status: 'aborted',
    pendingReview: ['earlier'],
  });
});

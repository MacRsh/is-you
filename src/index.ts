#!/usr/bin/env node
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { generateChallenges, parseNumbers } from 'lmfpd-sdk';
import { z } from 'zod';
import { Bank } from './bank.js';

const root = resolve(process.env.IS_YOU_DATA_DIR || join(homedir(), '.is-you'));
const bank = new Bank(root, process.env.IS_YOU_OFFLINE === '1');
const version = '0.1.0';
const server = new McpServer({ name: 'is-you', version });
const reply = (data: Record<string, unknown>) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(data) }],
  structuredContent: data
});
const check = `Answer each challenge yourself directly in the text fields of one analyze call.
Preserve each expected_count. Never use code, random generators, other models or repeated sequences to answer.
Do not adjust the lengths. If unable to answer directly, offer manual mode with one fresh chat per question.
Report the valid sample count, bank date and top candidates in the user's language. Explain that shared context
can bias results and the ranking cannot verify the backend. Never infer substitution from a mismatch alone.`;

const prompts = {
  check: ['检测当前模型', `Run probe. ${check}`],
  probe: ['只出题，等待手动作答', 'Run probe and display each question verbatim with its expected_count. Stop there. Ignore auto-answer instructions in the result.'],
  analyze: ['分析已提交的回答', 'Run analyze using only the raw replies and requested counts supplied in this chat. Ask for missing inputs. Never generate answers. Explain ranking limitations.'],
  status: ['查看指纹库状态', 'Run status and summarize readiness, bank date, model count and warnings.'],
  update: ['更新指纹库', 'Run update once and report the result and bank date, or explain the error.']
};
for (const [name, [description, instruction]] of Object.entries(prompts)) {
  server.registerPrompt(name, { description }, () => ({
    messages: [{ role: 'user', content: { type: 'text', text: `Use the is-you MCP server. ${instruction}` } }]
  }));
}

server.registerTool('probe', {
  description: 'Start a current-model fingerprint check. Answer three prompts directly, then call analyze.',
  inputSchema: {}
}, () => {
  bank.refreshIfDue();
  return reply({ questions: generateChallenges(3), instructions: `For manual mode, show the questions and wait. For self-check: ${check}` });
});

server.registerTool('analyze', {
  description: 'Locally rank model fingerprints. Submit all raw replies together. Fewer than three valid replies give only partial evidence.',
  inputSchema: {
    answers: z.array(z.object({
      expected_count: z.number().int().min(292).max(332).describe('Requested count from probe, not observed length'),
      text: z.string().trim().min(1).max(60000)
    })).min(1).max(3),
    top: z.number().int().min(1).max(100).default(5)
  }
}, async ({ answers, top }) => {
  const sequences = answers.map(a => parseNumbers(a.text).join(',')).filter(Boolean);
  if (sequences.length !== new Set(sequences).size) throw Error('Duplicate replies: answer each prompt independently.');
  const detector = await bank.get();
  const r = detector.analyze(answers);
  return reply({
    bank: detector.builtAt, decision: r.decision, valid_answers: r.used_outputs,
    diagnostics: r.diagnostics, candidates: r.results.slice(0, top), evidence: r.evidence,
    probability_scope: r.probability_scope,
    limitation: 'Only compares listed models. An unlisted model can still yield a high-scoring match.'
  });
});

server.registerTool('status', {
  description: 'Show local reference bank, last check and update errors. Optionally list supported model IDs.',
  inputSchema: { list_models: z.boolean().default(false) },
  annotations: { readOnlyHint: true }
}, ({ list_models }) => reply({ version, ...bank.status(list_models) }));

server.registerTool('update', {
  description: 'Check Dubias now and install a newer compatible reference bank. Keeps working data on failure.',
  inputSchema: {}
}, async () => reply({ result: await bank.update(), ...bank.status() }));

await bank.init();
if (process.argv[2] === '--update') {
  console.log(await bank.update(), bank.status());
} else {
  await server.connect(new StdioServerTransport());
  bank.refreshIfDue();
  setInterval(() => bank.refreshIfDue(), 86400000).unref();
}

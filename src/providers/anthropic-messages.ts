// The conversation as the Messages API is sent it. The API is stateless and checks each sealed thought against all before
// it, so the same history always maps to the same bytes.
import type Anthropic from '@anthropic-ai/sdk';
import { foundIn, waiting } from './search.js';
import type { ChatMessage, Image, Pdf, ReplayBlock } from './types.js';

type Beta = Anthropic.Beta.BetaContentBlockParam;
type MessageParam = Anthropic.Beta.BetaMessageParam;
type ToolResult = Anthropic.Beta.BetaToolResultBlockParam;
type Answer = Extract<ChatMessage, { role: 'assistant' }>;

/** A user turn's content: the text alone, or the pictures (T6) before it as blocks. */
export const userBlocks = (text: string, images: readonly Image[]): string | Anthropic.Messages.ContentBlockParam[] =>
  images.length === 0 ? text : [...images.map((i): Anthropic.Messages.ImageBlockParam => ({ type: 'image', source: { type: 'base64', media_type: i.mediaType, data: i.data } })), { type: 'text', text }];

type Told = Anthropic.Beta.BetaTextBlockParam | Anthropic.Beta.BetaImageBlockParam | Anthropic.Beta.BetaRequestDocumentBlock;
const pictureOf = (i: Image): Told => ({ type: 'image', source: { type: 'base64', media_type: i.mediaType, data: i.data } });
/** A PDF goes before its words, as the vendor asks. */
const pdfOf = (pdf: Pdf): Told => ({ type: 'document', title: pdf.name, source: { type: 'base64', media_type: 'application/pdf', data: pdf.data } });
const toldIn = (m: Extract<ChatMessage, { role: 'user' }>): Told[] => [...(m.pdf === undefined ? [] : [pdfOf(m.pdf)]), ...(m.images ?? []).map(pictureOf), { type: 'text', text: m.content }];

/** An answer this path kept no copy of — one from before it kept them, or one the front's turn let go — from its
 *  words and its calls. Every answer it streams goes back as it came instead (`ReplayBlock`). */
const rebuilt = (m: Answer): Beta[] => [
  ...(m.content === '' ? [] : [{ type: 'text' as const, text: m.content }]),
  ...m.toolCalls.map((c) => ({ type: 'tool_use' as const, id: c.id, name: c.name, input: c.input })),
];

/** A block this path streamed, back in the API's own type: the search and citation blocks are kept as they came. */
const asSent = (b: Exclude<ReplayBlock, { type: 'reasoning' }>): Beta => b as Beta;
/** A replay this vendor wrote, less the searches `lost`; another vendor's answer is rebuilt from its words and calls. */
const contentOf = (m: Answer, lost: ReadonlySet<string>): Beta[] => {
  const own = m.replay?.flatMap((b) => (b.type === 'reasoning' ? [] : [b]));
  if (own === undefined || own.length !== m.replay?.length) return rebuilt(m);
  return own.filter((b) => b.type !== 'server_tool_use' || !lost.has(b.id)).map(asSent);
};

/** What each answer's unfinished searches come to. A search asked for beside calls of ours, or in an answer its vendor
 *  paused, runs with the next request, which may hold nothing but what it waits for. `open`: the answers one of those
 *  still waits on, or waited on. `lost`: a search nothing ran, its turn cut off: sent back, it would be refused for good. */
const searchesIn = (messages: readonly ChatMessage[]): { readonly open: ReadonlySet<number>; readonly lost: ReadonlySet<string> } => {
  const open = new Set<number>(), lost = new Set<string>();
  const found = new Set(messages.flatMap((m) => (m.role === 'assistant' ? foundIn(m.replay ?? []) : [])));
  const last = messages.findLastIndex((m) => m.role === 'assistant');
  messages.forEach((m, i) => {
    const asked = m.role === 'assistant' ? waiting(m.replay ?? []) : [];
    const next = messages[i + 1], goesOn = i === last && (next === undefined || next.role === 'tool');
    for (const id of asked) if (goesOn || found.has(id)) open.add(i); else lost.add(id);
  });
  return { open, lost };
};

/** What was said beside the results of calls, held in the last result that went well: where a search waits, a block after
 *  the results ends the answer it belongs to, and the API refuses the request. */
const heldIn = (results: readonly Beta[], told: readonly Told[]): void => {
  const all = results.flatMap((b): ToolResult[] => (b.type === 'tool_result' ? [b] : []));
  const at = all.findLast((b) => b.is_error !== true) ?? all.at(-1);
  if (at === undefined) return;
  at.content = [...(typeof at.content === 'string' ? [{ type: 'text' as const, text: at.content }] : at.content ?? []), ...told];
};

const resultOf = (m: Extract<ChatMessage, { role: 'tool' }>): ToolResult => ({ type: 'tool_result', tool_use_id: m.callId, content: m.output, is_error: m.isError });
const saidBy = (m: Extract<ChatMessage, { role: 'user' }>): MessageParam => ({ role: 'user', content: m.pdf === undefined ? userBlocks(m.content, m.images ?? []) : toldIn(m) });
/** The blocks of the message a tool's result joins, or null where it begins one. */
const resultsAt = (last: MessageParam | undefined): Beta[] | null => (last?.role === 'user' && Array.isArray(last.content) ? last.content : null);

/** Consecutive tool results must share one user message, or the model stops calling tools in parallel. */
export const toMessages = (messages: readonly ChatMessage[]): MessageParam[] => {
  const out: MessageParam[] = [], { open, lost } = searchesIn(messages);
  let waits = false;
  messages.forEach((m, i) => {
    const results = resultsAt(out.at(-1));
    if (m.role === 'assistant') {
      const content = contentOf(m, lost);
      waits = open.has(i);
      if (content.length > 0) out.push({ role: 'assistant', content });
    } else if (m.role === 'tool') {
      if (results === null) out.push({ role: 'user', content: [resultOf(m)] });
      else results.push(resultOf(m));
    } else if (waits && results !== null) heldIn(results, toldIn(m));
    else out.push(saidBy(m));
  });
  return out;
};

/** Whether a request goes on with an answer rather than beginning another: an answer sent back alone, or only its calls'
 *  results after it. The API counts a turn's searches over such requests itself. */
export const goesOn = (sent: readonly MessageParam[]): boolean => {
  const last = sent.at(-1);
  return last?.role === 'assistant' || (Array.isArray(last?.content) && last.content.every((b) => b.type === 'tool_result'));
};

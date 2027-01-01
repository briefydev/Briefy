// The Slack door's pure half (plan step 2c): Slack's envelopes read, a card drawn with its buttons, the app's manifest.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { inboundAnswer } from './outbound.js';
import { answeredOf, heardOf, MANIFEST_URL, messageOf } from './slack-door.js';

const dm = (event: Record<string, unknown>): string => JSON.stringify({ type: 'events_api', envelope_id: 'e1', payload: { event: { type: 'message', channel_type: 'im', channel: 'D1', user: 'U1', text: 'what is running', ...event } } });

describe('what Slack\'s socket says', () => {
  it('reads a hello, a disconnect, a direct message, and a pressed button', () => {
    expect(heardOf(JSON.stringify({ type: 'hello', num_connections: 1 }))).toEqual({ kind: 'hello' });
    expect(heardOf(JSON.stringify({ type: 'disconnect', reason: 'refresh_requested' }))).toEqual({ kind: 'gone', reason: 'refresh_requested' });
    expect(heardOf(dm({}))).toEqual({ kind: 'line', id: 'e1', user: 'U1', channel: 'D1', text: 'what is running' });
    const press = { type: 'interactive', envelope_id: 'e2', payload: { type: 'block_actions', user: { id: 'U1' }, channel: { id: 'D1' }, message: { ts: '17.1', text: 'git push?' }, actions: [{ value: 'q3|allow' }] } };
    expect(heardOf(JSON.stringify(press))).toEqual({ kind: 'press', id: 'e2', user: 'U1', channel: 'D1', ts: '17.1', text: 'git push?', value: 'q3|allow' });
  });

  it('acknowledges but never acts on the app\'s own words, an edit, or anything else', () => {
    expect(heardOf(dm({ bot_id: 'B1' }))).toEqual({ kind: 'other', id: 'e1' });
    expect(heardOf(dm({ subtype: 'file_share', files: [{ id: 'F1' }] }))).toEqual({ kind: 'file', id: 'e1', user: 'U1' });
    expect(heardOf(dm({ subtype: 'file_share', bot_id: 'B1' }))).toEqual({ kind: 'other', id: 'e1' });
    expect(heardOf(dm({ subtype: 'message_changed' }))).toEqual({ kind: 'other', id: 'e1' });
    expect(heardOf(JSON.stringify({ type: 'slash_commands', envelope_id: 'e3', payload: {} }))).toEqual({ kind: 'other', id: 'e3' });
    expect(heardOf('not json')).toEqual({ kind: 'other', id: null });
  });
});

describe('what Briefy says in Slack', () => {
  // In Slack's markup a command's stars can vanish, and the card would show another command than the one that runs.
  it('draws a card as plain text, with its answers as buttons that carry the card back, and escapes Slack\'s markup in its notice', () => {
    const m = messageOf({ text: 'run: rm *.log *.tmp <@U1> & <main>?', options: ['allow', 'deny'], questionId: 'q3' });
    expect(m.text).toBe('run: rm *.log *.tmp &lt;@U1&gt; &amp; &lt;main&gt;?');
    expect(m.blocks).toEqual([
      { type: 'section', text: { type: 'plain_text', text: 'run: rm *.log *.tmp <@U1> & <main>?', emoji: false } },
      { type: 'actions', elements: [{ type: 'button', text: { type: 'plain_text', text: 'allow' }, action_id: 'answer-0', value: 'q3|allow' }, { type: 'button', text: { type: 'plain_text', text: 'deny' }, action_id: 'answer-1', value: 'q3|deny' }] },
    ]);
    // Every other message stays in Slack's markup, where an address is a link.
    expect(messageOf({ text: 'task #7 done: https://github.com/o/r/pull/7 <b>' })).toEqual({ text: 'task #7 done: https://github.com/o/r/pull/7 <b>', blocks: [{ type: 'section', text: { type: 'mrkdwn', text: 'task #7 done: https://github.com/o/r/pull/7 &lt;b&gt;' } }] });
    expect(answeredOf('git push?', 'allow').blocks).toEqual([{ type: 'section', text: { type: 'plain_text', text: 'git push?\n→ allow', emoji: false } }]);
  });

  it('shows an answered card as first written, from the text Slack sends back on the press', () => {
    const command = 'run: cat <in> && ls &lt;kept&gt;';
    const sent = messageOf({ text: command, options: ['allow'], questionId: 'q6' }).text;
    const heard = heardOf(JSON.stringify({ type: 'interactive', envelope_id: 'e6', payload: { type: 'block_actions', user: { id: 'U1' }, channel: { id: 'D1' }, message: { ts: '17.6', text: sent }, actions: [{ value: 'q6|allow' }] } }));
    const answered = answeredOf(heard.kind === 'press' ? heard.text : '', 'allow');
    expect(answered).toEqual({ text: 'run: cat &lt;in&gt; &amp;&amp; ls &amp;lt;kept&amp;gt;\n→ allow', blocks: [{ type: 'section', text: { type: 'plain_text', text: `${command}\n→ allow`, emoji: false } }] });
  });

  it('reads Yes and No on a card answered with a letter, whose press still sends the letter', () => {
    const buttons = z.object({ elements: z.array(z.object({ text: z.object({ text: z.string() }), value: z.string() })) }).parse(messageOf({ text: 'Carry on?', options: ['y', 'n'], questionId: 'q5' }).blocks.at(-1)).elements;
    expect(buttons.map((b) => [b.text.text, inboundAnswer(b.value)])).toEqual([['Yes', { questionId: 'q5', answer: 'y' }], ['No', { questionId: 'q5', answer: 'n' }]]);
    expect(answeredOf('Carry on?', 'y').text).toBe('Carry on?\n→ Yes');
  });

  it('hides a secret in the words, in the notice and on the card', () => {
    expect(messageOf({ text: `met ghp_${'a'.repeat(36)}` })).toEqual({ text: 'met [secret hidden]', blocks: [{ type: 'section', text: { type: 'mrkdwn', text: 'met [secret hidden]' } }] });
  });

  // A section takes 3000 characters: a longer card ended in "…" and its question with it.
  it('draws words longer than one section as several, nothing left out, the buttons after the last', () => {
    const text = `${'a line of the plan 😀\n'.repeat(400)}allow the push?`;
    const blocks = messageOf({ text, options: ['allow', 'deny'], questionId: 'q4' }).blocks;
    const sections = blocks.filter((b) => b['type'] === 'section').map((b) => z.object({ text: z.object({ text: z.string() }) }).parse(b).text.text);
    expect(sections.length).toBeGreaterThan(1);
    expect(sections.join('')).toBe(text);
    expect(sections.every((s) => s.length <= 2900)).toBe(true);
    expect(blocks.at(-1)?.['type']).toBe('actions');
    // Past the 50 blocks one message holds, the last section says how many parts are not there, and where they are.
    const most = messageOf({ text: 'x'.repeat(2900 * 60) }).blocks;
    expect(most).toHaveLength(50);
    expect(most.at(-1)).toEqual({ type: 'section', text: { type: 'mrkdwn', text: '[49 of 60 parts of this message shown; the whole of it is in Briefy]' } });
  });

  it('makes the app in one link: a bot that reads and writes its direct messages, on a socket, with buttons — nothing in any channel', () => {
    const manifest: unknown = JSON.parse(new URL(MANIFEST_URL).searchParams.get('manifest_json') ?? '{}');
    expect(manifest).toMatchObject({ oauth_config: { scopes: { bot: ['chat:write', 'im:history'] } }, settings: { event_subscriptions: { bot_events: ['message.im'] }, interactivity: { is_enabled: true }, socket_mode_enabled: true } });
  });
});

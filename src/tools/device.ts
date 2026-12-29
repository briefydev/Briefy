// The phone, as the front drives it (T22, D2 "callers see goals, not clicks"): `read` the screen in front on
// the booted simulator or emulator — its controls, one line each — `do` a goal in an app, `check` a claim
// about one. Every answer is one line, a table at most, and findings (D12) — never the taps. A read is a
// read; a goal is a write behind the dial, and the driver raises its own cards where D7 says. The planner
// speaks through the sealed door and the validator through the cheapest rung — the two doors every tool holds
// (`types.ts`); the app is the one named, by its bundle id or package, else the one in front.
import { z } from 'zod';
import { err, type Result } from '../core/result.js';
import { deviceGoalsOn, type DeviceGoals } from '../device/goals.js';
import { workerEye } from '../device/eye.js';
import { tookInTurn } from '../drive/turn-took.js';
import type { WorkerDrive } from '../drive/worker.js';
import type { ScreenRead } from '../device/read.js';
import type { Outcome } from '../drive/drive.js';
import { chatPictures } from '../workers/scratch.js';
import { chatHands, handsSeed } from './hands.js';
import { defineTool, type ToolContext } from './types.js';

const ONE_OF = 'device takes one of read, do or check';

/** The goals, on the front's own hands (`hands.ts`), on the one booted target. */
const phoneFor = (ctx: ToolContext, worker?: WorkerDrive): DeviceGoals => {
  const turn = tookInTurn({ run: `${ctx.run ?? ''} phone`, turnId: ctx.turnId });
  return deviceGoalsOn({ ...handsSeed(ctx, worker), pictures: chatPictures(), took: turn.add, earlier: turn.all, converse: worker?.converse, ...(worker === undefined || worker.converse !== undefined ? {} : { eye: workerEye(worker.zoom) }) });
};

export const device = defineTool({
  name: 'device',
  description:
    'The phone simulator or emulator booted here. read: the screen in front — its controls, one line each (role, name, what a field holds). do: a goal in an app (“add a row named Ada and save”), with app where to start — a bundle id or a package — else the app in front; answers one line, whether it was done, findings and `pictures` (files); never the taps. check: a claim about a screen (“the home screen lists three rows”) — holds or does not, with why. Use it for the app a task builds for the phone, or anything the user could open on it; never guess what a screen shows. Taps go through the simulator’s own door, never the Mac’s mouse. NOT for: a web page or a site (browser) · this repo’s code (delegate).',
  schema: z.object({ read: z.boolean().optional().describe('read the screen in front'), do: z.string().min(1).optional().describe('the goal to reach'), check: z.string().min(1).optional().describe('the claim to check'), app: z.string().min(1).optional().describe('the app: a bundle id (dev.example.app) or a package; else the one in front') }),
  permission: 'write',
  permissionOf: (input) => (input.read === true ? 'read' : 'write'),
  cost: 'llm',
  handler: async (input, ctx): Promise<Result<ScreenRead | Outcome, string>> => {
    const goals = phoneFor(ctx);
    const named = [input.read === true ? 'read' : undefined, input.do, input.check].filter((v) => v !== undefined).length;
    if (named !== 1) return err(ONE_OF);
    if (input.read === true) return goals.read(input.app);
    return chatHands(ctx, (worker) => {
      const driven = phoneFor(ctx, worker);
      return input.do === undefined ? driven.check(input.check ?? '', input.app) : driven.do(input.do, input.app);
    }, true);
  },
});

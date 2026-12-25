// **Whether the CLI's telemetry is set up already**, in any place the CLI reads it from: the environment, the user's settings,
// and those of an organization, which outrank them. Settings that cannot be read count as ones that set it up.
import { isObject } from '../core/schema.js';
import { foundIn, MAKERS, type Machine, type Reads } from './claude-switches.js';

export const TELEMETRY_ON = 'CLAUDE_CODE_ENABLE_TELEMETRY';
const isTelemetry = (name: string): boolean => name === TELEMETRY_ON || name.startsWith('OTEL_') || name.startsWith('CLAUDE_CODE_OTEL_');
/** Settings that set it up themselves, or that make others which may. */
const SETTERS = ['otelHeadersHelper', ...MAKERS];
const telemetry: Reads = (settings) => (SETTERS.some((name) => name in settings) || (isObject(settings['env']) && Object.keys(settings['env']).some(isTelemetry)) ? 'on' : null);

/** The CLI takes none from a project's settings, so those are not read. */
export const telemetrySet = async (variables: Readonly<Record<string, string>>, machine?: Machine): Promise<boolean> =>
  Object.keys(variables).some(isTelemetry) || await foundIn(telemetry, { machine }) !== null;

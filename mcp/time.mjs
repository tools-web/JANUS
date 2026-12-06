// Solo independent local-time MCP, using the bundled JSON-RPC transport.
import { serve } from './_lib.mjs';
import { convertTime, getCurrentTime } from './time-lib.mjs';

function argumentsOnly(args, names) {
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('arguments must be an object.');
    if (Object.keys(args).some(key => !names.includes(key))) throw new Error(`Only these arguments are supported: ${names.join(', ')}.`);
}

serve({
    name: 'solo-time', version: '1.0.0',
    instructions: 'Solo independent implementation. Uses the local system clock and runtime Intl timezone database; does not contact a network time service or verify clock accuracy. Conversion requires an absolute ISO date/time with Z or an explicit offset. instant is Unix milliseconds; offset_seconds is signed seconds east of UTC.',
    tools: [
        {
            name: 'get_current_time',
            description: 'Get the local system clock instant in a timezone (default: this runtime’s local timezone). No network time verification.',
            inputSchema: { type: 'object', properties: { timezone: { type: 'string', description: 'Intl timezone name, e.g. Asia/Taipei, America/New_York, or UTC.' } }, additionalProperties: false },
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
            handler: args => {
                argumentsOnly(args, ['timezone']);
                return JSON.stringify(getCurrentTime(args.timezone));
            },
        },
        {
            name: 'convert_time',
            description: 'Convert an absolute ISO datetime to a target timezone. Requires YYYY-MM-DDTHH:mm[:ss[.SSS]]Z or ±HH:mm; rejects ambiguous local-only times, invalid dates, leap seconds, and unknown -00:00 offsets. Supports calendar years 0001–9999.',
            inputSchema: { type: 'object', properties: { datetime: { type: 'string', description: 'Absolute ISO datetime with date and known UTC offset; at most 3 fractional second digits.' }, target_timezone: { type: 'string', description: 'Intl timezone name, e.g. Asia/Kathmandu or UTC.' } }, required: ['datetime', 'target_timezone'], additionalProperties: false },
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
            handler: args => {
                argumentsOnly(args, ['datetime', 'target_timezone']);
                return JSON.stringify(convertTime(args.datetime, args.target_timezone));
            },
        },
    ],
});

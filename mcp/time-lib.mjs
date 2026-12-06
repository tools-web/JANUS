// Solo independent implementation: Date + Intl only; no network clock lookup.
const pad = (value, width = 2) => String(value).padStart(width, '0');

// Date.UTC treats years 0..99 specially, so set the full year explicitly.
function calendarMillis(year, month, day, hour, minute, second, millisecond) {
    const date = new Date(0);
    date.setUTCFullYear(year, month - 1, day);
    date.setUTCHours(hour, minute, second, millisecond);
    return date.getTime();
}

export function parseAbsoluteDateTime(datetime) {
    const match = typeof datetime === 'string' && /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})$/.exec(datetime);
    if (!match) throw new Error('datetime must be a full ISO date and time with Z or an explicit ±HH:mm offset (millisecond precision at most).');
    const [, y, mo, d, h, mi, s = '0', fraction = '', zone] = match;
    const [year, month, day, hour, minute, second] = [y, mo, d, h, mi, s].map(Number);
    if (year < 1 || year > 9999) throw new Error('datetime year must be between 0001 and 9999.');
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (month < 1 || month > 12 || day < 1 || day > days[month - 1] || hour > 23 || minute > 59 || second > 59)
        throw new Error('datetime contains an invalid calendar date or time; 24:00 and leap seconds are not supported.');
    let offsetMinutes = 0;
    if (zone !== 'Z') {
        const hours = Number(zone.slice(1, 3)), minutes = Number(zone.slice(4, 6));
        if (hours > 23 || minutes > 59 || zone === '-00:00')
            throw new Error('datetime offset is invalid or unknown; use Z or +00:00 for known UTC.');
        offsetMinutes = (hours * 60 + minutes) * (zone[0] === '-' ? -1 : 1);
    }
    const instant = calendarMillis(year, month, day, hour, minute, second, Number(fraction.padEnd(3, '0'))) - offsetMinutes * 60000;
    const utcYear = new Date(instant).getUTCFullYear();
    if (utcYear < 1 || utcYear > 9999) throw new Error('UTC year is outside the supported range 0001..9999.');
    return instant;
}

function formatter(timezone) {
    if (typeof timezone !== 'string' || !timezone || timezone !== timezone.trim())
        throw new Error('timezone must be a valid Intl timezone name, such as Asia/Taipei or UTC.');
    try {
        // gregory exposes the era, unlike some ICU iso8601 formatters; needed
        // to reject BC local results at the supported calendar boundary.
        return new Intl.DateTimeFormat('en-US-u-ca-gregory-nu-latn', {
            timeZone: timezone, calendar: 'gregory', numberingSystem: 'latn',
            era: 'short', year: 'numeric', month: '2-digit', day: '2-digit',
            hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3,
            hourCycle: 'h23',
        });
    } catch {
        throw new Error('timezone is not supported by this runtime; use a valid Intl timezone name.');
    }
}

function atTimezone(instant, timezone, source) {
    const fmt = formatter(timezone), date = new Date(instant);
    const parts = Object.fromEntries(fmt.formatToParts(date).map(p => [p.type, p.value]));
    const year = Number(parts.year);
    if (parts.era !== 'AD' || year < 1 || year > 9999) throw new Error('Target local year is outside the supported range 0001..9999.');
    const localMillis = calendarMillis(year, Number(parts.month), Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second), Number(parts.fractionalSecond));
    const offsetSeconds = (localMillis - instant) / 1000, magnitude = Math.abs(offsetSeconds);
    // Historical timezone offsets can include seconds; never silently round them.
    const offset = `${offsetSeconds < 0 ? '-' : '+'}${pad(Math.floor(magnitude / 3600))}:${pad(Math.floor(magnitude % 3600 / 60))}${magnitude % 60 ? `:${pad(magnitude % 60)}` : ''}`;
    return {
        instant, utc: date.toISOString(), timezone: fmt.resolvedOptions().timeZone,
        local_time: `${pad(year, 4)}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}.${parts.fractionalSecond}${offset}`,
        offset, offset_seconds: offsetSeconds, source, network_time_checked: false,
    };
}

export function convertTime(datetime, targetTimezone) {
    return atTimezone(parseAbsoluteDateTime(datetime), targetTimezone, 'provided_datetime');
}

export function getCurrentTime(timezone = Intl.DateTimeFormat().resolvedOptions().timeZone) {
    return atTimezone(Date.now(), timezone, 'local_system_clock');
}

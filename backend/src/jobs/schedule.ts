/**
 * When the daily jobs run. The server is up roughly 09:00–18:00, so every daily job sits in
 * that window: the EOL sync first, so the reminders after it see fresh dates. Each time can be
 * moved with its env setting.
 */
export const TIME_ZONE = process.env['TZ'] ?? 'Asia/Colombo';

export const SCHEDULE = {
  eolSync: process.env['SYNC_CRON'] ?? '30 9 * * *',
  reminders: process.env['NOTIFY_CRON'] ?? '45 9 * * *',
  events: process.env['NOTIFY_EVENTS_CRON'] ?? '0 11 * * *',
  digest: process.env['NOTIFY_DIGEST_CRON'] ?? '30 11 * * 1',
  sbomScan: process.env['SBOM_SCAN_CRON'] ?? '0 10 * * *',
  sbomDigest: process.env['SBOM_DIGEST_CRON'] ?? '45 10 * * *',
};

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * True when a daily or weekly cron ("M H * * *" or "M H * * D") was due earlier today, so a
 * worker that started after that time missed it. Other cron shapes return false.
 */
export function missedToday(cron: string, now = new Date(), timeZone = TIME_ZONE): boolean {
  const match = /^(\d{1,2}) (\d{1,2}) \* \* (\*|[0-6])$/.exec(cron.trim());
  if (!match) return false;
  const [, minute, hour, day] = match;

  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';

  if (day !== '*' && DAYS[Number(day)] !== part('weekday')) return false;
  return Number(part('hour')) * 60 + Number(part('minute')) >= Number(hour) * 60 + Number(minute);
}

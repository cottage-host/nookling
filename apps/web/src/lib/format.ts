import { formatDistanceToNowStrict, format, isToday, isYesterday, differenceInDays } from "date-fns";

export const ago = (d: string | Date | null | undefined) =>
  d ? formatDistanceToNowStrict(new Date(d), { addSuffix: true }) : "";

/** Compact relative time for lists: "now", "5m", "3h", "2d", "Mar 4". */
export function short(d: string | Date | null | undefined) {
  if (!d) return "";
  const date = new Date(d);
  const s = (Date.now() - date.getTime()) / 1000;
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (differenceInDays(new Date(), date) < 7) return `${Math.floor(s / 86400)}d`;
  return format(date, "MMM d");
}

export function dayLabel(d: string | Date) {
  const date = new Date(d);
  if (isToday(date)) return "Today";
  if (isYesterday(date)) return "Yesterday";
  return format(date, "EEEE, MMMM d");
}

export const fullDate = (d: string | Date | null | undefined) => (d ? format(new Date(d), "MMMM d, yyyy") : "");
export const dateTime = (d: string | Date | null | undefined) => (d ? format(new Date(d), "MMM d, yyyy 'at' h:mm a") : "");

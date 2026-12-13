import { locale } from "./i18n";
export function bytes(value: string) {
  const size = Number(value);
  if (!size) return "0 B";
  const unit = Math.min(Math.floor(Math.log(size) / Math.log(1024)), 6);
  return `${new Intl.NumberFormat(locale(), { minimumFractionDigits: unit ? 1 : 0, maximumFractionDigits: unit ? 1 : 0 }).format(size / 1024 ** unit)} ${["B", "KiB", "MiB", "GiB", "TiB", "PiB", "EiB"][unit]}`;
}
export function date(value: string) {
  return new Intl.DateTimeFormat(locale(), { dateStyle: "medium" }).format(
    new Date(value),
  );
}

export function dateTime(value: string, seconds = false) {
  return new Intl.DateTimeFormat(locale(), {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    ...(seconds ? { second: "2-digit" as const } : {}),
  }).format(new Date(value));
}

export function number(value: number) {
  return new Intl.NumberFormat(locale()).format(value);
}

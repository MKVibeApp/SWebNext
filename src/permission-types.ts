export const permissions = [
  "browse",
  "download",
  "queue",
  "publish",
  "comment",
  "report",
  "filters",
  "api",
] as const;
export type Permission = (typeof permissions)[number];

/**
 * Large uploads can't go through the website's proxy (hosting body limits), so the
 * browser sends them here directly with a short-lived token that only works on the
 * routes below. Its real session token stays in an httpOnly cookie.
 */
export const UPLOAD_TICKET_USE = "upload";
export const UPLOAD_TICKET_TTL = "5m";

const UPLOAD_ROUTES: [methods: string[], path: RegExp][] = [
  [["POST"], /^\/api\/upload(\/bulk)?$/],
  [["POST"], /^\/api\/stores\/[^/]+\/media\/[^/]+$/],
  [["POST"], /^\/api\/stores\/[^/]+\/verification\/documents$/],
  [["POST"], /^\/api\/admin\/inventory(\/categories)?$/],
  [["PATCH"], /^\/api\/admin\/inventory(\/categories)?\/[^/]+$/],
];

export function isUploadRequest(method: string, path: string, contentType = ""): boolean {
  if (!contentType.startsWith("multipart/form-data")) return false;
  return UPLOAD_ROUTES.some(([methods, route]) => methods.includes(method) && route.test(path));
}

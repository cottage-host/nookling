import { HTTPException } from "hono/http-exception";

export const badRequest = (message: string) => new HTTPException(400, { message });
export const unauthorized = (message = "Not signed in") => new HTTPException(401, { message });
export const forbidden = (message = "Not allowed") => new HTTPException(403, { message });
export const notFound = (message = "Not found") => new HTTPException(404, { message });

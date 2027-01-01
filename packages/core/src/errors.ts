export class ApiError extends Error {
  readonly status: number;
  readonly detail: unknown;
  constructor(status: number, message: string, detail?: unknown) {
    super(message);
    this.status = status;
    this.detail = detail;
  }
}

/** Also used for items that exist but are not visible to the caller, so their existence is not disclosed. */
export const notFound = (what: string) => new ApiError(404, `${what} not found`);
export const forbidden = (message: string) => new ApiError(403, message);
export const conflict = (message: string, detail?: unknown) => new ApiError(409, message, detail);
export const invalid = (message: string, detail?: unknown) => new ApiError(422, message, detail);

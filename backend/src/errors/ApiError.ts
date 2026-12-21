// Only use messages that are safe to return to the client.
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
    if (!Number.isInteger(status) || status < 400 || status > 599) {
      throw new RangeError("API error status must be between 400 and 599");
    }
  }
}

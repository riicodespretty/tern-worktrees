import { CliError } from "@/core/proc.ts";

/**
 * The {@link CliError} that `promise` rejects with. Throws when it resolves, or when it rejects with a different error.
 *
 * @param promise - The promise that must reject with a `CliError`.
 * @returns The `CliError` of the rejection.
 */
export const rejection = async (
  promise: Promise<unknown>
): Promise<CliError> => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof CliError) {
      return error;
    }

    throw error;
  }

  throw new Error("the promise resolved");
};

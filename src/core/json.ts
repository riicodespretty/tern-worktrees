/**
 * Tells if `value` is a string.
 *
 * @param value - The value to check.
 * @returns True when `value` is a string.
 */
export const isString = (value: unknown): value is string =>
  typeof value === "string";

/**
 * Tells if `value` is an array of strings.
 *
 * @param value - The value to check.
 * @returns True when `value` is an array and each item in it is a string.
 */
export const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(isString);

/**
 * Tells if `value` is a JSON object: not null and not an array.
 *
 * @param value - The value to check.
 * @returns True when `value` is an object that is not `null` and not an array.
 */
export const isJsonObject = (value: unknown): value is object =>
  typeof value === "object" && value !== null && !Array.isArray(value);

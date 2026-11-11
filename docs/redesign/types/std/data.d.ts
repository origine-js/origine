// `origine:@std/data`: handing data to another realm without sharing the realm. Pure natives, no side effect.

/**
 * Freezes `value` and everything it reaches in place and returns it. A `Map`, `Set`, typed array, `ArrayBuffer`,
 * promise or `Proxy` anywhere in the graph is `Unsupported`.
 */
export declare function deepFreeze<T>(value: T): T;

/**
 * A copy of plain data made in this realm (primitives, arrays, plain objects; cycles kept). A function, an
 * accessor or an object of any other class is `Unsupported`: nothing is shared silently.
 */
export declare function snapshot<T>(value: T): T;

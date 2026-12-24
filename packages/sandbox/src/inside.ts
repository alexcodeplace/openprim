/** The names that the parts of a run have in the traces of its errors. */
export const CODE_FILE = 'code.js'
export const MAX_LOG = { lines: 50, characters: 500 }

/**
 * Runs inside the sandbox, before the prelude and the code. It turns the two functions that the sandbox offers into `host`.
 * Nothing here protects anything, because the code can change all of it. Every check is outside, in `engine.ts` and `text.ts`.
 */
export const INSIDE = `((ask, note, prelude) => {
  const { parse, stringify } = JSON;
  const text = (value) => typeof value === 'string' ? value : value instanceof Error ? value.name + ': ' + value.message : stringify(value) ?? String(value);
  const host = {
    call: async (method, ...args) => {
      const { value, error } = parse(await ask(stringify({ method, args })));
      if (!error) return value;
      throw Object.assign(new Error(error.message), { name: 'SandboxCallError', code: error.code });
    },
    log: (...values) => note(values.map(text).join(' ').slice(0, ${MAX_LOG.characters})),
  };
  const given = prelude ? prelude(host) : host;
  const failed = (reason, error) => {
    const where = typeof error?.stack === 'string' ? error.stack.split('\\n').find((line) => line.includes('${CODE_FILE}')) : undefined;
    return stringify({ reason, message: (text(error) + (where ? ' (' + where.trim() + ')' : '')).slice(0, 500) });
  };

  return async (loading, task) => {
    const { name, input } = parse(task);
    let value;
    try {
      const functions = (await loading).default;
      if (functions === null || typeof functions !== 'object') return failed('no-function', 'The code has to export an object of functions as its default.');
      const isFunction = (key) => Object.hasOwn(functions, key) && typeof functions[key] === 'function';
      if (name === '') return stringify({ value: Object.keys(functions).filter(isFunction) });
      if (!isFunction(name)) return failed('no-function', 'The code has no function "' + name + '".');
      value = await functions[name](input, given);
    } catch (error) {
      return failed('threw', error);
    }
    try {
      const json = stringify(value ?? null);
      return json === undefined ? failed('bad-answer', 'The function gave something that is no JSON.') : '{"value":' + json + '}';
    } catch (error) {
      return failed('bad-answer', error);
    }
  };
})`

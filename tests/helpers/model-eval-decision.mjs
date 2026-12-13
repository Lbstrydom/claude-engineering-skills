/** Injected stand-ins for the model-eval decision suites. */

/** An egress check that accepts everything — the suites' clients are fakes. */
export const noEgress = () => {};

/** `zodTextFormat` without the SDK: the fields the code under test reads. */
export const fakeZodTextFormat = (schema, name) => ({ type: 'json_schema', name, schema });
